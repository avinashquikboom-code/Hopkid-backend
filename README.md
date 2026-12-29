# HopKid backend

The API behind the HopKid online store, the ecommerce admin, the CRM and the till. Node 22, Express, PostgreSQL and Prisma.

## Start it on your machine

You need Node 22 or later and PostgreSQL with two empty databases.

```bash
createdb hopkid_db && createdb hopkid_crm
cp .env.example .env      # set both database URLs and the four *_ADMIN_* values
npm install
npm run setup             # generates the Prisma clients, creates the tables and the first admins
npm run seed:dev          # optional sample products, stock, a coupon and a customer
npm run dev               # http://localhost:5005/api/v1/health
```

| Script | What it does |
|---|---|
| `npm run dev`, `npm start` | Start the API, with or without reloading |
| `npm run prisma:generate` | Generate both Prisma clients into `generated/`. Run it after pulling or after changing a schema |
| `npm run migrate`, `npm run migrate:status` | Apply or list pending migrations |
| `npm run seed:dev` | Sample data. Works only on a database on your machine that has no products |
| `npm test` | Tests. Those that need a database run only when `TEST_DATABASE_URL` and `TEST_CRM_DATABASE_URL` name two test databases |

## Databases

- `DATABASE_URL` (`prisma/main`): ecommerce admin users, roles, store settings, banners, campaigns, integrations.
- `CRM_DATABASE_URL` (`prisma/crm`): products, stock, customers, orders, bills, purchases, CRM users. The online store and the CRM share these.

To change the schema, edit `schema.prisma` and create the next numbered migration:

```bash
npx prisma migrate dev --config prisma/crm/prisma.config.ts --create-only --name what_changes
```

Rename the new folder to the next number (`0004_what_changes`), then run `npm run migrate`. Never edit a migration that has shipped. Deploys apply migrations with `db/migrate.js`, which needs only `pg`.

## Where things are

See [docs/BACKEND_MODULE_ARCHITECTURE.md](docs/BACKEND_MODULE_ARCHITECTURE.md). How fast it is and how to measure that: [docs/PERFORMANCE.md](docs/PERFORMANCE.md). Deploys are described in [deploy/aws/README.md](deploy/aws/README.md): only the `production` branch deploys.
