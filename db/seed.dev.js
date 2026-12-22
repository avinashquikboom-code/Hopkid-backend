#!/usr/bin/env node
/**
 * Sample data for a developer machine: two branches, categories, brands, products with stock,
 * a coupon, a customer and a supplier. Goes through the API's own services, so stock and totals are right.
 *
 * Refuses to run in production, on a database that is not on this machine, or when there are products.
 * Usage:  npm run seed:dev
 */
require('dotenv').config({ quiet: true });
const env = require('../src/config/env');

const isLocal = (url) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname);
if (env.nodeEnv === 'production' || !isLocal(env.databaseUrl) || !isLocal(env.crmDatabaseUrl)) {
  console.error('[seed] Refused: sample data is only for databases on this machine.');
  process.exit(1);
}

const bcrypt = require('bcryptjs');
const { crm, closeDatabases } = require('../src/database');
const products = require('../src/modules/ecommerce-admin/catalog/products.service');
const coupons = require('../src/modules/coupons/coupon.service');

const ACTOR = { name: 'Sample data', fullName: 'Sample data' };
const CUSTOMER = { email: 'customer@hopkid.test', password: 'customer123' };
const SIZES = ['4-5Y', '6-7Y', '8-9Y'];
const CATALOGUE = {
  Clothing: ['Striped cotton T-shirt', 'Denim dungaree', 'Party frock'],
  Footwear: ['Light-up sneakers', 'School shoes'],
  Toys: ['Wooden train set', 'Building blocks'],
};
const BRANDS = ['HopKid Basics', 'Little Steps'];

const master = (collection, name) => crm.crmMasterRecord.create({ data: { collection, name, code: name.toUpperCase().replace(/\W+/g, '-'), data: {} } });

async function seed() {
  if (await crm.crmProduct.count()) return console.log('[seed] There are products already. Nothing was added.');

  await crm.crmBranch.create({ data: { code: 'HK-PUN-01', name: 'Hopkid Pune', type: 'Retail Store', city: 'Pune', state: 'Maharashtra' } });
  const brands = [];
  for (const name of BRANDS) brands.push(await master('brands', name));

  let n = 0;
  for (const [categoryName, names] of Object.entries(CATALOGUE)) {
    const category = await master('categories', categoryName);
    for (const name of names) {
      n += 1;
      const price = 299 + n * 100;
      const sizes = categoryName === 'Toys' ? [null] : SIZES;
      await products.create({
        name, categoryId: category.id, brandId: brands[n % brands.length].id, description: `${name} for everyday play.`, basePrice: price, mrp: price + 200, taxRate: 5,
        status: 'ACTIVE', websiteVisible: true, isFeatured: n % 2 === 0, isNewArrival: n % 3 === 0,
        variants: sizes.map((size, i) => ({ sku: `HK-${100 + n}-${i + 1}`, size, color: 'Blue', mrp: price + 200, sellingPrice: price, costPrice: price / 2, stock: 25 })),
      }, ACTOR);
    }
  }

  await coupons.create({ name: 'Welcome offer', code: 'WELCOME10', type: 'PERCENTAGE', discountValue: 10, status: 'ACTIVE' }, ACTOR);
  await crm.crmCustomer.create({
    data: { name: 'Sample Customer', mobile: '9876500000', email: CUSTOMER.email, password_hash: await bcrypt.hash(CUSTOMER.password, 10), loyalty_points: 200, credit_balance: 150 },
  });
  await crm.crmSupplier.create({ data: { name: 'Sample Supplier', phone: '9876500001' } });
  console.log(`[seed] Added ${n} products, 2 brands, 3 categories, coupon WELCOME10 and the customer ${CUSTOMER.email} (${CUSTOMER.password}).`);
}

seed()
  .catch((err) => {
    console.error(`[seed] ${err.stack}`);
    process.exitCode = 1;
  })
  .finally(closeDatabases);
