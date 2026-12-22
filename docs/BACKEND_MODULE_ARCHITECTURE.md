# How the backend is organised

One Express app, split by business area. Routes read the request and choose the answer; services hold the rules and talk to the database through Prisma.

```text
prisma/{main,crm}/    schema.prisma, migrations and Prisma config of each database
db/                   migrate.js (deploy runner), bootstrap.js (first admins), seed.dev.js
src/
  app.js, server.js   the Express app, and starting and stopping it
  routes/index.js     every address under /api/v1 in one place
  config/env.js       all environment variables
  database/           the two Prisma clients, their pools and transactions
  common/             errors, answers, pagination, field checks, tokens, logging, middleware
  modules/
    auth/             sign-in of customers and of ecommerce admins
    catalog/          products, categories and brands
    inventory/        stock.service.js, the only code that changes stock
    cart/ orders/ coupons/ loyalty/ customers/ reviews/ marketing/ settings/ files/ reports/
                      rules shared by the store, the admin and the till
    storefront/       what the website reads
    ecommerce/        coupons, banners and staff orders under /ecommerce
    ecommerce-admin/  what the ecommerce admin calls
    crm/              what the CRM panel calls, till included
    pos/ delivery-agent/   addresses for the till and delivery apps
tests/                rules, routes and whole flows; support/routes.txt lists every route the front ends call
```

## Rules to keep

- **Stock** changes only through `inventory/stock.service.js`, in a transaction. `CrmVariant.stock_qty` is the free stock of all branches; `CrmInventoryLevel` has it per branch. An online order holds its goods from the moment it is placed until it is dispatched or cancelled.
- **Errors**: throw one from `common/http/errors.js`. The error handler writes the answer. `message` is read by the store and the ecommerce admin, `error` by the CRM. Unexpected errors are logged and answered with a general message.
- **Answers**: the store and the ecommerce admin get `{ success, data, meta }`, the CRM gets `{ items }` or `{ item }`.
- **Sign-ins are separate**: customers, ecommerce admins and CRM users each have their own kind of token, and one never works for another.
- **Input** goes through `parseFields`, which converts, limits and requires fields.
- **Dates**: a business day is a day in India (`todayIso()`).
- A new route that a front end calls also goes into `tests/support/routes.txt`.
