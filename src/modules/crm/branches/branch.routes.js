const express = require('express');
const { authenticateCrm, requireCrmPermission } = require('../middleware/crmAuth');
const controller = require('./branch.controller');

const router = express.Router();
router.use(authenticateCrm);

router.get('/', requireCrmPermission('masters', 'canView'), controller.listBranches);
router.get('/stats', requireCrmPermission('masters', 'canView'), controller.getBranchStats);
router.get('/:id', requireCrmPermission('masters', 'canView'), controller.getBranchById);
router.post('/', requireCrmPermission('masters', 'canCreate'), controller.createBranch);
router.put('/:id', requireCrmPermission('masters', 'canEdit'), controller.updateBranch);
router.patch('/:id/status', requireCrmPermission('masters', 'canEdit'), controller.updateBranchStatus);
router.delete('/:id', requireCrmPermission('masters', 'canDelete'), controller.deleteBranch);

module.exports = router;
