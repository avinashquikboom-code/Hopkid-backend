/** A day in the shop: buy goods, move them, bill them, take money, cancel, and hand over online orders. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startApi } = require('./support/api');

const stamp = Date.now().toString(36).toUpperCase();
const mobile = `9${String(Date.now()).slice(-9)}`;
let api;
let crm;
let branches;
let variant;
let customer;
let salesman_id;

const as = (body) => ({ ...crm, body });
const get = (path) => api.must('GET', `/crm${path}`, crm);
const post = (path, body) => api.must('POST', `/crm${path}`, as(body));
/** With the stock of all branches: the list of variants shows only that of the user's branch. */
const findVariant = async () => (await get(`/inventory/products/${variant.product_id}`)).variants.find((v) => v.id === variant.id);
const findCustomer = async () => (await get(`/contacts/customers?search=${mobile}`)).items.find((c) => c.id === customer.id);

test.before(async () => {
  if (skip) return;
  api = await startApi();
  crm = { token: api.tokens.crm };
});
test.after(() => api?.stop());

test('goods that are bought come into stock and can move to another branch', { skip }, async () => {
  const { item: second } = await post('/branches', { code: `HK-${stamp}`, name: `Shop ${stamp}`, type: 'Retail Store', city: 'Pune', state: 'Maharashtra' }).then((r) => ({ item: r.item ?? r.branch ?? r.data }));
  // The test database keeps every branch ever made, so the default one may sit past the first page: prefer it, else any other.
  const others = (await get('/branches?limit=100')).items.filter((b) => b.id !== second.id);
  const [first] = [...others.filter((b) => b.is_default), ...others];
  branches = [first, second];
  // Without a branch of their own, so that they can sell in both.
  const { employee, item: person } = await post('/employees', { firstName: 'Seller', lastName: stamp, designation: 'Sales Executive', phone: `7${mobile.slice(1)}` });
  salesman_id = (employee ?? person).id;
  const made = await post('/inventory/products', { name: `Kid shoe ${stamp}`, sku: `KS-${stamp}`, barcode: `89${stamp}`, selling_price: 500, mrp: 600, purchase_price: 200, tax_rate: 5, stock_qty: 0 });
  [variant] = (await get(`/inventory/products/${made.item.id}`)).variants;

  const { item: supplier } = await post('/contacts/suppliers', { name: `Supplier ${stamp}`, phone: mobile });
  const { item: purchase } = await post('/purchases', { supplier_id: supplier.id, branch_id: first.id, items: [{ variant_id: variant.id, qty: 20, unit_cost: 200, tax_percent: 5 }], paid_amount: 1000 });
  assert.equal(purchase.total_amount, 4200);
  assert.equal((await findVariant()).stock_qty, 20);
  const ledger = await get(`/contacts/suppliers/${supplier.id}/ledger`);
  assert.ok(ledger);

  await post('/stock-transfers', { source_branch_id: first.id, dest_branch_id: second.id, items: [{ variant_id: variant.id, qty: 5 }] });
  assert.equal((await findVariant()).stock_qty, 20);
  const tooMany = await api.call('POST', '/crm/stock-transfers', as({ source_branch_id: second.id, dest_branch_id: first.id, items: [{ variant_id: variant.id, qty: 50 }] }));
  assert.equal(tooMany.status, 409);
  await post('/purchase-returns', { supplier_id: supplier.id, branch_id: first.id, reason: 'Damaged', items: [{ variant_id: variant.id, qty: 2, unit_cost: 200, tax_percent: 5 }] });
  assert.equal((await findVariant()).stock_qty, 18);
});

test('a bill uses the coupon, voucher, credit and points once, and cancelling gives them back', { skip }, async () => {
  await post('/masters/coupons', { name: 'Fifty off', code: `C${stamp}`, discount_type: 'FIXED', discount_value: 50, min_bill_amount: 100, active: true });
  await post('/vouchers', { code: `V${stamp}`, title: 'Gift', initial_value: 100 });
  customer = (await post('/contacts/customers', { name: `Buyer ${stamp}`, mobile, credit_balance: 60, loyalty_points: 40 })).item;

  const checked = await post('/pos/validate-coupon', { code: `C${stamp}`, billAmount: 900 });
  assert.equal(checked.discountAmount, 50);
  assert.equal((await api.call('POST', '/crm/pos/checkout', as({ items: [] }))).status, 400);

  const { invoice } = await post('/pos/checkout', {
    branch_id: branches[0].id, salesman_id, customer_id: customer.id, payment_mode: 'CASH', items: [{ variant_id: variant.id, qty: 2, unit_cost: 500, discount_percent: 10, tax_rate: 5 }],
    coupon_code: `C${stamp}`, coupon_discount: 50, voucher_code: `V${stamp}`, voucher_amount: 100, redeemed_credits: 60, redeemed_loyalty: 40, status: 'COMPLETED',
  });
  assert.equal(invoice.total_amount, 650);
  assert.equal(invoice.payment_status, 'PAID');
  assert.equal((await findVariant()).stock_qty, 16);
  assert.equal((await findCustomer()).credit_balance, 0);
  const reused = await api.call('POST', '/crm/pos/checkout', as({ branch_id: branches[0].id, salesman_id, items: [{ variant_id: variant.id, qty: 1, unit_cost: 500 }], voucher_code: `V${stamp}`, voucher_amount: 100 }));
  assert.ok(reused.status >= 400 && reused.status < 500, 'a used voucher is refused');

  const pdf = await api.call('GET', `/crm/pos/invoices/${invoice.id}/pdf`, crm);
  assert.ok(pdf.text.startsWith('%PDF'));
  assert.equal((await get(`/invoices/${invoice.id}`)).invoice.id, invoice.id);

  await post(`/pos/invoices/${invoice.id}/cancel`, { reason: 'Wrong size' });
  assert.equal((await findVariant()).stock_qty, 18);
  const after = await findCustomer();
  assert.equal(after.credit_balance, 60);
  assert.equal(after.loyalty_points, 40);
  assert.equal(after.total_purchase, 0);
  const twice = await api.call('POST', `/crm/pos/invoices/${invoice.id}/cancel`, as({ reason: 'Again' }));
  assert.ok(twice.status >= 400 && twice.status < 500);
  assert.equal((await post('/pos/validate-voucher', { code: `V${stamp}`, billAmount: 900 })) !== null, true);
});

test('a bill on credit is paid off later and never more than is due', { skip }, async () => {
  const { invoice } = await post('/pos/checkout', { branch_id: branches[0].id, salesman_id, customer_id: customer.id, payment_mode: 'CREDIT', items: [{ variant_id: variant.id, qty: 1, unit_cost: 500 }] });
  assert.equal(invoice.due_amount, 500);
  assert.equal((await findCustomer()).due_payment, 500);
  assert.equal((await api.call('POST', `/crm/pos/invoices/${invoice.id}/receive-payment`, as({ amount: 900, payment_mode: 'CASH' }))).status, 400);
  await post(`/pos/invoices/${invoice.id}/receive-payment`, { amount: 200, payment_mode: 'CASH' });
  const { invoice: paid } = await post(`/pos/invoices/${invoice.id}/receive-payment`, { amount: 300, payment_mode: 'UPI' });
  assert.equal(paid.payment_status, 'PAID');
  assert.equal((await findCustomer()).due_payment, 0);
});

test('empty form fields are accepted for payments and bills', { skip }, async () => {
  const { item } = await post('/payments', { txn_type: 'ADD_MONEY', party_name: '', payment_mode: 'CASH', amount: 50, reference_no: '', branch_id: branches[0].id, notes: '' });
  assert.equal(item.party_name, '');
  const line = { variant_id: variant.id, qty: 1, unit_cost: 500, discount_percent: '', additional_discount_percent: '', tax_rate: '' };
  const { invoice } = await post('/pos/checkout', { branch_id: branches[0].id, salesman_id, items: [line], payment_mode: '', flat_discount: '', additional_charges: '', coupon_discount: '', voucher_amount: '', redeemed_credits: '', redeemed_loyalty: '' });
  assert.equal(invoice.total_amount, 500);
});

test('a held bill sells nothing', { skip }, async () => {
  const before = (await findVariant()).stock_qty;
  const { invoice } = await post('/pos/checkout', { branch_id: branches[0].id, salesman_id, items: [{ variant_id: variant.id, qty: 1, unit_cost: 500 }], status: 'HOLD' });
  assert.ok((await get('/pos/holds')).items.some((h) => h.id === invoice.id));
  await api.must('DELETE', `/crm/pos/holds/${invoice.id}`, crm);
  assert.equal((await findVariant()).stock_qty, before);
});

test('the register counts the cash of its own branch', { skip }, async () => {
  const branch_id = branches[1].id;
  const { item: register } = await post('/pos/sales-register/open', { branch_id, opening_cash: 1000 });
  assert.equal((await api.call('POST', '/crm/pos/sales-register/open', as({ branch_id, opening_cash: 1 }))).status, 409);
  await post('/pos/checkout', { branch_id, salesman_id, payment_mode: 'MULTIPLE', items: [{ variant_id: variant.id, qty: 1, unit_cost: 500 }], payments: [{ payment_mode: 'CASH', amount: 300 }, { payment_mode: 'UPI', amount: 200 }] });
  await post(`/pos/sales-register/${register.id}/cash-control`, { type: 'CASH_OUT', amount: 50, notes: 'Tea' });
  const { item: closed } = await post(`/pos/sales-register/${register.id}/close`, { actual_cash: 1250 });
  assert.equal(closed.expected_cash, 1250);
});

test('an online order goes to a store, is packed and handed over', { skip }, async () => {
  const before = (await findVariant()).stock_qty;
  const { order } = await api.must('POST', '/ecommerce/orders', as({ customer_name: 'Online buyer', customer_mobile: mobile, delivery_address: { line1: 'x', city: 'Pune' }, payment_mode: 'COD', items: [{ variant_id: variant.id, qty: 2 }] }));
  assert.equal((await findVariant()).stock_qty, before - 2);
  await api.must('PATCH', `/crm/online-orders/${order.id}/assign-store`, as({ branchId: branches[1].id }));
  for (const status of ['ACCEPTED_BY_STORE', 'PREPARING', 'PACKED', 'READY_FOR_DISPATCH']) await api.must('PATCH', `/crm/online-orders/${order.id}/status`, as({ status }));
  // The store packs. Sending out is done by the office.
  assert.equal((await api.call('POST', `/crm/pos/online-orders/${order.id}/handover`, as({ agentName: 'Ravi' }))).status, 403);
  await api.must('PATCH', `/admin/ecommerce/orders/${order.id}/status`, { token: api.tokens.admin, body: { status: 'SHIPPED', note: 'Ravi' } });
  assert.equal((await findVariant()).stock_qty, before - 2);
});

test('a role decides what its users can do', { skip }, async () => {
  assert.equal((await api.call('GET', '/crm/users')).status, 401);
  const { item: role } = await post('/roles', { name: `Cashier ${stamp}`, permissions: { pos: { canView: true, canCreate: true } } });
  const login = { username: `cash${stamp}`.toLowerCase(), password: 'cashier-pass-1' };
  await post('/users', { ...login, name: 'Cashier', email: `cash${stamp}@test.local`, roleId: role.id, branchId: branches[1].id });
  const { token } = await api.must('POST', '/crm/auth/login', { body: login });
  assert.equal((await api.call('GET', '/crm/pos/invoices', { token })).status, 200);
  assert.equal((await api.call('GET', '/crm/users', { token })).status, 403);
  assert.equal((await api.call('POST', '/crm/purchases', { token, body: {} })).status, 403);
});

test('webhooks to private addresses are refused', { skip }, async () => {
  for (const url of ['http://127.0.0.1/x', 'http://169.254.169.254/latest', 'http://localhost:5432']) {
    const res = await api.call('POST', '/crm/webhooks', as({ name: 'Bad', url, events: ['order.created'] }));
    assert.equal(res.status, 400, `${url} answered ${res.text}`);
  }
});
