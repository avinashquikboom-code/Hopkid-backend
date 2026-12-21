const express = require('express');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { crmPool } = require('../crm/config/crmDatabase');

const router = express.Router();

const authenticateCustomer = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }
    const decoded = jwt.verify(header.slice(7).trim(), env.jwtSecret);
    if (decoded.domain !== 'ECOM_CUSTOMER') {
      return res.status(401).json({ success: false, message: 'Invalid customer session token.' });
    }
    req.customerId = Number(decoded.sub);
    return next();
  } catch {
    return res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
  }
};

let addressSchemaReady = false;
async function ensureAddressSchema() {
  if (addressSchemaReady) return;
  await crmPool.query(`
    CREATE TABLE IF NOT EXISTS "CrmCustomerAddress" (
      id SERIAL PRIMARY KEY,
      "customerId" integer NOT NULL REFERENCES "CrmCustomer"(id) ON DELETE CASCADE,
      "fullName" text NOT NULL,
      "mobileNumber" text NOT NULL,
      "alternateMobileNumber" text,
      pincode text NOT NULL,
      "houseNumber" text NOT NULL,
      "streetAddress" text NOT NULL DEFAULT '',
      landmark text,
      city text NOT NULL,
      state text NOT NULL,
      "addressType" text NOT NULL DEFAULT 'Home',
      "isDefault" boolean NOT NULL DEFAULT false,
      "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_crm_customer_addr_cust ON "CrmCustomerAddress"("customerId");
    CREATE INDEX IF NOT EXISTS idx_crm_customer_addr_default ON "CrmCustomerAddress"("customerId", "isDefault");
  `);
  addressSchemaReady = true;
}

const formatProfile = (c) => ({
  id: c.id,
  fullName: c.name || '',
  name: c.name || '',
  email: c.email || '',
  phone: c.mobile || '',
  mobile: c.mobile || '',
  loyaltyPoints: Number(c.loyalty_points || 0),
  membershipTier: c.membership_tier || 'Silver',
});

const formatAddress = (a) => ({
  id: String(a.id),
  customerId: a.customerId,
  fullName: a.fullName,
  recipientName: a.fullName,
  mobileNumber: a.mobileNumber,
  phone: a.mobileNumber,
  alternateMobileNumber: a.alternateMobileNumber || '',
  pincode: a.pincode,
  postalCode: a.pincode,
  houseNumber: a.houseNumber,
  line1: a.houseNumber,
  streetAddress: a.streetAddress || '',
  line2: a.streetAddress || '',
  landmark: a.landmark || '',
  city: a.city,
  state: a.state,
  addressType: a.addressType || 'Home',
  label: a.addressType || 'Home',
  isDefault: Boolean(a.isDefault),
  createdAt: a.createdAt,
  updatedAt: a.updatedAt,
});

const normalizeAddressInput = (b = {}, existing = null) => ({
  fullName: String(b.fullName ?? b.recipientName ?? b.name ?? existing?.fullName ?? '').trim(),
  mobileNumber: String(b.mobileNumber ?? b.phone ?? existing?.mobileNumber ?? '').trim(),
  alternateMobileNumber:
    b.alternateMobileNumber !== undefined || b.alternatePhone !== undefined
      ? String(b.alternateMobileNumber ?? b.alternatePhone ?? '').trim() || null
      : existing?.alternateMobileNumber ?? null,
  pincode: String(b.pincode ?? b.postalCode ?? existing?.pincode ?? '').replace(/\D/g, '').slice(0, 6),
  houseNumber: String(b.houseNumber ?? b.line1 ?? b.line ?? existing?.houseNumber ?? '').trim(),
  streetAddress: String(b.streetAddress ?? b.line2 ?? existing?.streetAddress ?? '').trim(),
  landmark:
    b.landmark !== undefined ? String(b.landmark || '').trim() || null : existing?.landmark ?? null,
  city: String(b.city ?? existing?.city ?? '').trim(),
  state: String(b.state ?? existing?.state ?? '').trim(),
  addressType: ['Home', 'Work', 'Other'].includes(b.addressType || b.label)
    ? b.addressType || b.label
    : existing?.addressType || 'Home',
  isDefault: b.isDefault !== undefined ? Boolean(b.isDefault) : Boolean(existing?.isDefault),
});

const validateAddress = (a) => {
  if (!a.fullName || a.fullName.length < 2) return 'Please enter a valid full name.';
  if (a.mobileNumber.replace(/\D/g, '').length < 10) return 'Please enter a valid 10-digit mobile number.';
  if (a.alternateMobileNumber && a.alternateMobileNumber.replace(/\D/g, '').length < 10) {
    return 'Alternate mobile number must be at least 10 digits.';
  }
  if (!/^\d{6}$/.test(a.pincode)) return 'Please enter a valid 6-digit Indian PIN code.';
  if (!a.houseNumber) return 'House / Flat / Building is required.';
  if (!a.city) return 'City is required.';
  if (!a.state) return 'State is required.';
  return null;
};

// Profile routes
router.get('/profile', authenticateCustomer, async (req, res, next) => {
  try {
    const r = await crmPool.query(`SELECT * FROM "CrmCustomer" WHERE id = $1 LIMIT 1`, [req.customerId]);
    if (r.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Customer profile not found.' });
    }
    return res.json({ success: true, data: formatProfile(r.rows[0]) });
  } catch (err) {
    return next(err);
  }
});

router.patch('/profile', authenticateCustomer, async (req, res, next) => {
  try {
    const existingRes = await crmPool.query(`SELECT * FROM "CrmCustomer" WHERE id = $1 LIMIT 1`, [req.customerId]);
    const existing = existingRes.rows[0];
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Customer profile not found.' });
    }

    const fullName =
      req.body?.fullName !== undefined || req.body?.name !== undefined
        ? String(req.body.fullName ?? req.body.name).trim()
        : existing.name;
    const email =
      req.body?.email !== undefined ? String(req.body.email).trim().toLowerCase() : existing.email;
    const mobile =
      req.body?.phone !== undefined || req.body?.mobile !== undefined
        ? String(req.body.phone ?? req.body.mobile).trim()
        : existing.mobile;

    if (!fullName || fullName.length < 2) {
      return res.status(400).json({ success: false, message: 'Please enter a valid full name.' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }

    const dup = await crmPool.query(
      `SELECT id FROM "CrmCustomer" WHERE id <> $1 AND (LOWER(COALESCE(email, '')) = $2 OR mobile = $3) LIMIT 1`,
      [req.customerId, email || '__none__', mobile || '__none__']
    );
    if (dup.rows.length > 0) {
      return res.status(409).json({ success: false, message: 'Email or mobile number is already linked to another account.' });
    }

    const upd = await crmPool.query(
      `UPDATE "CrmCustomer" SET name = $1, email = $2, mobile = $3, "updatedAt" = NOW() WHERE id = $4 RETURNING *`,
      [fullName, email, mobile, req.customerId]
    );
    return res.json({ success: true, data: formatProfile(upd.rows[0]) });
  } catch (err) {
    return next(err);
  }
});

// Address list handler
const handleListAddresses = async (req, res, next) => {
  try {
    await ensureAddressSchema();
    const r = await crmPool.query(
      `SELECT * FROM "CrmCustomerAddress" WHERE "customerId" = $1 ORDER BY "isDefault" DESC, "updatedAt" DESC, id DESC`,
      [req.customerId]
    );
    return res.json({ success: true, data: r.rows.map(formatAddress), count: r.rows.length });
  } catch (err) {
    return next(err);
  }
};

const handleCreateAddress = async (req, res, next) => {
  try {
    await ensureAddressSchema();
    const input = normalizeAddressInput(req.body);
    const valErr = validateAddress(input);
    if (valErr) return res.status(400).json({ success: false, message: valErr });

    const client = await crmPool.connect();
    try {
      await client.query('BEGIN');
      const countRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM "CrmCustomerAddress" WHERE "customerId" = $1`,
        [req.customerId]
      );
      const shouldBeDefault = input.isDefault || countRes.rows[0].cnt === 0;
      if (shouldBeDefault) {
        await client.query(`UPDATE "CrmCustomerAddress" SET "isDefault" = false WHERE "customerId" = $1`, [req.customerId]);
      }
      const ins = await client.query(
        `
          INSERT INTO "CrmCustomerAddress" (
            "customerId", "fullName", "mobileNumber", "alternateMobileNumber", pincode,
            "houseNumber", "streetAddress", landmark, city, state, "addressType", "isDefault", "createdAt", "updatedAt"
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
          RETURNING *
        `,
        [
          req.customerId,
          input.fullName,
          input.mobileNumber,
          input.alternateMobileNumber,
          input.pincode,
          input.houseNumber,
          input.streetAddress,
          input.landmark,
          input.city,
          input.state,
          input.addressType,
          shouldBeDefault,
        ]
      );
      await client.query('COMMIT');
      return res.status(201).json({ success: true, data: formatAddress(ins.rows[0]) });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
};

router.get('/addresses', authenticateCustomer, handleListAddresses);
router.get('/me/addresses', authenticateCustomer, handleListAddresses);
router.post('/addresses', authenticateCustomer, handleCreateAddress);
router.post('/me/addresses', authenticateCustomer, handleCreateAddress);

router.get('/addresses/:id', authenticateCustomer, async (req, res, next) => {
  try {
    await ensureAddressSchema();
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, message: 'Invalid address ID.' });
    const r = await crmPool.query(
      `SELECT * FROM "CrmCustomerAddress" WHERE id = $1 AND "customerId" = $2 LIMIT 1`,
      [id, req.customerId]
    );
    if (!r.rows[0]) return res.status(404).json({ success: false, message: 'Address not found.' });
    return res.json({ success: true, data: formatAddress(r.rows[0]) });
  } catch (err) {
    return next(err);
  }
});

router.patch('/addresses/:id', authenticateCustomer, async (req, res, next) => {
  try {
    await ensureAddressSchema();
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, message: 'Invalid address ID.' });

    const client = await crmPool.connect();
    try {
      await client.query('BEGIN');
      const exRes = await client.query(
        `SELECT * FROM "CrmCustomerAddress" WHERE id = $1 AND "customerId" = $2 LIMIT 1 FOR UPDATE`,
        [id, req.customerId]
      );
      const existing = exRes.rows[0];
      if (!existing) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Address not found.' });
      }
      const input = normalizeAddressInput(req.body, existing);
      const valErr = validateAddress(input);
      if (valErr) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: valErr });
      }
      if (input.isDefault) {
        await client.query(
          `UPDATE "CrmCustomerAddress" SET "isDefault" = false WHERE "customerId" = $1 AND id <> $2`,
          [req.customerId, id]
        );
      }
      const upd = await client.query(
        `
          UPDATE "CrmCustomerAddress"
          SET "fullName" = $1, "mobileNumber" = $2, "alternateMobileNumber" = $3, pincode = $4,
              "houseNumber" = $5, "streetAddress" = $6, landmark = $7, city = $8, state = $9,
              "addressType" = $10, "isDefault" = $11, "updatedAt" = NOW()
          WHERE id = $12 AND "customerId" = $13
          RETURNING *
        `,
        [
          input.fullName,
          input.mobileNumber,
          input.alternateMobileNumber,
          input.pincode,
          input.houseNumber,
          input.streetAddress,
          input.landmark,
          input.city,
          input.state,
          input.addressType,
          input.isDefault,
          id,
          req.customerId,
        ]
      );
      await client.query('COMMIT');
      return res.json({ success: true, data: formatAddress(upd.rows[0]) });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
});

router.patch('/addresses/:id/default', authenticateCustomer, async (req, res, next) => {
  try {
    await ensureAddressSchema();
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, message: 'Invalid address ID.' });

    const client = await crmPool.connect();
    try {
      await client.query('BEGIN');
      const ex = await client.query(
        `SELECT id FROM "CrmCustomerAddress" WHERE id = $1 AND "customerId" = $2 LIMIT 1`,
        [id, req.customerId]
      );
      if (!ex.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Address not found.' });
      }
      await client.query(`UPDATE "CrmCustomerAddress" SET "isDefault" = false WHERE "customerId" = $1`, [req.customerId]);
      const upd = await client.query(
        `UPDATE "CrmCustomerAddress" SET "isDefault" = true, "updatedAt" = NOW() WHERE id = $1 AND "customerId" = $2 RETURNING *`,
        [id, req.customerId]
      );
      await client.query('COMMIT');
      return res.json({ success: true, data: formatAddress(upd.rows[0]) });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
});

router.delete('/addresses/:id', authenticateCustomer, async (req, res, next) => {
  try {
    await ensureAddressSchema();
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ success: false, message: 'Invalid address ID.' });

    const client = await crmPool.connect();
    try {
      await client.query('BEGIN');
      const del = await client.query(
        `DELETE FROM "CrmCustomerAddress" WHERE id = $1 AND "customerId" = $2 RETURNING *`,
        [id, req.customerId]
      );
      if (!del.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Address not found.' });
      }
      if (del.rows[0].isDefault) {
        const nextRow = await client.query(
          `SELECT id FROM "CrmCustomerAddress" WHERE "customerId" = $1 ORDER BY "updatedAt" DESC, id DESC LIMIT 1`,
          [req.customerId]
        );
        if (nextRow.rows[0]) {
          await client.query(`UPDATE "CrmCustomerAddress" SET "isDefault" = true WHERE id = $1`, [nextRow.rows[0].id]);
        }
      }
      await client.query('COMMIT');
      return res.json({ success: true, message: 'Address deleted successfully.' });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
