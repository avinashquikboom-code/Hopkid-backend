/** A return at the till gives back the money that was paid for it, once. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip, startApi } = require('./support/api');

const stamp = Date.now().toString(36).toUpperCase();
let api;
let crm;
let sale;
const post = (path, body) => api.must('POST', `/crm${path}`, { ...crm, body });
const stockOf = async (id) => (await api.must('GET', `/crm/inventory/variants?search=${stamp}&branchId=${sale.branch.id}`, crm)).items.find((v) => v.id === id).stock_qty;

test.before(async () => {
  if (skip) return;
  api = await startApi();
  crm = { token: api.tokens.crm };
  const branch = await post('/branches', { name: `Returns ${stamp}`, type: 'Retail Store', city: 'Pune', state: 'Maharashtra' }).then((r) => r.item ?? r.branch ?? r.data);
  const { employee, item } = await post('/employees', { firstName: 'Seller', lastName: stamp, designation: 'Sales Executive', phone: `9${String(Date.now()).slice(-9)}`, branchId: branch.id });
  const made = await post('/inventory/products', { name: `Return shoe ${stamp}`, selling_price: 500, mrp: 600, tax_rate: 5 });
  const [variant] = (await api.must('GET', `/crm/inventory/products/${made.item.id}`, crm)).variants;
  const { item: supplier } = await post('/contacts/suppliers', { name: `Supplier ${stamp}`, phone: `8${String(Date.now()).slice(-9)}` });
  await post('/purchases', { supplier_id: supplier.id, branch_id: branch.id, items: [{ variant_id: variant.id, qty: 5, unit_cost: 200 }] });
  await post('/pos/sales-register/open', { branch_id: branch.id, opening_cash: 100 });
  const { invoice } = await post('/pos/checkout', { branch_id: branch.id, salesman_id: (employee ?? item).id, payment_mode: 'CASH', items: [{ variant_id: variant.id, qty: 2, unit_cost: 500, discount_percent: 10, tax_rate: 5 }] });
  sale = { branch, variant, invoice };
});
test.after(() => api?.stop());

test('a returned piece is refunded at the price that was paid', { skip }, async () => {
  assert.equal(sale.invoice.total_amount, 900);
  const { item } = await post('/pos/returns', { invoice_id: sale.invoice.id, return_reason: 'Size Issue', refund_method: 'CASH', returned_items: [{ variant_id: sale.variant.id, return_qty: 1 }] });
  assert.equal(item.eligible_refund_amount, 450);
  const { item: done } = await post(`/pos/returns/${item.id}/refund`, { refund_method: 'CASH' });
  assert.equal(done.refund_amount, 450);
  assert.equal(done.status, 'COMPLETED');
  assert.equal(await stockOf(sale.variant.id), 4);
  assert.equal((await api.call('POST', `/crm/pos/returns/${item.id}/refund`, { ...crm, body: { refund_method: 'CASH' } })).status, 409);
});

test('nobody can return more pieces than were bought', { skip }, async () => {
  const answer = await api.call('POST', '/crm/pos/returns', { ...crm, body: { invoice_id: sale.invoice.id, return_reason: 'Size Issue', returned_items: [{ variant_id: sale.variant.id, return_qty: 2 }] } });
  assert.equal(answer.status, 409);
});
