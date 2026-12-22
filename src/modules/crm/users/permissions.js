const MODULES = [
  'dashboard', 'masters', 'inventory', 'contacts', 'purchase', 'stock_transfer', 'pos', 'sales', 'payments', 'reports', 'crm', 'gift_cards',
  'utilities', 'user_management', 'settings', 'manage',
];
const ACTIONS = { canView: 'can_view', canCreate: 'can_create', canEdit: 'can_edit', canDelete: 'can_delete' };

/**
 * Roles are stored as { module: { canView, canCreate, canEdit, canDelete } }. The panel may also
 * send a list of rows: [{ module, can_view, ... }].
 */
function toPermissionMap(input) {
  const rows = Array.isArray(input) ? input.map((row) => [row?.module, row]) : Object.entries(input && typeof input === 'object' ? input : {});
  const map = {};
  for (const [module, given] of rows) {
    if (!MODULES.includes(module) || !given || typeof given !== 'object') continue;
    map[module] = Object.fromEntries(Object.entries(ACTIONS).map(([camel, snake]) => [camel, [true, 1].includes(given[camel] ?? given[snake])]));
  }
  return map;
}

module.exports = { MODULES, toPermissionMap };
