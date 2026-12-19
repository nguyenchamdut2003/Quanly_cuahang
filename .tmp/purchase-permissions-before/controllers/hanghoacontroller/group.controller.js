const service = require('./services/productGroup.service');

exports.addGroup = function(req, res, next) {
    return service.addGroup(req, res, next);
};

exports.updateGroup = function(req, res, next) {
    return service.updateGroup(req, res, next);
};

exports.removeGroup = function(req, res, next) {
    return service.removeGroup(req, res, next);
};

exports.listGroups = function(req, res, next) {
    return service.listGroups(req, res, next);
};

exports.groupDeletionPreview = function(req, res, next) {
    return service.groupDeletionPreview(req, res, next);
};

exports.reactivateGroup = function(req, res, next) {
    return service.reactivateGroup(req, res, next);
};



