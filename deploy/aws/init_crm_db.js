#!/usr/bin/env node
/**
 * One-off, idempotent CRM database initializer for production/staging PostgreSQL.
 * Applies deploy/aws/crm_schema.sql (only if "CrmUser" does not exist yet),
 * ensures the Super Admin role and default branch exist, and creates/updates
 * the CRM admin user using a bcryptjs hash (never stores plaintext).
 *
 * Usage:
 *   CRM_DATABASE_URL="postgresql://..." CRM_ADMIN_EMAIL="admin@hopkidcrm.com" CRM_ADMIN_PASSWORD="..." node deploy/aws/init_crm_db.js
 */
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const connectionString = process.env.CRM_DATABASE_URL;
const adminEmail = String(process.env.CRM_ADMIN_EMAIL || 'admin@hopkidcrm.com').trim().toLowerCase();
const adminPassword = process.env.CRM_ADMIN_PASSWORD;

if (!connectionString) {
  console.error('Error: CRM_DATABASE_URL is required.');
  process.exit(1);
}
if (!adminPassword || adminPassword.length < 6) {
  console.error('Error: CRM_ADMIN_PASSWORD (min 6 chars) is required.');
  process.exit(1);
}

(async () => {
  const pool = new Pool({ connectionString });
  try {
    const check = await pool.query(`SELECT to_regclass('public."CrmUser"') AS tbl`);
    if (!check.rows[0]?.tbl) {
      console.log('Applying deploy/aws/crm_schema.sql ...');
      const schemaSql = fs.readFileSync(path.join(__dirname, 'crm_schema.sql'), 'utf8');
      await pool.query(schemaSql);
      console.log('Schema applied successfully.');
    } else {
      console.log('Schema already present ("CrmUser" exists). Skipping DDL.');
    }

    const roleRes = await pool.query(
      `INSERT INTO "CrmRole" (name, description, permissions, "isSystem", "createdAt", "updatedAt")
       VALUES ('Super Admin', 'Full CRM & POS access', '{}'::jsonb, 1, NOW(), NOW())
       ON CONFLICT (name) DO UPDATE SET "updatedAt" = NOW()
       RETURNING id`
    );
    const roleId = roleRes.rows[0].id;

    const branchRes = await pool.query(
      `INSERT INTO "CrmBranch" (code, name, type, is_default, active, "createdAt", "updatedAt")
       VALUES ('HK-MUM-01', 'Hopkid Flagship - Bandra', 'Retail Store', 1, 1, NOW(), NOW())
       ON CONFLICT (code) DO UPDATE SET "updatedAt" = NOW()
       RETURNING id`
    );
    const branchId = branchRes.rows[0].id;

    const passwordHash = await bcrypt.hash(adminPassword, 10);
    await pool.query(
      `INSERT INTO "CrmUser" (username, name, email, "passwordHash", "roleId", "branchId", "warehouseAccess", active, "createdAt", "updatedAt")
       VALUES ($1, 'CRM Admin', $1, $2, $3, $4, '[1]'::jsonb, 1, NOW(), NOW())
       ON CONFLICT (username) DO UPDATE
       SET "passwordHash" = EXCLUDED."passwordHash",
           "roleId" = EXCLUDED."roleId",
           active = 1,
           "updatedAt" = NOW()`,
      [adminEmail, passwordHash, roleId, branchId]
    );

    console.log(`CRM admin account ready for ${adminEmail} (active=1, roleId=${roleId}, branchId=${branchId}).`);
  } finally {
    await pool.end();
  }
})().catch((err) => {
  console.error('Initialization failed:', err.code || '', err.message);
  process.exit(1);
});
