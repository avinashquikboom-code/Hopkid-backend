/**
 * Every permission the ecommerce admin knows about. The panel hides menus and buttons with
 * these codes and the API enforces the same ones (see requirePermission).
 *
 * The rows are inserted by prisma/main/migrations. After adding a code here, add a migration
 * that inserts it too; tests/permissions.test.js fails when the two differ.
 */
const MODULES = {
  dashboard: ['view'],
  orders: ['view', 'update', 'export'],
  returns: ['manage'],
  refunds: ['manage'],
  reviews: ['moderate'],
  products: ['view', 'create', 'update', 'delete'],
  categories: ['view', 'create', 'update', 'delete'],
  inventory: ['view', 'manage'],
  customers: ['view', 'update'],
  coupons: ['view', 'manage'],
  marketing: ['view', 'manage'],
  reports: ['view'],
  users: ['view', 'create', 'update', 'deactivate'],
  roles: ['create', 'delete'],
  permissions: ['manage'],
  integrations: ['view', 'manage'],
  store_settings: ['view', 'manage'],
  audit_logs: ['view', 'export'],
  data_reset: ['view'],
};

const PERMISSIONS = Object.entries(MODULES).flatMap(([module, actions]) =>
  actions.map((action) => ({
    code: `${module}.${action}`,
    module,
    description: `${action[0].toUpperCase()}${action.slice(1)} ${module.replace(/_/g, ' ')}`,
  }))
);

const SUPER_ADMIN = 'SUPER_ADMIN';

module.exports = { PERMISSIONS, SUPER_ADMIN };
