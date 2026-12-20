# QuickBoom Backend – Modular Monolith Architecture

## Overview
`QuickBoom-HRM-Backend` is organized as a domain-based Modular Monolith with **five independent business/platform modules** and shared infrastructure, **without** a separate `src/modules/hrm/` module.

## Module Structure

```text
QuickBoom-HRM-Backend/src/
├── common/
│   ├── constants/index.js
│   ├── middleware/errorHandler.js
│   ├── services/db.service.js
│   ├── utils/response.js
│   └── validators/common.validator.js
├── modules/
│   ├── ecommerce/
│   │   ├── products/products.routes.js
│   │   ├── orders/orders.routes.js
│   │   └── index.js
│   ├── delivery-agent/
│   │   └── index.js
│   ├── pos/
│   │   └── index.js
│   ├── crm/
│   │   ├── activity-logs/
│   │   ├── auth/
│   │   ├── barcode/
│   │   ├── config/
│   │   ├── contacts/
│   │   ├── dashboard/
│   │   ├── employees/
│   │   ├── integrations/
│   │   ├── masters/
│   │   ├── middleware/
│   │   ├── operations/
│   │   ├── pos/
│   │   ├── products/
│   │   ├── users/
│   │   └── index.js
│   └── auth/
│       ├── authentication/auth.routes.js
│       ├── authorization/authorize.middleware.js
│       ├── permissions/permissions.routes.js
│       ├── roles/roles.routes.js
│       ├── sessions/sessions.routes.js
│       └── index.js
└── routes/
    └── index.js
```

## API Namespaces (`src/routes/index.js`)
- `/api/v1/ecommerce/*` – Products, categories, brands, customers, cart, wishlist, orders, payments, coupons, reviews, shipping, returns.
- `/api/v1/delivery-agent/*` – Agents, assignments, deliveries, tracking, proof-of-delivery, settlements.
- `/api/v1/pos/*` – POS billing, invoices, payments, returns, exchanges, cash management, loyalty, cashier shifts.
- `/api/v1/crm/*` – Retail dashboard, branches, canonical employees, customers, inventory, suppliers, purchases, reports, activity logs, CRM auth.
- `/api/v1/auth/*` – Central authentication, authorization middleware, sessions, roles, and permissions.

## Shared Infrastructure & Database Ownership
- `src/common/services/db.service.js` provides shared PostgreSQL `pg.Pool` access (`crmPool` for `hopkid_crm` operational tables and `hrmPool` for `quickboom_hrm` canonical `"Employee"` and `"SalaryStructure"` tables).
- `src/common/middleware/errorHandler.js`, `src/common/utils/response.js`, and `src/common/validators/common.validator.js` standardize error handling, pagination, and input validation across all domains.
