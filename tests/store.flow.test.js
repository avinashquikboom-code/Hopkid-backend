/** The online store from new account to refund, and the ecommerce admin that runs it. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startApi, ADMINS } = require('./support/api');

const stamp = Date.now().toString(36).toUpperCase();
let api;
let admin;
let customer;
test.before(async () => {
  if (!skip) api = await startApi();
  admin = api && { token: api.tokens.admin };
});
test.after(() => api?.stop());

const as = (who, body) => ({ ...who, body });
const address = { fullName: 'Asha Rao', phone: '98765 43210', line1: '12 Hill Road', city: 'Mumbai', state: 'Maharashtra', postalCode: '400050' };
const stockOf = async (variantId) => {
  const { data } = await api.must('GET', `/admin/inventory?search=${stamp}&limit=100`, admin);
  return data.filter((row) => row.variantId === String(variantId)).reduce((sum, row) => sum + row.availableQuantity, 0);
};

let product;
let variant;

test('a product made in the admin is on sale in the storefront', { skip }, async () => {
  const { must } = api;
  const category = (await must('POST', '/admin/categories', as(admin, { name: `Shoes ${stamp}` }))).data;
  const brand = (await must('POST', '/admin/brands', as(admin, { name: `Hop ${stamp}` }))).data;
  product = (
    await must('POST', '/admin/products', as(admin, {
      name: `Runner ${stamp}`, categoryId: Number(category.id), brandId: Number(brand.id), basePrice: 900, mrp: 1000, status: 'ACTIVE', websiteVisible: true,
      variants: [{ sku: `RUN-${stamp}`, size: '5', color: 'Blue', mrp: 1000, sellingPrice: 900, costPrice: 400, stock: 10 }],
    }))
  ).data;
  [variant] = product.variants;
  const { data } = await must('GET', `/storefront/products?search=${stamp}`);
  assert.equal(data.length, 1);
  assert.equal(data[0].name, `Runner ${stamp}`);
  assert.equal((await must('GET', `/storefront/products/${product.slug || product.id}`)).data.variants.length, 1);
  assert.equal(await stockOf(variant.id), 10);
});

test('a customer can register, sign in, refresh and sign out', { skip }, async () => {
  const { must, call } = api;
  const email = `asha-${stamp}@test.local`.toLowerCase();
  const { data } = await must('POST', '/auth/register', { body: { fullName: 'Asha Rao', email, password: 'secret-123' } });
  assert.equal(JSON.stringify(data).includes('password_hash'), false);
  assert.equal((await call('POST', '/auth/register', { body: { fullName: 'Asha Rao', email, password: 'secret-123' } })).status, 409);
  assert.equal((await call('POST', '/auth/login', { body: { identifier: email, password: 'wrong-one' } })).status, 401);

  const signedIn = (await must('POST', '/auth/login', { body: { identifier: email, password: 'secret-123' } })).data;
  const next = (await must('POST', '/auth/refresh', { body: { refreshToken: signedIn.refreshToken } })).data;
  assert.equal((await call('POST', '/auth/refresh', { body: { refreshToken: signedIn.refreshToken } })).status, 401, 'a refresh token works once');
  customer = { token: next.accessToken };
  assert.equal((await must('GET', '/customers/profile', customer)).data.email, email);
  // A customer is not an admin, and an admin of the store is not a CRM user.
  assert.ok([401, 403].includes((await call('GET', '/admin/products', customer)).status));
  assert.equal((await call('GET', '/crm/branches', admin)).status, 401);
});

test('an order takes stock once, follows its steps, and can be returned and refunded', { skip }, async () => {
  const { must, call } = api;
  const code = `SAVE${stamp}`;
  const coupon = (await must('POST', '/ecommerce/coupons', as(admin, { name: 'Ten off', code, type: 'PERCENTAGE', discountValue: 10, status: 'ACTIVE', channels: ['ECOM_WEB'] }))).data;
  assert.ok(coupon.id);
  await must('POST', '/cart/items', as(customer, { variantId: String(variant.id), quantity: 2 }));
  assert.ok((await call('POST', '/cart/items', as(customer, { variantId: String(variant.id), quantity: 50 }))).status >= 400);

  const body = { items: [{ variantId: String(variant.id), quantity: 2 }], shippingAddress: address, paymentMethod: 'COD', deliveryMethod: 'standard', couponCode: code, idempotencyKey: `order-${stamp}` };
  const order = (await must('POST', '/orders', as(customer, body))).data;
  assert.equal(order.subtotal, 1800);
  assert.equal(order.discountTotal, 180);
  assert.equal(order.grandTotal, 1620 + order.shippingTotal);
  const again = (await must('POST', '/orders', as(customer, body))).data;
  assert.equal(again.id, order.id, 'pressing the button twice places one order');
  assert.equal(await stockOf(variant.id), 8, 'the goods are held as soon as the order is placed');
  assert.equal((await must('GET', '/cart', customer)).data.items.length, 0);

  for (const status of ['CONFIRMED', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED']) {
    await must('PATCH', `/admin/ecommerce/orders/${order.id}/status`, as(admin, { status, note: 'Test' }));
  }
  assert.equal(await stockOf(variant.id), 8);
  assert.equal((await call('PATCH', `/admin/ecommerce/orders/${order.id}/status`, as(admin, { status: 'PENDING' }))).status >= 400, true);
  assert.equal((await must('GET', `/orders/${order.id}`, customer)).data.status, 'DELIVERED');
  await must('GET', `/admin/ecommerce/orders/${order.id}/invoice`, admin);

  const request = (await must('POST', `/orders/${order.id}/returns`, as(customer, { reason: 'Too small', items: [{ orderItemId: '1', quantity: 1 }] }))).data;
  await must('POST', `/admin/returns/${request.id}/approve`, as(admin, { adminNotes: 'Fine' }));
  await must('POST', `/admin/returns/${request.id}/schedule-pickup`, as(admin, { pickupScheduledAt: new Date(Date.now() + 86400000).toISOString() }));
  await must('POST', `/admin/returns/${request.id}/receive`, as(admin, {}));
  const inspected = (await must('POST', `/admin/returns/${request.id}/complete-inspection`, as(admin, { inspectionResult: 'PASSED', restock: true, notes: 'Good' }))).data;
  assert.ok(inspected);
  const amount = Number((await must('GET', `/admin/returns/${request.id}`, admin)).data.refundAmount);
  assert.equal(amount, 810);
  const refundBody = { returnRequestId: String(request.id), orderId: String(order.id), refundAmount: amount, refundMethod: 'ORIGINAL_PAYMENT', idempotencyKey: `refund-${stamp}` };
  const refund = (await must('POST', '/admin/refunds', as(admin, refundBody))).data;
  assert.equal((await call('POST', '/admin/refunds', as(admin, refundBody))).status, 409, 'a return is refunded once');
  const paid = (await must('POST', `/admin/refunds/${refund.id}/process`, as(admin, { manualConfirmed: true }))).data;
  assert.match(paid.status, /COMPLETED|PROCESSED|REFUNDED/);
});

test('cancelling an order puts its stock back', { skip }, async () => {
  const { must } = api;
  const before = await stockOf(variant.id);
  const order = (await must('POST', '/orders', as(customer, { items: [{ variantId: String(variant.id), quantity: 3 }], shippingAddress: address, paymentMethod: 'COD', deliveryMethod: 'standard' }))).data;
  await must('PATCH', `/admin/ecommerce/orders/${order.id}/status`, as(admin, { status: 'CONFIRMED' }));
  await must('PATCH', `/admin/ecommerce/orders/${order.id}/status`, as(admin, { status: 'CANCELLED', reason: 'Changed their mind' }));
  assert.equal(await stockOf(variant.id), before);
});

test('two people cannot both buy the last pair', { skip }, async () => {
  const { must, call } = api;
  const made = (
    await must('POST', '/admin/products', as(admin, { name: `Last ${stamp}`, basePrice: 500, status: 'ACTIVE', websiteVisible: true, variants: [{ sku: `LAST-${stamp}`, sellingPrice: 500, mrp: 500, stock: 1 }] }))
  ).data;
  const body = { items: [{ variantId: String(made.variants[0].id), quantity: 1 }], shippingAddress: address, paymentMethod: 'COD', deliveryMethod: 'standard' };
  const answers = await Promise.all([1, 2, 3, 4].map(() => call('POST', '/orders', as(customer, body))));
  assert.equal(answers.filter((a) => a.status < 300).length, 1);
  assert.equal(answers.some((a) => a.status >= 500), false);
});

test('roles limit what a new admin user can do', { skip }, async () => {
  const { must, call } = api;
  const permissions = (await must('GET', '/admin/ecommerce/permissions', admin)).data;
  const view = permissions.find((p) => p.code === 'orders.view');
  const role = (await must('POST', '/admin/ecommerce/roles', as(admin, { code: `VIEW_${stamp}`, name: `Viewer ${stamp}` }))).data;
  await must('PUT', `/admin/ecommerce/roles/${role.id}/permissions`, as(admin, { permissionIds: [view.id] }));
  const email = `viewer-${stamp}@test.local`.toLowerCase();
  const user = (await must('POST', '/admin/ecommerce/users', as(admin, { fullName: 'Viewer', email, roleCode: `VIEW_${stamp}`, password: 'viewer-pass-1' }))).data;
  const signIn = () => call('POST', '/auth/admin/login', { body: { email, password: 'viewer-pass-1' } });
  const viewer = { token: (await signIn()).body.data.accessToken };
  assert.equal((await call('GET', '/admin/ecommerce/orders', viewer)).status, 200);
  assert.equal((await call('GET', '/admin/ecommerce/users', viewer)).status, 403);
  assert.equal((await call('POST', '/admin/products', as(viewer, { name: 'x', basePrice: 1 }))).status, 403);

  await must('PATCH', `/admin/ecommerce/users/${user.id ?? user.user.id}/status`, as(admin, { isActive: false }));
  assert.ok([401, 403].includes((await call('GET', '/admin/ecommerce/orders', viewer)).status), 'turning a user off ends their session');
  assert.ok([401, 403].includes((await signIn()).status));
  assert.equal((await call('POST', '/auth/admin/login', { body: { email: ADMINS.ECOM_ADMIN_EMAIL, password: 'nope-nope' } })).status, 401);
});

test('stock moves between warehouses only when it is received', { skip }, async () => {
  const { must } = api;
  const [first] = (await must('GET', '/admin/inventory/warehouses', admin)).data;
  const second = (await must('POST', '/admin/inventory/warehouses', as(admin, { code: `W${stamp}`, name: `Store ${stamp}` }))).data;
  await must('POST', '/admin/inventory/receipts', as(admin, { warehouseId: Number(first.id), items: [{ variantId: Number(variant.id), receivedQuantity: 5, damagedQuantity: 1 }] }));
  const total = await stockOf(variant.id);
  const transfer = (await must('POST', '/admin/inventory/transfers', as(admin, { sourceWarehouseId: Number(first.id), destinationWarehouseId: Number(second.id), submitImmediately: true, items: [{ variantId: Number(variant.id), quantity: 2 }] }))).data;
  await must('PATCH', `/admin/inventory/transfers/${transfer.id}/receive`, as(admin, {}));
  assert.equal(await stockOf(variant.id), total);
});

test('integration secrets are never sent back', { skip }, async () => {
  const { must } = api;
  const list = (await must('GET', '/admin/ecommerce/integrations', admin)).data.items;
  assert.ok(list.length > 0);
  const text = JSON.stringify(list);
  assert.equal(/"(iv|tag|ciphertext)"/.test(text), false);
});

test('a data reset needs the phrase and a backup, and runs once', { skip }, async () => {
  const { must, call } = api;
  const body = { scope: 'TEMPORARY_DATA', categories: ['temporary_data'], idempotencyKey: `reset-${stamp}` };
  await must('POST', '/admin/ecommerce/data-reset/preview', as(admin, body));
  assert.equal((await call('POST', '/admin/ecommerce/data-reset/execute', as(admin, body))).status, 400);
  await must('POST', '/admin/ecommerce/data-reset/execute', as(admin, { ...body, confirmationPhrase: 'RESET HOPKID DATA', backupVerified: true, backupReference: 'test' }));
  assert.ok((await must('GET', '/admin/ecommerce/data-reset/history', admin)).data.length >= 1);
});
