const { DoiTacGiaoHang, XeVanChuyen, Counter } = require('../../../models/kiot.model');

function sequenceOf(code) {
    const match = /^DTGH(\d+)$/.exec(String(code || ''));
    const sequence = match ? Number(match[1]) : 0;
    return Number.isSafeInteger(sequence) ? sequence : 0;
}

async function generatePartnerCodes(session, reservedCodes = new Set(), count = 1) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Số lượng mã đối tác không hợp lệ.');
    if (count === 0) return [];

    const existing = await DoiTacGiaoHang.find({ ma_doi_tac: /^DTGH\d+$/ })
        .select('ma_doi_tac').session(session).lean();
    const highest = [...existing.map(row => row.ma_doi_tac), ...reservedCodes]
        .reduce((max, code) => Math.max(max, sequenceOf(code)), 0);
    await Counter.updateOne(
        { _id: 'doi_tac_giao_hang' },
        { $max: { seq: highest } },
        { upsert: true, session }
    );
    const counter = await Counter.findOneAndUpdate(
        { _id: 'doi_tac_giao_hang' },
        { $inc: { seq: count } },
        { new: true, upsert: true, session }
    ).lean();
    if (!Number.isSafeInteger(counter?.seq) || counter.seq < count) {
        throw Object.assign(new Error('Không thể tạo mã đối tác giao hàng. Vui lòng thử lại.'), { status: 409 });
    }
    const first = counter.seq - count + 1;
    return Array.from({ length: count }, (_, index) => {
        const code = 'DTGH' + String(first + index).padStart(4, '0');
        reservedCodes.add(code);
        return code;
    });
}

async function generatePartnerCode(session, reservedCodes = new Set()) {
    const [code] = await generatePartnerCodes(session, reservedCodes);
    return code;
}

async function generateVehicleCodes(session, reservedCodes = new Set(), count = 1) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Số lượng mã xe không hợp lệ.');
    if (count === 0) return [];
    const existing = await XeVanChuyen.find({ ma_xe: /^XE\d+$/ })
        .select('ma_xe').session(session).lean();
    const highest = [...existing.map(row => row.ma_xe), ...reservedCodes].reduce((max, code) => {
        const match = /^XE(\d+)$/.exec(String(code || ''));
        const number = match ? Number(match[1]) : 0;
        return Number.isSafeInteger(number) ? Math.max(max, number) : max;
    }, 0);
    await Counter.updateOne({ _id: 'xe_van_chuyen' }, { $max: { seq: highest } }, { upsert: true, session });
    const counter = await Counter.findOneAndUpdate(
        { _id: 'xe_van_chuyen' }, { $inc: { seq: count } }, { new: true, upsert: true, session }
    ).lean();
    if (!Number.isSafeInteger(counter?.seq) || counter.seq < count) {
        throw Object.assign(new Error('Không thể tạo mã xe. Vui lòng thử lại.'), { status: 409 });
    }
    return Array.from({ length: count }, (_, index) => {
        const code = 'XE' + String(counter.seq - count + index + 1).padStart(5, '0');
        reservedCodes.add(code);
        return code;
    });
}

module.exports = { generatePartnerCode, generatePartnerCodes, generateVehicleCodes };
