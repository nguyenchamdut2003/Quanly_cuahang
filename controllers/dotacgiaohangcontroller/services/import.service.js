const path = require('path');
const ExcelJS = require('exceljs');
const mongoose = require('mongoose');
const { DoiTacGiaoHang, XeVanChuyen } = require('../../../models/kiot.model');
const { normalizeAddress } = require('../../../utils/address');
const { generatePartnerCodes, generateVehicleCodes } = require('../helpers/code.helper');

const IMPORT_SHEET = 'DoiTacGiaoHang';
const VEHICLE_SHEET = 'XeVanChuyen';
const MAX_ROWS = 5000;
const TEMPLATE_PATH = path.resolve(__dirname, '../../../public/templates/mau-nhap-doi-tac-giao-hang.xlsx');
const COLUMNS = [
    { header: 'Mã đối tác', key: 'ma_doi_tac', limit: 64 },
    { header: 'Tên đối tác', key: 'ten_doi_tac', limit: 255 },
    { header: 'Điện thoại', key: 'sdt', limit: 60 },
    { header: 'Email', key: 'email', limit: 254 },
    { header: 'Địa chỉ chi tiết', key: 'dia_chi_chi_tiet', limit: 500 },
    { header: 'Phường/xã', key: 'phuong_xa', limit: 255 },
    { header: 'Tỉnh/thành', key: 'tinh_thanh', limit: 255 },
    { header: 'Ghi chú', key: 'ghi_chu', limit: 2000 },
    { header: 'Trạng thái', key: 'trang_thai', limit: 50 }
];
const VEHICLE_COLUMNS = [
    { header: 'Mã đối tác', key: 'ma_doi_tac', limit: 64 },
    { header: 'Tên đối tác', key: 'ten_doi_tac', limit: 255 },
    { header: 'Mã xe', key: 'ma_xe', limit: 64 },
    { header: 'Tên xe', key: 'ten_xe', limit: 255 },
    { header: 'Biển số xe', key: 'bien_so_xe', limit: 64 },
    { header: 'Tên tài xế', key: 'tai_xe_ten', limit: 255 },
    { header: 'Điện thoại tài xế', key: 'tai_xe_sdt', limit: 60 },
    { header: 'Tuyến', key: 'tuyen', limit: 500 },
    { header: 'Xe mặc định', key: 'mac_dinh', limit: 20 },
    { header: 'Ghi chú', key: 'ghi_chu', limit: 2000 },
    { header: 'Trạng thái', key: 'trang_thai', limit: 50 }
];

function importError(message, code = 'import_invalid_rows', status = 400) {
    return Object.assign(new Error(message), { code, status });
}

function normalizedHeader(value) {
    return String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function textCell(cell, rowNumber, column) {
    const value = cell.value;
    if (value === null || value === undefined || value === '') return '';
    const label = 'Dòng ' + rowNumber + ', cột “' + column.header + '”: ';
    if (typeof value === 'object') {
        if ('formula' in value || 'sharedFormula' in value) {
            throw importError(label + 'không được sử dụng công thức.');
        }
        if (Array.isArray(value.richText)) {
            return value.richText.map(part => part.text || '').join('').normalize('NFC').trim();
        }
        if (typeof value.text === 'string' && value.hyperlink) return value.text.normalize('NFC').trim();
    }
    if (typeof value !== 'string') throw importError(label + 'vui lòng nhập dữ liệu dạng văn bản.');
    return value.normalize('NFC').trim();
}

function normalizeStatus(value) {
    const status = normalizedHeader(value);
    if (!status || status === 'active' || status === 'đang hoạt động') return 'active';
    if (status === 'inactive' || status === 'ngừng hoạt động') return 'inactive';
    return '';
}

async function buildImportTemplateWorkbook() {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(TEMPLATE_PATH);
    return workbook;
}

async function loadImportWorkbook(buffer) {
    if (!buffer || !buffer.length) throw importError('File nhập không có dữ liệu.', 'import_empty_file');
    const workbook = new ExcelJS.Workbook();
    try {
        await workbook.xlsx.load(buffer);
    } catch (error) {
        throw importError('Không đọc được file Excel. Vui lòng sử dụng file .xlsx đúng mẫu.', 'import_invalid_file_type');
    }
    return workbook;
}

function parsePartnerWorksheet(workbook) {
    const worksheet = workbook.getWorksheet(IMPORT_SHEET) || workbook.worksheets[0];
    if (!worksheet) throw importError('File nhập không có dữ liệu.', 'import_empty_file');

    for (let index = 0; index < COLUMNS.length; index += 1) {
        const column = COLUMNS[index];
        let header;
        try {
            header = textCell(worksheet.getRow(1).getCell(index + 1), 1, column);
        } catch (error) {
            throw importError('Tiêu đề cột không hợp lệ. Vui lòng sử dụng file mẫu và không đặt công thức ở hàng tiêu đề.', 'import_invalid_headers');
        }
        if (normalizedHeader(header) !== normalizedHeader(column.header)) {
            throw importError('Thiếu hoặc sai tiêu đề cột “' + column.header + '”. Vui lòng sử dụng đúng file mẫu.', 'import_invalid_headers');
        }
    }
    for (let index = COLUMNS.length + 1; index <= worksheet.getRow(1).cellCount; index += 1) {
        if (worksheet.getRow(1).getCell(index).value !== null) {
            throw importError('File có cột ngoài mẫu. Vui lòng giữ nguyên các cột trong file mẫu.', 'import_invalid_headers');
        }
    }
    if (worksheet.rowCount > MAX_ROWS + 1) {
        throw importError('Mỗi file chỉ được nhập tối đa ' + MAX_ROWS + ' đối tác giao hàng.');
    }

    const rows = [];
    const errors = [];
    const seenCodes = new Map();
    for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
        try {
            const row = worksheet.getRow(rowNumber);
            const data = {};
            COLUMNS.forEach((column, index) => { data[column.key] = textCell(row.getCell(index + 1), rowNumber, column); });
            for (let index = COLUMNS.length + 1; index <= row.cellCount; index += 1) {
                const extraValue = row.getCell(index).value;
                if (extraValue !== null && extraValue !== undefined && extraValue !== '') {
                    throw importError('Dòng ' + rowNumber + ': có dữ liệu ngoài các cột trong file mẫu.');
                }
            }
            if (Object.values(data).every(value => value === '')) continue;
            if (!data.ten_doi_tac) throw importError('Dòng ' + rowNumber + ': tên đối tác là bắt buộc.');
            COLUMNS.forEach(column => {
                if (data[column.key].length > column.limit) {
                    throw importError('Dòng ' + rowNumber + ', cột “' + column.header + '”: tối đa ' + column.limit + ' ký tự.');
                }
            });
            if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
                throw importError('Dòng ' + rowNumber + ': email không hợp lệ.');
            }
            data.trang_thai = normalizeStatus(data.trang_thai);
            if (!data.trang_thai) {
                throw importError('Dòng ' + rowNumber + ': trạng thái phải là “Đang hoạt động”, “Ngừng hoạt động”, active hoặc inactive.');
            }
            if (data.ma_doi_tac) {
                if (seenCodes.has(data.ma_doi_tac)) {
                    throw importError('Dòng ' + rowNumber + ': mã đối tác “' + data.ma_doi_tac + '” bị trùng với dòng ' + seenCodes.get(data.ma_doi_tac) + '.');
                }
                seenCodes.set(data.ma_doi_tac, rowNumber);
            }
            Object.assign(data, normalizeAddress(data));
            rows.push({ rowNumber, data });
        } catch (error) {
            if (!error.status) throw error;
            errors.push(error.message);
        }
    }
    if (errors.length) {
        const remaining = errors.length > 5 ? ' Còn ' + (errors.length - 5) + ' lỗi khác.' : '';
        throw importError(errors.slice(0, 5).join(' ') + remaining + ' Chưa thêm đối tác nào.');
    }
    if (!rows.length) throw importError('File nhập không có dữ liệu.', 'import_empty_file');
    return rows;
}

function parseVehicleWorksheet(workbook, partners) {
    const worksheet = workbook.getWorksheet(VEHICLE_SHEET);
    if (!worksheet) return [];
    const label = 'Sheet ' + VEHICLE_SHEET + ', ';
    for (let index = 0; index < VEHICLE_COLUMNS.length; index++) {
        const column = VEHICLE_COLUMNS[index];
        let header;
        try { header = textCell(worksheet.getRow(1).getCell(index + 1), 1, column); }
        catch (error) { throw importError(label + 'tiêu đề cột không hợp lệ; không dùng công thức ở hàng tiêu đề.', 'import_invalid_headers'); }
        if (normalizedHeader(header) !== normalizedHeader(column.header)) {
            throw importError(label + 'thiếu hoặc sai tiêu đề cột “' + column.header + '”.', 'import_invalid_headers');
        }
    }
    for (let index = VEHICLE_COLUMNS.length + 1; index <= worksheet.getRow(1).cellCount; index++) {
        if (worksheet.getRow(1).getCell(index).value != null) {
            throw importError(label + 'có cột ngoài mẫu.', 'import_invalid_headers');
        }
    }
    if (worksheet.rowCount > MAX_ROWS + 1) throw importError(label + 'chỉ được nhập tối đa ' + MAX_ROWS + ' xe.');
    const byCode = new Map(), byName = new Map();
    partners.forEach((partner, index) => {
        if (partner.data.ma_doi_tac) byCode.set(partner.data.ma_doi_tac, index);
        const key = normalizedHeader(partner.data.ten_doi_tac);
        byName.set(key, [...(byName.get(key) || []), index]);
    });
    const vehicles = [], errors = [], seenCodes = new Map(), seenPlates = new Map(), defaults = new Map();
    for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber++) {
        try {
            const row = worksheet.getRow(rowNumber), data = {};
            VEHICLE_COLUMNS.forEach((column, index) => {
                const cell = row.getCell(index + 1);
                data[column.key] = column.key === 'mac_dinh' && (typeof cell.value === 'boolean' || cell.value === 0 || cell.value === 1)
                    ? String(cell.value) : textCell(cell, rowNumber, column);
            });
            for (let index = VEHICLE_COLUMNS.length + 1; index <= row.cellCount; index++) {
                if (row.getCell(index).value != null && row.getCell(index).value !== '') throw importError('có dữ liệu ngoài các cột trong file mẫu.');
            }
            if (Object.values(data).every(value => value === '')) continue;
            VEHICLE_COLUMNS.forEach(column => {
                if (data[column.key].length > column.limit) throw importError('cột “' + column.header + '”: tối đa ' + column.limit + ' ký tự.');
            });
            let partnerIndex;
            if (data.ma_doi_tac) {
                partnerIndex = byCode.get(data.ma_doi_tac);
                if (partnerIndex === undefined) throw importError('mã đối tác không có trong sheet ' + IMPORT_SHEET + '.');
                if (data.ten_doi_tac && normalizedHeader(data.ten_doi_tac) !== normalizedHeader(partners[partnerIndex].data.ten_doi_tac)) {
                    throw importError('mã đối tác và tên đối tác không cùng một nhà xe.');
                }
            } else {
                const matches = byName.get(normalizedHeader(data.ten_doi_tac)) || [];
                if (!matches.length) throw importError('cần nhập mã hoặc tên đối tác khớp với nhà xe trong sheet ' + IMPORT_SHEET + '.');
                if (matches.length > 1) throw importError('tên đối tác trùng nhiều nhà xe. Vui lòng điền mã đối tác để xác định đúng nhà xe.');
                [partnerIndex] = matches;
            }
            if (!data.bien_so_xe) throw importError('biển số xe là bắt buộc.');
            data.trang_thai = normalizeStatus(data.trang_thai);
            if (!data.trang_thai) throw importError('trạng thái xe phải là “Đang hoạt động” hoặc “Ngừng hoạt động”.');
            const defaultText = normalizedHeader(data.mac_dinh);
            if (!['', 'có', 'không', 'true', 'false', '1', '0'].includes(defaultText)) throw importError('xe mặc định phải là “Có” hoặc “Không”.');
            data.mac_dinh = data.trang_thai === 'active' && ['có', 'true', '1'].includes(defaultText);
            const plate = partnerIndex + ':' + data.bien_so_xe.toUpperCase().replace(/[\s.-]/g, '');
            if (seenPlates.has(plate)) throw importError('biển số xe trùng với dòng ' + seenPlates.get(plate) + ' trong cùng nhà xe.');
            const code = data.ma_xe ? partnerIndex + ':' + data.ma_xe : '';
            if (code && seenCodes.has(code)) throw importError('mã xe trùng với dòng ' + seenCodes.get(code) + ' trong cùng nhà xe.');
            if (data.mac_dinh && defaults.has(partnerIndex)) throw importError('mỗi nhà xe chỉ có một xe mặc định đang hoạt động; đã chọn tại dòng ' + defaults.get(partnerIndex) + '.');
            seenPlates.set(plate, rowNumber);
            if (code) seenCodes.set(code, rowNumber);
            if (data.mac_dinh) defaults.set(partnerIndex, rowNumber);
            delete data.ma_doi_tac;
            delete data.ten_doi_tac;
            vehicles.push({ rowNumber, partnerIndex, data });
        } catch (error) {
            if (!error.status) throw error;
            errors.push(label + 'dòng ' + rowNumber + ': ' + error.message);
        }
    }
    if (errors.length) {
        const remaining = errors.length > 5 ? ' Còn ' + (errors.length - 5) + ' lỗi khác.' : '';
        throw importError(errors.slice(0, 5).join(' ') + remaining + ' Chưa thêm nhà xe hoặc xe nào.');
    }
    return vehicles;
}

async function parsePartnerVehicleImportBuffer(buffer) {
    const workbook = await loadImportWorkbook(buffer);
    const partnerSheet = workbook.getWorksheet(IMPORT_SHEET) || workbook.worksheets[0];
    for (const worksheet of workbook.worksheets) {
        if (worksheet !== partnerSheet && ![VEHICLE_SHEET, 'HuongDan'].includes(worksheet.name) && worksheet.actualRowCount > 0) {
            throw importError('Sheet “' + worksheet.name + '” không đúng mẫu. Danh sách xe phải đặt tại sheet ' + VEHICLE_SHEET + '.', 'import_invalid_headers');
        }
    }
    const partners = parsePartnerWorksheet(workbook);
    return { partners, vehicles: parseVehicleWorksheet(workbook, partners) };
}

async function parsePartnerImportBuffer(buffer) {
    return (await parsePartnerVehicleImportBuffer(buffer)).partners;
}

async function importPartnersFromBuffer(buffer, { storeId } = {}) {
    if (!storeId || !mongoose.Types.ObjectId.isValid(String(storeId))) {
        throw importError('Không xác định được cửa hàng đang đăng nhập. Vui lòng đăng nhập lại.', 'import_invalid_store');
    }
    const { partners: rows, vehicles } = await parsePartnerVehicleImportBuffer(buffer);
    const explicitCodes = rows.map(row => row.data.ma_doi_tac).filter(Boolean);
    const session = await mongoose.startSession();
    let result;
    try {
        await session.withTransaction(async () => {
            const reservedCodes = new Set(explicitCodes);
            if (explicitCodes.length) {
                const existing = await DoiTacGiaoHang.find({ ma_doi_tac: { $in: explicitCodes } })
                    .select('ma_doi_tac').session(session).lean();
                if (existing.length) {
                    throw importError('Mã đối tác đã tồn tại: ' + existing.slice(0, 5).map(partner => partner.ma_doi_tac).join(', ') + '. Chưa thêm đối tác nào.');
                }
            }
            const automaticCodes = await generatePartnerCodes(session, reservedCodes, rows.filter(row => !row.data.ma_doi_tac).length);
            let codeIndex = 0;
            const payloads = rows.map(row => ({
                ...row.data,
                ma_doi_tac: row.data.ma_doi_tac || automaticCodes[codeIndex++],
                cua_hang_id: storeId,
                dia_chi: row.data.dia_chi_day_du
            }));
            const addedPartners = await DoiTacGiaoHang.create(payloads, { session, ordered: true });
            if (vehicles.length) {
                const reservedVehicleCodes = new Set(vehicles.map(row => row.data.ma_xe).filter(Boolean));
                const automaticVehicleCodes = await generateVehicleCodes(session, reservedVehicleCodes, vehicles.filter(row => !row.data.ma_xe).length);
                let vehicleCodeIndex = 0;
                const vehiclePayloads = vehicles.map(row => ({
                    ...row.data,
                    ma_xe: row.data.ma_xe || automaticVehicleCodes[vehicleCodeIndex++],
                    doi_tac_giao_hang_id: addedPartners[row.partnerIndex]._id
                }));
                await XeVanChuyen.create(vehiclePayloads, { session, ordered: true });
            }
            result = { insertedPartners: payloads.length, insertedVehicles: vehicles.length };
        });
        return result;
    } catch (error) {
        if (error.code === 11000) {
            throw importError('Mã đối tác hoặc mã xe đã tồn tại hoặc vừa được tạo trong lúc nhập file. Chưa thêm nhà xe hoặc xe nào. Vui lòng kiểm tra và thử lại.', 'import_duplicate_code', 409);
        }
        if (error.code === 20 || /Transaction numbers are only allowed|replica set|does not support transactions/i.test(error.message || '')) {
            throw importError('MongoDB cần hỗ trợ transaction để nhập file an toàn. Chưa thêm đối tác nào.', 'import_transaction_required', 503);
        }
        throw error;
    } finally {
        await session.endSession();
    }
}

module.exports = { TEMPLATE_PATH, buildImportTemplateWorkbook, parsePartnerImportBuffer, parsePartnerVehicleImportBuffer, importPartnersFromBuffer };
