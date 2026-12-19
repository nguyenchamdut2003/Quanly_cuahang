var detailService = require('./services/detail.service');
var vehicleService = require('./services/vehicles.service');

exports.apiCustomerDetail = async function(req, res, next) {
    try {
        var ctx = await detailService.loadCustomerDetail({
            customerId: req.params.id,
            query: req.query || {}
        });
        if (!ctx) {
            return res.status(404).type('html').send('<div class="kv-detail-panel product-detail kv-detail-error"><p>Không tìm thấy khách hàng.</p></div>');
        }
        res.render('khach-hang/_detail-panel', ctx);
    } catch (err) {
        next(err);
    }
};

async function renderCustomerTab(req, res, next, loader, viewName) {
    try {
        var ctx = await loader({
            customerId: req.params.id,
            query: req.query || {},
            req: req
        });
        if (!ctx) {
            return res.status(404).type('html').send('<div class="empty-cell">Không tìm thấy khách hàng.</div>');
        }
        res.render(viewName, ctx);
    } catch (err) {
        next(err);
    }
}

exports.apiCustomerAddresses = function(req, res, next) {
    return renderCustomerTab(req, res, next, detailService.loadCustomerAddressesTab, 'khach-hang/partials/_tab-addresses');
};

exports.apiCustomerVehicles = function(req, res, next) {
    return renderCustomerTab(req, res, next, vehicleService.loadCustomerVehiclesTab, 'khach-hang/partials/_tab-vehicles');
};

exports.apiCustomerVehicleOptions = async function(req, res) {
    try {
        var data = await vehicleService.loadCustomerVehicleOptions({ customerId: req.params.id, req: req });
        if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });
        return res.json({ success: true, data: data });
    } catch (error) {
        return res.status(error.status || 500).json({ success: false,
            message: error.status ? error.message : 'Không tải được danh sách nhà xe. Vui lòng thử lại.' });
    }
};


exports.apiCustomerOrders = function(req, res, next) {
    return renderCustomerTab(req, res, next, detailService.loadCustomerOrdersTab, 'khach-hang/partials/_tab-orders');
};

exports.apiCustomerInvoices = function(req, res, next) {
    return renderCustomerTab(req, res, next, detailService.loadCustomerInvoicesTab, 'khach-hang/partials/_tab-invoices');
};

exports.apiCustomerReturns = function(req, res, next) {
    return renderCustomerTab(req, res, next, detailService.loadCustomerReturnsTab, 'khach-hang/partials/_tab-returns');
};

exports.apiCustomerVatChua = function(req, res, next) {
    return renderCustomerTab(req, res, next, detailService.loadCustomerVatChuaTab, 'khach-hang/partials/_tab-vat-chua');
};

exports.apiCustomerDebts = function(req, res, next) {
    return renderCustomerTab(req, res, next, detailService.loadCustomerDebtsTab, 'khach-hang/partials/_tab-debts');
};

exports.redirectDetail = async function(req, res) {
    return res.redirect('/khach-hang#c-' + encodeURIComponent(req.params.id));
};
