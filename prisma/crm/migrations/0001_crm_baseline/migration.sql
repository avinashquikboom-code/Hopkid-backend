-- Baseline: the CRM schema as it existed when migrations were introduced.
-- Databases that already have these tables record it as applied without running it.

CREATE TABLE public."CrmAuditLog" (
    id integer NOT NULL,
    "actorId" integer,
    "actorName" text,
    action text NOT NULL,
    module text NOT NULL,
    "entityType" text,
    "entityId" text,
    description text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "branchId" integer,
    "ipAddress" text,
    "newValues" jsonb,
    "oldValues" jsonb,
    "requestId" text,
    status text DEFAULT 'SUCCESS'::text NOT NULL,
    "userAgent" text
);

CREATE SEQUENCE public."CrmAuditLog_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmAuditLog_id_seq" OWNED BY public."CrmAuditLog".id;

CREATE TABLE public."CrmBarcodeScan" (
    id integer NOT NULL,
    barcode text NOT NULL,
    variant_id integer,
    product_id integer,
    product_name text,
    matched boolean DEFAULT true NOT NULL,
    scanned_by text,
    device_type text DEFAULT 'MOBILE'::text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmBarcodeScan_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmBarcodeScan_id_seq" OWNED BY public."CrmBarcodeScan".id;

CREATE TABLE public."CrmBranch" (
    id integer NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    type text DEFAULT 'Retail Store'::text NOT NULL,
    phone text,
    email text,
    address text,
    city text,
    state text,
    gstin text,
    is_default integer DEFAULT 0 NOT NULL,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmBranch_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmBranch_id_seq" OWNED BY public."CrmBranch".id;

CREATE TABLE public."CrmCashControlLog" (
    id integer NOT NULL,
    register_id integer NOT NULL,
    type text NOT NULL,
    amount double precision NOT NULL,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmCashControlLog_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmCashControlLog_id_seq" OWNED BY public."CrmCashControlLog".id;

CREATE TABLE public."CrmCustomer" (
    id integer NOT NULL,
    name text NOT NULL,
    mobile text NOT NULL,
    email text,
    city text,
    membership_tier text DEFAULT 'Silver'::text NOT NULL,
    loyalty_points integer DEFAULT 0 NOT NULL,
    credit_balance double precision DEFAULT 0 NOT NULL,
    due_payment double precision DEFAULT 0 NOT NULL,
    total_purchase double precision DEFAULT 0 NOT NULL,
    last_visited text,
    last_bill_no text,
    last_bill_amount double precision DEFAULT 0 NOT NULL,
    most_purchased_item text,
    preferred_payment_mode text,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmCustomer_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmCustomer_id_seq" OWNED BY public."CrmCustomer".id;

CREATE TABLE public."CrmEmployee" (
    id integer NOT NULL,
    "employeeCode" text NOT NULL,
    "firstName" text NOT NULL,
    "lastName" text DEFAULT ''::text NOT NULL,
    designation text DEFAULT 'Sales Executive'::text NOT NULL,
    "mobileNumber" text,
    email text,
    department text,
    "branchId" integer,
    "joiningDate" date,
    "commissionPercentage" double precision DEFAULT 0 NOT NULL,
    salary double precision DEFAULT 0 NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    source text DEFAULT 'HOPKID_CRM'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmEmployee_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmEmployee_id_seq" OWNED BY public."CrmEmployee".id;

CREATE TABLE public."CrmExpense" (
    id integer NOT NULL,
    expense_no text NOT NULL,
    expense_type text NOT NULL,
    amount double precision DEFAULT 0 NOT NULL,
    expense_date text NOT NULL,
    payment_mode text DEFAULT 'CASH'::text NOT NULL,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmExpense_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmExpense_id_seq" OWNED BY public."CrmExpense".id;

CREATE TABLE public."CrmInvoice" (
    id integer NOT NULL,
    invoice_no text NOT NULL,
    invoice_date text NOT NULL,
    customer_id integer,
    customer_name text DEFAULT 'Walk-in Customer'::text NOT NULL,
    salesman_name text,
    branch_name text DEFAULT 'Hopkid Flagship - Bandra'::text,
    payment_mode text DEFAULT 'CASH'::text NOT NULL,
    total_amount double precision DEFAULT 0 NOT NULL,
    paid_amount double precision DEFAULT 0 NOT NULL,
    due_amount double precision DEFAULT 0 NOT NULL,
    payment_status text DEFAULT 'PAID'::text NOT NULL,
    status text DEFAULT 'COMPLETED'::text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    salesman_code text,
    salesman_id integer,
    customer_mobile text,
    branch_id integer,
    created_by_id integer,
    created_by_name text,
    ref_no text,
    notes text,
    adjustments jsonb DEFAULT '{}'::jsonb,
    cancel_reason text,
    cancelled_by text,
    cancelled_at timestamp(3) without time zone
);

CREATE SEQUENCE public."CrmInvoice_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmInvoice_id_seq" OWNED BY public."CrmInvoice".id;

CREATE TABLE public."CrmMasterRecord" (
    id integer NOT NULL,
    collection text NOT NULL,
    code text,
    name text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmMasterRecord_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmMasterRecord_id_seq" OWNED BY public."CrmMasterRecord".id;

CREATE TABLE public."CrmNotification" (
    id integer NOT NULL,
    "userId" integer,
    title text NOT NULL,
    message text NOT NULL,
    type text DEFAULT 'INFO'::text NOT NULL,
    is_read integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmNotification_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmNotification_id_seq" OWNED BY public."CrmNotification".id;

CREATE TABLE public."CrmPayment" (
    id integer NOT NULL,
    payment_no text NOT NULL,
    party_type text DEFAULT 'CUSTOMER'::text NOT NULL,
    party_name text NOT NULL,
    payment_mode text DEFAULT 'UPI'::text NOT NULL,
    amount double precision DEFAULT 0 NOT NULL,
    payment_date text NOT NULL,
    reference_no text,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmPayment_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmPayment_id_seq" OWNED BY public."CrmPayment".id;

CREATE TABLE public."CrmPosRegister" (
    id integer NOT NULL,
    register_name text NOT NULL,
    branch_name text NOT NULL,
    opened_by text,
    opening_cash double precision DEFAULT 0 NOT NULL,
    expected_cash double precision DEFAULT 0 NOT NULL,
    status text DEFAULT 'OPEN'::text NOT NULL,
    opened_at timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmPosRegister_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmPosRegister_id_seq" OWNED BY public."CrmPosRegister".id;

CREATE TABLE public."CrmProduct" (
    id integer NOT NULL,
    name text NOT NULL,
    sku text NOT NULL,
    barcode text,
    brand_id integer,
    brand_name text,
    category_id integer,
    category_name text,
    mrp double precision DEFAULT 0 NOT NULL,
    purchase_price double precision DEFAULT 0 NOT NULL,
    selling_price double precision DEFAULT 0 NOT NULL,
    commission_percent double precision DEFAULT 0 NOT NULL,
    total_stock integer DEFAULT 0 NOT NULL,
    variant_count integer DEFAULT 0 NOT NULL,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmProduct_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmProduct_id_seq" OWNED BY public."CrmProduct".id;

CREATE TABLE public."CrmPurchase" (
    id integer NOT NULL,
    bill_no text NOT NULL,
    purchase_date text NOT NULL,
    supplier_id integer,
    supplier_name text NOT NULL,
    total_amount double precision DEFAULT 0 NOT NULL,
    paid_amount double precision DEFAULT 0 NOT NULL,
    due_amount double precision DEFAULT 0 NOT NULL,
    payment_status text DEFAULT 'PAID'::text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmPurchase_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmPurchase_id_seq" OWNED BY public."CrmPurchase".id;

CREATE TABLE public."CrmRole" (
    id integer NOT NULL,
    name text NOT NULL,
    permissions jsonb DEFAULT '{}'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmRole_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmRole_id_seq" OWNED BY public."CrmRole".id;

CREATE TABLE public."CrmSession" (
    id text NOT NULL,
    "userId" integer NOT NULL,
    "refreshTokenHash" text NOT NULL,
    "deviceName" text,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "revokedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "ipAddress" text,
    "lastActivityAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "userAgent" text
);

CREATE TABLE public."CrmSetting" (
    key text NOT NULL,
    value jsonb DEFAULT '{}'::jsonb NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."CrmStockMovement" (
    id integer NOT NULL,
    variant_id integer,
    item_code text,
    product_name text,
    branch_name text,
    type text NOT NULL,
    qty_change integer NOT NULL,
    reference text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmStockMovement_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmStockMovement_id_seq" OWNED BY public."CrmStockMovement".id;

CREATE TABLE public."CrmStockRequest" (
    id integer NOT NULL,
    request_no text NOT NULL,
    branch_name text NOT NULL,
    requested_by text,
    requested_qty integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmStockRequest_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmStockRequest_id_seq" OWNED BY public."CrmStockRequest".id;

CREATE TABLE public."CrmStockTransfer" (
    id integer NOT NULL,
    transfer_no text NOT NULL,
    from_branch_name text NOT NULL,
    to_branch_name text NOT NULL,
    transfer_date text NOT NULL,
    total_qty integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'COMPLETED'::text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmStockTransfer_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmStockTransfer_id_seq" OWNED BY public."CrmStockTransfer".id;

CREATE TABLE public."CrmSupplier" (
    id integer NOT NULL,
    name text NOT NULL,
    company_name text,
    phone text NOT NULL,
    email text,
    gstin text,
    city text,
    payable_balance double precision DEFAULT 0 NOT NULL,
    total_purchased double precision DEFAULT 0 NOT NULL,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmSupplier_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmSupplier_id_seq" OWNED BY public."CrmSupplier".id;

CREATE TABLE public."CrmUser" (
    id integer NOT NULL,
    username text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    "passwordHash" text NOT NULL,
    "roleId" integer NOT NULL,
    "branchId" integer,
    "warehouseAccess" jsonb DEFAULT '[1]'::jsonb NOT NULL,
    active integer DEFAULT 1 NOT NULL,
    "lastLoginAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmUser_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmUser_id_seq" OWNED BY public."CrmUser".id;

CREATE TABLE public."CrmVariant" (
    id integer NOT NULL,
    product_id integer NOT NULL,
    product_name text NOT NULL,
    item_code text NOT NULL,
    barcode text NOT NULL,
    color_name text,
    size_name text,
    branch_name text DEFAULT 'Hopkid Flagship - Bandra'::text,
    mrp double precision DEFAULT 0 NOT NULL,
    purchase_price double precision DEFAULT 0 NOT NULL,
    selling_price double precision DEFAULT 0 NOT NULL,
    stock_qty integer DEFAULT 0 NOT NULL,
    tax_rate double precision DEFAULT 5 NOT NULL,
    commission_percent double precision DEFAULT 0 NOT NULL,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE SEQUENCE public."CrmVariant_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmVariant_id_seq" OWNED BY public."CrmVariant".id;

CREATE TABLE public."CrmVoucher" (
    id integer NOT NULL,
    code text NOT NULL,
    style_name text,
    initial_value double precision DEFAULT 0 NOT NULL,
    balance_value double precision DEFAULT 0 NOT NULL,
    expiry_date text,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmVoucher_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmVoucher_id_seq" OWNED BY public."CrmVoucher".id;

CREATE TABLE public."CrmWebhook" (
    id integer NOT NULL,
    name text NOT NULL,
    event_type text NOT NULL,
    url text NOT NULL,
    secret text,
    active integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."CrmWebhookLog" (
    id integer NOT NULL,
    webhook_name text NOT NULL,
    event_type text NOT NULL,
    response_status integer DEFAULT 200 NOT NULL,
    duration_ms integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'SUCCESS'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE SEQUENCE public."CrmWebhookLog_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmWebhookLog_id_seq" OWNED BY public."CrmWebhookLog".id;

CREATE SEQUENCE public."CrmWebhook_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public."CrmWebhook_id_seq" OWNED BY public."CrmWebhook".id;

CREATE SEQUENCE public.crm_numeric_employee_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER TABLE ONLY public."CrmAuditLog" ALTER COLUMN id SET DEFAULT nextval('public."CrmAuditLog_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmBarcodeScan" ALTER COLUMN id SET DEFAULT nextval('public."CrmBarcodeScan_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmBranch" ALTER COLUMN id SET DEFAULT nextval('public."CrmBranch_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmCashControlLog" ALTER COLUMN id SET DEFAULT nextval('public."CrmCashControlLog_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmCustomer" ALTER COLUMN id SET DEFAULT nextval('public."CrmCustomer_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmEmployee" ALTER COLUMN id SET DEFAULT nextval('public."CrmEmployee_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmExpense" ALTER COLUMN id SET DEFAULT nextval('public."CrmExpense_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmInvoice" ALTER COLUMN id SET DEFAULT nextval('public."CrmInvoice_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmMasterRecord" ALTER COLUMN id SET DEFAULT nextval('public."CrmMasterRecord_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmNotification" ALTER COLUMN id SET DEFAULT nextval('public."CrmNotification_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmPayment" ALTER COLUMN id SET DEFAULT nextval('public."CrmPayment_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmPosRegister" ALTER COLUMN id SET DEFAULT nextval('public."CrmPosRegister_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmProduct" ALTER COLUMN id SET DEFAULT nextval('public."CrmProduct_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmPurchase" ALTER COLUMN id SET DEFAULT nextval('public."CrmPurchase_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmRole" ALTER COLUMN id SET DEFAULT nextval('public."CrmRole_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmStockMovement" ALTER COLUMN id SET DEFAULT nextval('public."CrmStockMovement_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmStockRequest" ALTER COLUMN id SET DEFAULT nextval('public."CrmStockRequest_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmStockTransfer" ALTER COLUMN id SET DEFAULT nextval('public."CrmStockTransfer_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmSupplier" ALTER COLUMN id SET DEFAULT nextval('public."CrmSupplier_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmUser" ALTER COLUMN id SET DEFAULT nextval('public."CrmUser_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmVariant" ALTER COLUMN id SET DEFAULT nextval('public."CrmVariant_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmVoucher" ALTER COLUMN id SET DEFAULT nextval('public."CrmVoucher_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmWebhook" ALTER COLUMN id SET DEFAULT nextval('public."CrmWebhook_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmWebhookLog" ALTER COLUMN id SET DEFAULT nextval('public."CrmWebhookLog_id_seq"'::regclass);

ALTER TABLE ONLY public."CrmAuditLog"
    ADD CONSTRAINT "CrmAuditLog_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmBarcodeScan"
    ADD CONSTRAINT "CrmBarcodeScan_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmBranch"
    ADD CONSTRAINT "CrmBranch_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmCashControlLog"
    ADD CONSTRAINT "CrmCashControlLog_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmCustomer"
    ADD CONSTRAINT "CrmCustomer_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmEmployee"
    ADD CONSTRAINT "CrmEmployee_employeeCode_key" UNIQUE ("employeeCode");

ALTER TABLE ONLY public."CrmEmployee"
    ADD CONSTRAINT "CrmEmployee_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmExpense"
    ADD CONSTRAINT "CrmExpense_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmInvoice"
    ADD CONSTRAINT "CrmInvoice_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmMasterRecord"
    ADD CONSTRAINT "CrmMasterRecord_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmNotification"
    ADD CONSTRAINT "CrmNotification_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmPayment"
    ADD CONSTRAINT "CrmPayment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmPosRegister"
    ADD CONSTRAINT "CrmPosRegister_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmProduct"
    ADD CONSTRAINT "CrmProduct_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmPurchase"
    ADD CONSTRAINT "CrmPurchase_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmRole"
    ADD CONSTRAINT "CrmRole_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmSession"
    ADD CONSTRAINT "CrmSession_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmSetting"
    ADD CONSTRAINT "CrmSetting_pkey" PRIMARY KEY (key);

ALTER TABLE ONLY public."CrmStockMovement"
    ADD CONSTRAINT "CrmStockMovement_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmStockRequest"
    ADD CONSTRAINT "CrmStockRequest_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmStockTransfer"
    ADD CONSTRAINT "CrmStockTransfer_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmSupplier"
    ADD CONSTRAINT "CrmSupplier_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmUser"
    ADD CONSTRAINT "CrmUser_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmVariant"
    ADD CONSTRAINT "CrmVariant_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmVoucher"
    ADD CONSTRAINT "CrmVoucher_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmWebhookLog"
    ADD CONSTRAINT "CrmWebhookLog_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CrmWebhook"
    ADD CONSTRAINT "CrmWebhook_pkey" PRIMARY KEY (id);

CREATE INDEX "CrmAuditLog_action_createdAt_idx" ON public."CrmAuditLog" USING btree (action, "createdAt");

CREATE INDEX "CrmAuditLog_actorId_createdAt_idx" ON public."CrmAuditLog" USING btree ("actorId", "createdAt");

CREATE INDEX "CrmAuditLog_branchId_createdAt_idx" ON public."CrmAuditLog" USING btree ("branchId", "createdAt");

CREATE INDEX "CrmAuditLog_module_createdAt_idx" ON public."CrmAuditLog" USING btree (module, "createdAt");

CREATE INDEX "CrmAuditLog_status_createdAt_idx" ON public."CrmAuditLog" USING btree (status, "createdAt");

CREATE INDEX "CrmBarcodeScan_barcode_createdAt_idx" ON public."CrmBarcodeScan" USING btree (barcode, "createdAt");

CREATE UNIQUE INDEX "CrmBranch_code_key" ON public."CrmBranch" USING btree (code);

CREATE UNIQUE INDEX "CrmCustomer_mobile_key" ON public."CrmCustomer" USING btree (mobile);

CREATE UNIQUE INDEX "CrmExpense_expense_no_key" ON public."CrmExpense" USING btree (expense_no);

CREATE UNIQUE INDEX "CrmInvoice_invoice_no_key" ON public."CrmInvoice" USING btree (invoice_no);

CREATE INDEX "CrmMasterRecord_collection_active_idx" ON public."CrmMasterRecord" USING btree (collection, active);

CREATE UNIQUE INDEX "CrmPayment_payment_no_key" ON public."CrmPayment" USING btree (payment_no);

CREATE UNIQUE INDEX "CrmProduct_barcode_key" ON public."CrmProduct" USING btree (barcode);

CREATE UNIQUE INDEX "CrmProduct_sku_key" ON public."CrmProduct" USING btree (sku);

CREATE UNIQUE INDEX "CrmPurchase_bill_no_key" ON public."CrmPurchase" USING btree (bill_no);

CREATE UNIQUE INDEX "CrmRole_name_key" ON public."CrmRole" USING btree (name);

CREATE UNIQUE INDEX "CrmSession_refreshTokenHash_key" ON public."CrmSession" USING btree ("refreshTokenHash");

CREATE INDEX "CrmSession_userId_idx" ON public."CrmSession" USING btree ("userId");

CREATE UNIQUE INDEX "CrmStockRequest_request_no_key" ON public."CrmStockRequest" USING btree (request_no);

CREATE UNIQUE INDEX "CrmStockTransfer_transfer_no_key" ON public."CrmStockTransfer" USING btree (transfer_no);

CREATE UNIQUE INDEX "CrmSupplier_phone_key" ON public."CrmSupplier" USING btree (phone);

CREATE UNIQUE INDEX "CrmUser_email_key" ON public."CrmUser" USING btree (email);

CREATE UNIQUE INDEX "CrmUser_username_key" ON public."CrmUser" USING btree (username);

CREATE INDEX "CrmVariant_barcode_idx" ON public."CrmVariant" USING btree (barcode);

CREATE UNIQUE INDEX "CrmVariant_barcode_key" ON public."CrmVariant" USING btree (barcode);

CREATE UNIQUE INDEX "CrmVariant_item_code_key" ON public."CrmVariant" USING btree (item_code);

CREATE INDEX "CrmVariant_product_id_idx" ON public."CrmVariant" USING btree (product_id);

CREATE UNIQUE INDEX "CrmVoucher_code_key" ON public."CrmVoucher" USING btree (code);

CREATE INDEX idx_crm_employee_branch ON public."CrmEmployee" USING btree ("branchId");

CREATE INDEX idx_crm_employee_source_status ON public."CrmEmployee" USING btree (source, status);

CREATE INDEX idx_crm_invoice_branch ON public."CrmInvoice" USING btree (branch_name);

CREATE INDEX idx_crm_invoice_created_by ON public."CrmInvoice" USING btree (created_by_id);

CREATE INDEX idx_crm_invoice_date ON public."CrmInvoice" USING btree (invoice_date DESC);

CREATE INDEX idx_crm_invoice_payment_mode ON public."CrmInvoice" USING btree (payment_mode);

CREATE INDEX idx_crm_invoice_status ON public."CrmInvoice" USING btree (status);

ALTER TABLE ONLY public."CrmEmployee"
    ADD CONSTRAINT "CrmEmployee_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public."CrmBranch"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."CrmNotification"
    ADD CONSTRAINT "CrmNotification_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."CrmUser"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."CrmSession"
    ADD CONSTRAINT "CrmSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."CrmUser"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."CrmUser"
    ADD CONSTRAINT "CrmUser_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public."CrmBranch"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."CrmUser"
    ADD CONSTRAINT "CrmUser_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES public."CrmRole"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."CrmVariant"
    ADD CONSTRAINT "CrmVariant_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public."CrmProduct"(id) ON UPDATE CASCADE ON DELETE CASCADE;
