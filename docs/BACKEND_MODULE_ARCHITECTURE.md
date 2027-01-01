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
    hr/               attendance, leave, payroll, commission and more, under /crm/hr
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

## Old HRM app (`modules/old-app`)

- The phone app that HR and employees already use calls these routes under `/api` (not `/api/v1`). They are mounted after `/api/v1` in `index.js`.
- Each file is one area (account, attendance, location, leave, shifts, payroll, wallet, commission, tasks, dashboard). They only change the shape of the response and call the HR services. No rule lives here.
- The response shape is the one the app reads. Field names, the `success` flag and the paging envelope stay as they were.
- Lists page with `limit` and `offset` and filter on indexed columns. `pageOf`, `pagination` and `requestsOf` in `shared.js` do that.
- Store routes (`/mobile/store/*`) are for HR and for a store manager only, and show people and attendance, not sales.
- The list of what is served, and what was removed and why, is in `docs/migration/old-app-routes.md`.

## HR (`modules/hr`)

- `/crm/hr/me` is for employees. Every query there is bound to `req.employee`, which comes from the signed-in account. Everything else needs a right that starts with `hr_`.
- An employee signs in with a CRM account that has the role `Employee`, which has no rights. HR makes it on the employee's page. A member of HR with a branch only reaches the people of that branch (`staffWhere`).
- `attendance.calc.js` and `payroll.calc.js` hold the rules and have no database in them. The register, the calendar, the payroll and the reports all read the month from `loadMonths`, so they always agree.
- A month is 30 days of pay. A month without a payslip is worked out each time somebody looks. Approving it writes an `HrPayslip` with the whole calculation, books claims, RKD and advances, and closes the month. Until it is paid it can be opened again.
- Commission is a query over the bills, returns and exchanges (`commission.service.js`). Nothing is copied. When a bill of an approved month changes within three months, the next payslip has the difference as an adjustment.
- Requests are decided with `shared/review.js`: once, in one transaction with what follows from it, and never by the person who asked.
- Files are private (`shared/files.service.js`), and their type is read from their content.
- `jobs.js` runs inside the server: planned campaigns every minute, forgotten punches every 15 minutes, locations older than 60 days once a day.
