const env = require('../config/env');
const { createDatabase } = require('./createDatabase');
const { PrismaClient: MainClient } = require('../../generated/main');
const { PrismaClient: CrmClient } = require('../../generated/crm');

/** Ecommerce admin accounts, store settings, marketing content. */
const mainDb = createDatabase({ PrismaClient: MainClient, connectionString: env.databaseUrl });

/** Catalogue, stock, customers, orders, POS and CRM. */
const crmDb = createDatabase({ PrismaClient: CrmClient, connectionString: env.crmDatabaseUrl });

module.exports = {
  main: mainDb.prisma,
  mainPool: mainDb.pool,
  crm: crmDb.prisma,
  crmPool: crmDb.pool,
  crmTransaction: crmDb.transaction,
  mainTransaction: mainDb.transaction,
  closeDatabases: () => Promise.all([mainDb.close(), crmDb.close()]),
};
