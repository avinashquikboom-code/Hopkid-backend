const express = require('express');
const { badRequest } = require('../../../common/http/errors');
const { authenticateCrm } = require('../middleware/crmAuth');
const branchesRoutes = require('../branches/branch.routes');
const categoriesRoutes = require('./categories.routes');
const subCategoriesRoutes = require('./subCategories.routes');
const banksRoutes = require('./banks.routes');
const departmentsRoutes = require('./departments.routes');
const colorsRoutes = require('./colors.routes');
const sizesRoutes = require('./sizes.routes');
const sizeGroupsRoutes = require('./sizeGroups.routes');
const { addMasterRoutes } = require('./masterRoutes');

/** Business documents that share the table. They are written by their own screens only. */
const DOCUMENTS = ['purchase-returns', 'stock-verification', 'exchanges'];

const router = express.Router();
router.use(authenticateCrm);
router.use('/branches', branchesRoutes);
router.use('/categories', categoriesRoutes);
router.use('/sub-categories', subCategoriesRoutes);
router.use('/banks', banksRoutes);
router.use('/departments', departmentsRoutes);
router.use('/colors', colorsRoutes);
router.use('/sizes', sizesRoutes);
router.use('/size-groups', sizeGroupsRoutes);
addMasterRoutes(router, '/:collection', {
  permission: 'masters',
  defaultLimit: 20,
  collectionOf: ({ params: { collection } }, writing = false) => {
    if (!/^[a-z][a-z-]{1,40}$/.test(collection)) throw badRequest('Unknown master list.');
    if (writing && DOCUMENTS.includes(collection)) throw badRequest('These records cannot be changed here.');
    return collection;
  },
});

module.exports = router;
