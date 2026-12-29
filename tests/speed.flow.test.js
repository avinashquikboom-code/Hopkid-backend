/**
 * The queries that were rewritten to be fast must still give the right stock, money and permissions.
 * See docs/PERFORMANCE.md.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { skip, startApi } = require('./support/api');

const stamp = Date.now().toString(36).toUpperCase();
let api;
let crm;
let admin;
let first;
let second;
let seller;
let shoes; // three variants of one product
const as = (who, body) => ({ ...who, body });
const get = (path) => api.must('GET', `/crm${path}`, crm);
const post = (path, body) => api.must('POST', `/crm${path}`, as(crm, body));
const bill = (lines, more = {}) => post('/pos/checkout', { branch_id: first.id, salesman_id: seller.id, payment_mode: 'CASH', items: lines.map(([variant, qty]) => ({ variant_id: variant.id, qty, unit_cost: 500, tax_rate: 5 })), ...more });

/** { on hand, reserved } of a variant in a branch, straight from the database. */
const levelOf = async (variant, branch) => {
  const { crm: db } = require('../src/database');
  const level = await db.crmInventoryLevel.findUnique({ where: { variant_id_branch_id: { variant_id: variant.id, branch_id: branch.id } } });
  return level && [level.on_hand, level.reserved];
};
const movementsOf = async (reference) => {
  const { crm: db } = require('../src/database');
  const rows = await db.crmStockMovement.findMany({ where: { reference }, orderBy: { id: 'asc' } });
  return rows.map((m) => [m.type, m.variant_id, m.branch_id, m.previous_quantity, m.qty_change, m.balance_after]);
};
const totalsAgree = async () => {
  const { crmPool } = require('../src/database');
  const { rows } = await crmPool.query(`
    SELECT v.id FROM "CrmVariant" v WHERE v.stock_qty <> (SELECT COALESCE(SUM(on_hand - reserved), 0) FROM "CrmInventoryLevel" l WHERE l.variant_id = v.id)
    UNION ALL SELECT p.id FROM "CrmProduct" p WHERE p.total_stock <> (SELECT COALESCE(SUM(stock_qty), 0) FROM "CrmVariant" v WHERE v.product_id = p.id)`);
  assert.deepEqual(rows, [], 'the totals of variants and products match the branches');
};

test.before(async () => {
  if (skip) return;
  api = await startApi();
  crm = { token: api.tokens.crm };
  admin = { token: api.tokens.admin };
  const branch = (name) => post('/branches', { name: `${name} ${stamp}`, type: 'Retail Store', city: 'Pune', state: 'Maharashtra' }).then((r) => r.item ?? r.branch ?? r.data);
  first = await branch('First');
  second = await branch('Second');
  const { employee, item } = await post('/employees', { firstName: 'Seller', lastName: stamp, designation: 'Sales Executive', phone: `9${String(Date.now()).slice(-9)}`, branchId: first.id });
  seller = employee ?? item;
  const product = (await api.must('POST', '/admin/products', as(admin, {
    name: `Speed, "shoe" ${stamp}`, basePrice: 500, mrp: 600, status: 'ACTIVE', websiteVisible: true,
    variants: ['1', '2', '3'].map((size) => ({ sku: `SP${size}-${stamp}`, barcode: `77${size}${stamp}`, size, color: 'Red', mrp: 600, sellingPrice: 500, costPrice: 200, stock: 0 })),
  }))).data;
  shoes = product.variants.map((v) => ({ id: Number(v.id), sku: v.sku }));
  const { item: supplier } = await post('/contacts/suppliers', { name: `Supplier ${stamp}`, phone: `8${String(Date.now()).slice(-9)}` });
  const buy = (at, lines) => post('/purchases', { supplier_id: supplier.id, branch_id: at.id, items: lines.map(([v, qty]) => ({ variant_id: v.id, qty, unit_cost: 200 })) });
  await buy(first, [[shoes[0], 10], [shoes[1], 10], [shoes[2], 1]]);
  await buy(second, [[shoes[2], 4]]);
});
test.after(() => api?.stop());

test('a bill takes every line out of its own branch and logs it', { skip }, async () => {
  const { invoice } = await bill([[shoes[1], 2], [shoes[0], 1], [shoes[1], 1]]);
  assert.deepEqual(await levelOf(shoes[0], first), [9, 0]);
  assert.deepEqual(await levelOf(shoes[1], first), [7, 0]);
  assert.deepEqual(await movementsOf(invoice.invoice_no), [
    ['STOCK_OUT', shoes[0].id, first.id, 10, -1, 9],
    ['STOCK_OUT', shoes[1].id, first.id, 10, -3, 7],
  ]);
  await totalsAgree();

  await post(`/pos/invoices/${invoice.id}/cancel`, { reason: 'Test' });
  assert.deepEqual(await levelOf(shoes[1], first), [10, 0]);
  await totalsAgree();
});

test('what the branch does not have comes from another branch, and a count never goes below zero', { skip }, async () => {
  const { invoice } = await bill([[shoes[0], 1], [shoes[2], 3]]);
  assert.deepEqual(await levelOf(shoes[2], first), [0, 0]);
  assert.deepEqual(await levelOf(shoes[2], second), [2, 0]);
  assert.deepEqual(await movementsOf(invoice.invoice_no), [
    ['STOCK_OUT', shoes[0].id, first.id, 10, -1, 9],
    ['TRANSFER_OUT', shoes[2].id, second.id, 4, -2, 2],
    ['TRANSFER_IN', shoes[2].id, first.id, 1, 2, 3],
    ['STOCK_OUT', shoes[2].id, first.id, 3, -3, 0],
  ]);
  const { invoice: more } = await bill([[shoes[2], 5]]);
  assert.deepEqual(await levelOf(shoes[2], second), [0, 0]);
  await post(`/pos/invoices/${more.id}/cancel`, { reason: 'Only what was taken comes back' });
  assert.deepEqual(await levelOf(shoes[2], first), [2, 0]);
  await totalsAgree();
});

test('the same bill sent twice is saved once, and only for its own branch', { skip }, async () => {
  const idempotency_key = `bill-${stamp}`;
  const before = await levelOf(shoes[0], first);
  const { invoice } = await bill([[shoes[0], 1]], { idempotency_key });
  const { invoice: again } = await bill([[shoes[0], 1]], { idempotency_key });
  assert.equal(again.id, invoice.id);
  assert.deepEqual(await levelOf(shoes[0], first), [before[0] - 1, 0]);
  const { invoice: other } = await bill([[shoes[0], 1]], { idempotency_key: `${idempotency_key}-2` });
  assert.notEqual(other.id, invoice.id);
});

test('two tills that sell the same goods at the same moment both count', { skip }, async () => {
  const before = await levelOf(shoes[1], first);
  await Promise.all([1, 2, 3, 4, 5].map(() => bill([[shoes[1], 1], [shoes[0], 1]])));
  assert.deepEqual(await levelOf(shoes[1], first), [before[0] - 5, 0]);
  await totalsAgree();
});

test('stock is held, sent out and given back for all lines of an order at once', { skip }, async () => {
  const stock = require('../src/modules/inventory/stock.service');
  const { crmTransaction } = require('../src/database');
  const branch = { id: second.id, name: second.name };
  const lines = shoes.map((v) => ({ variantId: v.id, qty: 2 }));
  const run = (step, info = { reference: `ORD-${stamp}` }, qty) => crmTransaction((tx) => stock[step](tx, { lines: qty ? lines.map((l) => ({ ...l, qty })) : lines, branch, info: { type: 'STOCK_IN', ...info } }));
  const levels = () => Promise.all(shoes.map((v) => levelOf(v, second)));

  // Two of these variants were never in this branch.
  await run('addStock', { reference: `IN-${stamp}` }, 5);
  assert.deepEqual(await levels(), [[5, 0], [5, 0], [5, 0]]);
  await run('reserveStock');
  assert.deepEqual(await levels(), [[5, 2], [5, 2], [5, 2]]);
  await run('releaseStock');
  assert.deepEqual(await levels(), [[5, 0], [5, 0], [5, 0]]);
  await run('reserveStock');
  await run('fulfilStock');
  assert.deepEqual(await levels(), [[3, 0], [3, 0], [3, 0]]);
  assert.deepEqual((await movementsOf(`ORD-${stamp}`)).filter(([, id]) => id === shoes[0].id).map(([type, , , ...figures]) => [type, ...figures]), [
    ['ORDER_RESERVED', 5, -2, 3], ['ORDER_RELEASED', 3, 2, 5], ['ORDER_RESERVED', 5, -2, 3], ['ORDER_FULFILLED', 5, -2, 3],
  ]);
  // One line too many refuses them all.
  await assert.rejects(crmTransaction((tx) => stock.removeStock(tx, { lines: [{ variantId: shoes[0].id, qty: 1 }, { variantId: shoes[1].id, qty: 99 }], branch, info: { type: 'STOCK_OUT' } })), { code: 'INSUFFICIENT_STOCK' });
  assert.deepEqual(await levels(), [[3, 0], [3, 0], [3, 0]]);
  await totalsAgree();
});

test('all till sessions together add up to the single ones', { skip }, async () => {
  for (const branch of [first, second]) await post('/pos/sales-register/open', { branch_id: branch.id, opening_cash: 100 });
  const { invoice } = await bill([[shoes[0], 1]]);
  await post('/payments', { txn_type: 'TAKE_MONEY_OUT', party_name: 'Tea', payment_mode: 'CASH', amount: 20, branch_id: second.id });
  const { items } = await get('/pos/registers');
  const single = {};
  for (const branch of [first, second]) {
    const register = items.find((r) => r.branch_id === branch.id);
    single[branch.id] = (await get(`/pos/registers/${register.id}/summary`)).paymentSummary;
    const { totals } = await get(`/pos/registers/consolidated-summary?branchId=${branch.id}`);
    for (const key of ['cash_payment', 'gross_sales', 'net_sales', 'withdrawal', 'system_cash']) assert.equal(totals[key], single[branch.id][key], `${key} of ${branch.name}`);
  }
  assert.equal(single[first.id].system_cash, 100 + invoice.total_amount);
  const { totals } = await get('/pos/registers/consolidated-summary');
  assert.equal(totals.system_cash, single[first.id].system_cash + single[second.id].system_cash);
});

test('the files hold the same figures as the screens', { skip }, async () => {
  const file = async (path) => (await api.call('GET', path, path.startsWith('/crm') ? crm : admin)).text.replace(/^\uFEFF/, '').split('\r\n');
  const [header, row, ...rest] = await file(`/admin/products/export?search=SP1-${stamp}`);
  assert.equal(header, 'Name,SKU,Barcode,Category,Brand,MRP,Selling price,Stock,Variants,Status');
  assert.deepEqual(rest, []);
  const [shown] = (await api.must('GET', `/admin/products?search=SP1-${stamp}`, admin)).data;
  assert.equal(row, `"Speed, ""shoe"" ${stamp}",SP1-${stamp},771${stamp},,,600,500,${shown.totalStock},3,ACTIVE`);

  // Every page of the register together is the file, with no line twice or missing.
  const pages = [];
  for (let page = 1; ; page += 1) {
    const { items, totalPages } = await get(`/reports/sales/item-register?search=${stamp}&limit=3&page=${page}`);
    pages.push(...items.map((i) => `${i.sr_no}|${i.invoice_no}|${i.item_code}|${i.qty}`));
    if (page >= totalPages) break;
  }
  assert.ok(pages.length > 10);
  const { getAllSalesItemRegisterRows } = require('../src/modules/crm/reports/salesItemRegister.service');
  assert.deepEqual(pages, (await getAllSalesItemRegisterRows({ search: stamp })).map((i) => `${i.sr_no}|${i.invoice_no}|${i.item_code}|${i.qty}`));
});

test('stock can be listed by its state, page by page', { skip }, async () => {
  const list = async (state) => {
    const rows = [];
    for (let page = 1; ; page += 1) {
      const { data, meta } = await api.must('GET', `/admin/inventory?search=${stamp}&stockStatus=${state}&limit=2&page=${page}&sortBy=sku&sortOrder=asc`, admin);
      rows.push(...data);
      if (page >= meta.totalPages) return assert.equal(rows.length, meta.total), rows;
    }
  };
  const all = await list('');
  const states = { OUT_OF_STOCK: (r) => r.availableQuantity <= 0, LOW_STOCK: (r) => r.availableQuantity > 0 && r.availableQuantity <= r.lowStockThreshold, IN_STOCK: (r) => r.availableQuantity > r.lowStockThreshold };
  for (const [state, test_] of Object.entries(states)) {
    const rows = await list(state);
    assert.ok(rows.every((r) => r.stockStatus === state));
    assert.deepEqual(rows.map((r) => r.id).sort(), all.filter(test_).map((r) => r.id).sort(), state);
  }
  const file = (await api.call('GET', `/admin/inventory/export?search=${stamp}`, admin)).text;
  assert.equal(file.split('\r\n').length, all.length + 1);
});

test('a changed role and an ended session count from the next request', { skip }, async () => {
  const { item: role } = await post('/roles', { name: `Quick ${stamp}`, permissions: { pos: { canView: true } } });
  const login = { username: `quick${stamp}`.toLowerCase(), password: 'quick-pass-1' };
  const made = await post('/users', { ...login, name: 'Quick', email: `quick${stamp}@test.local`, roleId: role.id, branchId: first.id });
  const user = made.item ?? made.user;
  const { token } = await api.must('POST', '/crm/auth/login', { body: login });
  const see = async (path) => (await api.call('GET', path, { token })).status;
  assert.equal(await see('/crm/pos/invoices'), 200);
  await api.must('PUT', `/crm/roles/${role.id}`, as(crm, { name: `Quick ${stamp}`, permissions: { pos: { canView: false }, inventory: { canView: true } } }));
  assert.equal(await see('/crm/pos/invoices'), 403);
  assert.equal(await see('/crm/inventory/variants'), 200);
  const { crm: db } = require('../src/database');
  await db.crmUser.update({ where: { id: user.id }, data: { active: 0 } });
  assert.ok([401, 403].includes(await see('/crm/inventory/variants')), 'a user who is switched off is out at once');
  await db.crmUser.update({ where: { id: user.id }, data: { active: 1 } });
  assert.equal(await see('/crm/inventory/variants'), 200);
  await db.crmSession.deleteMany({ where: { userId: user.id } });
  assert.equal(await see('/crm/inventory/variants'), 401);
});

test('answers are compressed for clients that ask for it, and only for those', { skip }, async () => {
  const sizeOf = (encoding) =>
    new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: api.port, path: '/api/v1/crm/stock-movements', headers: { Authorization: `Bearer ${crm.token}`, 'Accept-Encoding': encoding } }, (res) => {
        let size = 0;
        res.on('data', (chunk) => (size += chunk.length)).on('end', () => resolve({ size, encoding: res.headers['content-encoding'] }));
      }).on('error', reject);
    });
  const [plain, gzip, brotli] = await Promise.all(['identity', 'gzip', 'gzip, br'].map(sizeOf));
  assert.equal(plain.encoding, undefined);
  assert.equal(gzip.encoding, 'gzip');
  assert.equal(brotli.encoding, 'br');
  assert.ok(gzip.size < plain.size / 3 && brotli.size < plain.size / 3);
});
