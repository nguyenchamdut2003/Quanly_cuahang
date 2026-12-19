const { TEMPLATE_PATH, importPartnersFromBuffer } = require('./services/import.service');

const downloadImportTemplate = function(req, res, next) {
    res.download(TEMPLATE_PATH, 'mau-nhap-doi-tac-giao-hang.xlsx', error => {
        if (error && !res.headersSent) next(error);
    });
};

const importExcel = async function(req, res) {
    try {
        const file = req.file;
        if (!file || !file.buffer || !file.buffer.length) {
            return res.redirect('/doi-tac-giao-hang?error=import_missing_file');
        }
        if (!/\.xlsx$/i.test(String(file.originalname || ''))) {
            return res.redirect('/doi-tac-giao-hang?error=import_invalid_file_type');
        }
        const imported = await importPartnersFromBuffer(file.buffer, { storeId: req.user?.cua_hang_id });
        return res.redirect('/doi-tac-giao-hang?success=imported&imported=' + imported.insertedPartners
            + '&import_label=' + encodeURIComponent('đối tác giao hàng')
            + '&imported_vehicles=' + imported.insertedVehicles);
    } catch (error) {
        const message = error.status ? error.message : 'Không nhập được file Excel. Chưa thêm đối tác nào. Vui lòng thử lại.';
        return res.redirect('/doi-tac-giao-hang?error=' + encodeURIComponent(message));
    }
};

module.exports = { downloadImportTemplate, importExcel };
