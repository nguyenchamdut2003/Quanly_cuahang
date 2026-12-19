const { lotHasQuyCachStock } = require('../../../services/kho.service');

async function shouldSyncQuyCach(khoId, hangHoaId, loHangId, tenQuyCach, session) {
    if (tenQuyCach) return true;
    return lotHasQuyCachStock(khoId, hangHoaId, loHangId || null, session);
}

module.exports = { shouldSyncQuyCach };
