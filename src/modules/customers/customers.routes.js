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

    const fullName = req.body?.fullName !== undefined || req.body?.name !== undefined
      ? String(req.body.fullName ?? req.body.name).trim()
      : existing.name;
    const email = req.body?.email !== undefined
      ? String(req.body.email).trim().toLowerCase()
      : existing.email;
    const mobile = req.body?.phone !== undefined || req.body?.mobile !== undefined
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

module.exports = router;
