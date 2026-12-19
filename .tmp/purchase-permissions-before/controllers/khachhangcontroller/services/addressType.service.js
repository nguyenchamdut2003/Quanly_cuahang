const lifecycle = require('../../../services/addressTypeLifecycle.service');

// Keep the existing module API for address forms/exports; mutations share the
// exact implementation used by the supplier catalog controller.
module.exports = {
    loadAddressTypes: options => lifecycle.loadAddressTypes(options),
    createAddressType: payload => lifecycle.createAddressType(payload),
    updateAddressType: (addressTypeId, payload) => lifecycle.mutateAddressType({ addressTypeId, operation: 'update', payload }),
    removeAddressType: addressTypeId => lifecycle.mutateAddressType({ addressTypeId, operation: 'remove' })
};
