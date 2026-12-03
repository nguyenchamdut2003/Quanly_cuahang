var querystring = require('querystring');
var listService = require('./services/list.service');

exports.index = async function(req, res, next) {
    try {
        var requestQuery = req?.query || {};
        if (Object.prototype.hasOwnProperty.call(requestQuery, 'customer')) {
            var redirectQuery = Object.assign({}, requestQuery);
            delete redirectQuery.customer;
            var qsStr = querystring.stringify(redirectQuery);
            return res.redirect(302, '/khach-hang' + (qsStr ? '?' + qsStr : ''));
        }

        var locals = await listService.loadCustomerListPage({
            query: requestQuery,
            user: req.user,
            req: req
        });
        res.render('khach-hang/index', locals);
    } catch (error) {
        next(error);
    }
};

exports.apiTableMetrics = async function(req, res, next) {
    try {
        var raw = req.query && req.query.ids;
        var ids = typeof raw === 'string' && raw.length <= 249
            ? Array.from(new Set(raw.split(',').filter(Boolean))) : null;
        if (!ids || ids.length > 10 || ids.some(function(id) { return !/^[a-f0-9]{24}$/i.test(id); })) {
            return res.status(400).json({ success: false, message: 'Danh sách khách hàng không hợp lệ.' });
        }
        ids = ids.map(function(id) { return id.toLowerCase(); });
        var data = await listService.loadCustomerTableMetrics({ query: req.query, ids: ids, req: req });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, data: data });
    } catch (error) { next(error); }
};
