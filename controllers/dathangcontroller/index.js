module.exports = {
    ...require('./order.controller'),
    ...require('./invoice.controller'),
    ...require('./return.controller'),
    ...require('./merge.controller'),
    ...require('./salesGroup.controller'),
    ...require('./chuyenxe.controller'),
    ...require('./legacy.controller'),
    ...require('./export/orderExport.controller'),
    ...require('./export/invoiceExport.controller'),
    ...require('./export/returnExport.controller')
};
