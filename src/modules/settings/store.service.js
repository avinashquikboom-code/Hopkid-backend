/** Store-wide settings the ecommerce admin edits: the "general" and "gst" documents. */
const { main } = require('../../database');
const { f, parseFields } = require('../../common/validators/fields');
const { badRequest } = require('../../common/http/errors');

const text = (max = 300) => f.string({ max, nullable: true });
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/i;
const gstin = f.string({ nullable: true, pattern: GSTIN_RE, message: 'Please enter a valid 15-character GSTIN.' });

const FIELDS = {
  general: {
    storeName: f.string({ required: true, max: 150 }),
    legalBusinessName: text(),
    description: text(2000),
    businessEmail: f.email({ nullable: true }),
    businessPhone: text(30),
    alternatePhone: text(30),
    websiteUrl: text(500),
    addressLine1: text(),
    addressLine2: text(),
    country: text(100),
    state: text(100),
    district: text(100),
    city: text(100),
    pincode: text(10),
    gstin,
    registeredAddress: text(1000),
    currency: text(10),
    currencySymbol: text(5),
    timezone: text(60),
    dateFormat: text(30),
    timeFormat: text(30),
    defaultLanguage: text(20),
    storeStatus: text(20),
    maintenanceMode: f.bool(),
    displayContactInfo: f.bool(),
    allowCustomerRegistration: f.bool(),
    enableGuestCheckout: f.bool(),
    defaultOrderStatus: text(30),
    logoUrl: text(1000),
    faviconUrl: text(1000),
  },
  gst: {
    enableGst: f.bool(),
    gstin,
    legalName: text(),
    businessAddress: text(1000),
    stateCode: text(5),
    taxCalculationMode: text(30),
    pricingMode: f.oneOf(['TAX_INCLUSIVE', 'TAX_EXCLUSIVE']),
    invoicePrefix: f.string({ max: 12, nullable: true, pattern: /^[A-Za-z0-9/-]*$/, message: 'The invoice prefix can only have letters, numbers, / and -.' }),
    nextInvoiceNumber: f.int({ min: 1 }),
    showGstin: f.bool(),
    showHsnSac: f.bool(),
    showTaxBreakdown: f.bool(),
    invoiceFooter: text(1000),
    termsAndConditions: text(5000),
  },
};

const DEFAULTS = {
  general: {
    storeName: 'Hopkid', country: 'India', currency: 'INR', currencySymbol: '₹', timezone: 'Asia/Kolkata', dateFormat: 'DD/MM/YYYY',
    timeFormat: '12h', defaultLanguage: 'en', storeStatus: 'ACTIVE', maintenanceMode: false, displayContactInfo: true,
    allowCustomerRegistration: true, enableGuestCheckout: false, defaultOrderStatus: 'PENDING', logoUrl: null, faviconUrl: null,
  },
  gst: {
    enableGst: true, taxCalculationMode: 'DESTINATION_BASED', pricingMode: 'TAX_INCLUSIVE', invoicePrefix: 'INV', nextInvoiceNumber: 1,
    showGstin: true, showHsnSac: false, showTaxBreakdown: true,
  },
};

const blank = (key) => Object.fromEntries(Object.keys(FIELDS[key]).map((name) => [name, null]));

async function getSettings(key, tx = main) {
  const row = await tx.ecomSetting.findUnique({ where: { key } });
  return { ...blank(key), ...DEFAULTS[key], ...(row?.value || {}), updatedAt: row?.updatedAt || null };
}

const saveSettings = (key, changes) =>
  main.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO "EcomSetting" (key) VALUES (${key}) ON CONFLICT (key) DO NOTHING`;
    await tx.$queryRaw`SELECT key FROM "EcomSetting" WHERE key = ${key} FOR UPDATE`;
    const { value } = await tx.ecomSetting.findUnique({ where: { key } });
    await tx.ecomSetting.update({ where: { key }, data: { value: { ...value, ...changes } } });
    return getSettings(key, tx);
  });

async function updateSettings(key, body) {
  const input = parseFields(body, FIELDS[key], { partial: true });
  if (key === 'gst') {
    if (input.pricingMode === 'TAX_EXCLUSIVE') throw badRequest('Product prices in this store include GST, so "Tax Exclusive" cannot be used.');
    const gst = { ...(await getSettings('gst')), ...input };
    if (gst.enableGst && gst.showGstin && !gst.gstin && 'gstin' in input) throw badRequest('Add your GSTIN, or turn off showing it on invoices.');
  }
  return saveSettings(key, input);
}

/** Takes the next invoice number. Each number is given out once. */
const nextInvoiceNumber = () =>
  main.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO "EcomSetting" (key) VALUES ('gst') ON CONFLICT (key) DO NOTHING`;
    await tx.$queryRaw`SELECT key FROM "EcomSetting" WHERE key = 'gst' FOR UPDATE`;
    const gst = await getSettings('gst', tx);
    const { value } = await tx.ecomSetting.findUnique({ where: { key: 'gst' } });
    await tx.ecomSetting.update({ where: { key: 'gst' }, data: { value: { ...value, nextInvoiceNumber: gst.nextInvoiceNumber + 1 } } });
    return `${gst.invoicePrefix || 'INV'}-${String(gst.nextInvoiceNumber).padStart(5, '0')}`;
  });

module.exports = { getSettings, updateSettings, saveSettings, nextInvoiceNumber };
