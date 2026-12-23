module.exports = {
  BRANCH_TYPES: [
    'Head Office',
    'Regional Office',
    'Local Branch',
    // Legacy values preserved for backwards compatibility
    'Retail Store',
    'Warehouse',
  ],
  PRIMARY_BRANCH_TYPES: ['Head Office', 'Regional Office', 'Local Branch'],
  DEFAULT_BRANCH_TYPE: 'Local Branch',
  BRANCH_CODE_PREFIX: 'BR-',
  BRANCH_CODE_PAD: 4,
  SORT_FIELDS: [
    'id',
    'code',
    'name',
    'company_name',
    'type',
    'phone',
    'city',
    'state',
    'active',
    'createdAt',
    'updatedAt',
  ],
};
