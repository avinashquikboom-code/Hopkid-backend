/**
 * First-run accounts. Both functions do nothing as soon as one user exists, so a
 * password changed in the app stays changed and a deploy never overwrites anyone.
 */
const bcrypt = require('bcryptjs');

const MIN_PASSWORD_LENGTH = 8;

/**
 * The account from the environment, or null with a warning when it can't be used. A wrong
 * value must not stop a deploy: the account is created by the next run after it is corrected.
 */
function readCredentials(prefix, panel, log) {
  const email = String(process.env[`${prefix}_EMAIL`] || '').trim().toLowerCase();
  const password = String(process.env[`${prefix}_PASSWORD`] || '');
  if (!email || !password) {
    log(`WARNING no ${panel} users yet; set ${prefix}_EMAIL and ${prefix}_PASSWORD to create the first Super Admin`);
    return null;
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    log(`WARNING no ${panel} Super Admin was created: ${prefix}_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
    return null;
  }
  return { email, password };
}

async function inTransaction(client, label, work) {
  await client.query('BEGIN');
  try {
    await work();
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw new Error(`${label}: ${err.code || ''} ${err.message}`.replace(/\s+/g, ' '));
  }
}

async function bootstrapCrmAdmin(client, log) {
  const { rows } = await client.query('SELECT count(*)::int AS n FROM public."CrmUser"');
  if (rows[0].n > 0) return;

  const credentials = readCredentials('CRM_ADMIN', 'CRM', log);
  if (!credentials) return;
  const passwordHash = await bcrypt.hash(credentials.password, 10);

  await inTransaction(client, 'crm admin bootstrap', async () => {
    // "Super Admin" is the role name the CRM checks to bypass per-permission rules.
    await client.query(
      `INSERT INTO public."CrmRole" (name, permissions, "updatedAt") VALUES ('Super Admin', '{}'::jsonb, now())
       ON CONFLICT (name) DO NOTHING`
    );
    const role = await client.query(`SELECT id FROM public."CrmRole" WHERE name = 'Super Admin'`);

    let branch = await client.query(
      `SELECT id FROM public."CrmBranch" WHERE active = 1 ORDER BY is_default DESC, id ASC LIMIT 1`
    );
    if (!branch.rows.length) {
      branch = await client.query(
        `INSERT INTO public."CrmBranch" (code, name, type, is_default, active, "updatedAt")
         VALUES ('HK-MUM-01', 'Hopkid Flagship - Bandra', 'Retail Store', 1, 1, now())
         RETURNING id`
      );
    }

    await client.query(
      `INSERT INTO public."CrmUser" (username, name, email, "passwordHash", "roleId", "branchId", "warehouseAccess", active, "updatedAt")
       VALUES ($1, 'CRM Admin', $1, $2, $3, $4, '[1]'::jsonb, 1, now())`,
      [credentials.email, passwordHash, role.rows[0].id, branch.rows[0].id]
    );
  });
  log('crm: created the first Super Admin');
}

async function bootstrapEcommerceAdmin(client, log) {
  const { rows } = await client.query('SELECT count(*)::int AS n FROM public."User"');
  if (rows[0].n > 0) return;

  const credentials = readCredentials('ECOM_ADMIN', 'ecommerce admin', log);
  if (!credentials) return;
  const passwordHash = await bcrypt.hash(credentials.password, 10);

  await inTransaction(client, 'ecommerce admin bootstrap', async () => {
    await client.query(
      `INSERT INTO public."User" (email, "passwordHash", "fullName", "isActive", "roleId")
       SELECT $1, $2, 'Store Admin', true, id FROM public."Role" WHERE code = 'SUPER_ADMIN'`,
      [credentials.email, passwordHash]
    );
  });
  log('main: created the first ecommerce Super Admin');
}

module.exports = { bootstrapCrmAdmin, bootstrapEcommerceAdmin };
