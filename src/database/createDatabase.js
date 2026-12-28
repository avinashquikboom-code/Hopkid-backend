const { Pool, types, defaults } = require('pg');
const { PrismaPg } = require('@prisma/adapter-pg');

// Columns are "timestamp without time zone" and hold UTC. Without these settings `pg` would read
// and write them in the server's local time zone while Prisma uses UTC, and the two would disagree.
const TIMESTAMP_WITHOUT_TZ = 1114;
types.setTypeParser(TIMESTAMP_WITHOUT_TZ, (value) => new Date(`${value.replace(' ', 'T')}Z`));
defaults.parseInputDatesAsUTC = true;

/** Interactive transactions cover checkout and stock work, which touch many rows. */
const TRANSACTION_OPTIONS = { maxWait: 10000, timeout: 20000 };

/**
 * One database = one `pg` pool shared by the Prisma client and by hand-written SQL.
 * Use `prisma` by default, and `pool` for reports whose SQL Prisma can't express well.
 */
function createDatabase({ PrismaClient, connectionString }) {
  // Prisma-style "?schema=public" is not a Postgres setting; `pg` would reject or ignore it.
  const url = new URL(connectionString);
  url.searchParams.delete('schema');

  const pool = new Pool({
    connectionString: url.toString(),
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    // Compiling a report query takes longer than running it at our size, so jit is off.
    options: '-c timezone=UTC -c jit=off',
  });
  // An idle connection dropped by the server emits here; without a listener Node would exit.
  pool.on('error', (err) => console.error(`[database] idle connection error: ${err.message}`));

  const prisma = new PrismaClient({ adapter: new PrismaPg(pool), transactionOptions: TRANSACTION_OPTIONS });

  return {
    pool,
    prisma,
    transaction: (work) => prisma.$transaction(work),
    close: async () => {
      await prisma.$disconnect();
      if (!pool.ended) await pool.end();
    },
  };
}

module.exports = { createDatabase };
