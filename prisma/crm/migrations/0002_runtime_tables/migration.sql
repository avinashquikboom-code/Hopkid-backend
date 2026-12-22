-- Tables and columns the API used to create on first request ("ensure...Schema" helpers).
-- Existing databases may already have some of them, so every statement is idempotent.

ALTER TABLE "CrmCustomer"
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_login_at timestamp(3) without time zone;
CREATE INDEX IF NOT EXISTS idx_customer_email_lower ON "CrmCustomer"(LOWER(email));

CREATE TABLE IF NOT EXISTS "CustomerSession" (
  id text PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES "CrmCustomer"(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL,
  device_name text,
  revoked_at timestamp(3) without time zone,
  expires_at timestamp(3) without time zone NOT NULL,
  created_at timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_session_hash ON "CustomerSession"(refresh_token_hash);

CREATE TABLE IF NOT EXISTS "CustomerPasswordReset" (
  id SERIAL PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES "CrmCustomer"(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  expires_at timestamp(3) without time zone NOT NULL,
  used_at timestamp(3) without time zone,
  created_at timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
);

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

CREATE TABLE IF NOT EXISTS "OnlineOrder" (
  id SERIAL PRIMARY KEY,
  order_no text UNIQUE NOT NULL,
  idempotency_key text UNIQUE,
  source_channel text NOT NULL DEFAULT 'WEBSITE',
  customer_id integer,
  customer_name text NOT NULL DEFAULT 'Walk-in Customer',
  customer_mobile text,
  customer_email text,
  delivery_address jsonb NOT NULL DEFAULT '{}'::jsonb,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal double precision NOT NULL DEFAULT 0,
  discount_amount double precision NOT NULL DEFAULT 0,
  shipping_charges double precision NOT NULL DEFAULT 0,
  tax_amount double precision NOT NULL DEFAULT 0,
  grand_total double precision NOT NULL DEFAULT 0,
  payment_mode text NOT NULL DEFAULT 'COD',
  payment_status text NOT NULL DEFAULT 'COD_PENDING',
  payment_txn_id text,
  paid_amount double precision NOT NULL DEFAULT 0,
  assigned_branch_id integer REFERENCES "CrmBranch"(id) ON UPDATE CASCADE ON DELETE SET NULL,
  assigned_branch_name text,
  assigned_at timestamp(3) without time zone,
  assigned_by text,
  delivery_agent_id integer,
  delivery_agent_name text,
  delivery_status text,
  dispatched_at timestamp(3) without time zone,
  delivered_at timestamp(3) without time zone,
  order_status text NOT NULL DEFAULT 'PENDING_STORE_ASSIGNMENT',
  rejection_reason text,
  cancel_reason text,
  special_instructions text,
  stock_reserved boolean NOT NULL DEFAULT false,
  stock_deducted boolean NOT NULL DEFAULT false,
  "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "OnlineOrderAssignmentHistory" (
  id SERIAL PRIMARY KEY,
  order_id integer NOT NULL REFERENCES "OnlineOrder"(id) ON DELETE CASCADE,
  from_branch_id integer,
  from_branch_name text,
  to_branch_id integer,
  to_branch_name text,
  action text NOT NULL,
  previous_status text,
  new_status text,
  reason text,
  actor_id integer,
  actor_name text,
  request_id text,
  "createdAt" timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_online_order_status ON "OnlineOrder"(order_status);
CREATE INDEX IF NOT EXISTS idx_online_order_branch ON "OnlineOrder"(assigned_branch_id);
CREATE INDEX IF NOT EXISTS idx_online_order_created ON "OnlineOrder"("createdAt" DESC);
CREATE INDEX IF NOT EXISTS idx_online_order_mobile ON "OnlineOrder"(customer_mobile);
CREATE INDEX IF NOT EXISTS idx_online_order_hist_order ON "OnlineOrderAssignmentHistory"(order_id, id DESC);

-- Keep the employee code sequence ahead of codes that were typed in by hand.
SELECT setval('crm_numeric_employee_code_seq', m.max_code, true)
FROM (SELECT MAX(CAST("employeeCode" AS integer)) AS max_code FROM "CrmEmployee" WHERE "employeeCode" ~ '^[0-9]{1,9}$') m,
     crm_numeric_employee_code_seq s
WHERE m.max_code IS NOT NULL AND m.max_code >= s.last_value;
