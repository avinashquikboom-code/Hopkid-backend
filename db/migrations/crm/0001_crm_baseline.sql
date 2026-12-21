--
-- PostgreSQL database dump
--

\restrict jPsLhf2OqnHCj3vrG9g0QZeK1OWKLX6huAxHThYdEWsdsTPjrbktDNn4gwLaHKv

-- Dumped from database version 18.6 (Homebrew)
-- Dumped by pg_dump version 18.6 (Homebrew)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: CrmAuditLog; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmAuditLog_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmAuditLog_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmAuditLog_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmAuditLog_id_seq" OWNED BY public."CrmAuditLog".id;


--
-- Name: CrmBarcodeScan; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmBarcodeScan_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmBarcodeScan_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmBarcodeScan_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmBarcodeScan_id_seq" OWNED BY public."CrmBarcodeScan".id;


--
-- Name: CrmBranch; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmBranch_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmBranch_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmBranch_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmBranch_id_seq" OWNED BY public."CrmBranch".id;


--
-- Name: CrmCashControlLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CrmCashControlLog" (
    id integer NOT NULL,
    register_id integer NOT NULL,
    type text NOT NULL,
    amount double precision NOT NULL,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: CrmCashControlLog_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmCashControlLog_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmCashControlLog_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmCashControlLog_id_seq" OWNED BY public."CrmCashControlLog".id;


--
-- Name: CrmCustomer; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmCustomer_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmCustomer_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmCustomer_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmCustomer_id_seq" OWNED BY public."CrmCustomer".id;


--
-- Name: CrmEmployee; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmEmployee_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmEmployee_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmEmployee_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmEmployee_id_seq" OWNED BY public."CrmEmployee".id;


--
-- Name: CrmExpense; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmExpense_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmExpense_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmExpense_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmExpense_id_seq" OWNED BY public."CrmExpense".id;


--
-- Name: CrmInvoice; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmInvoice_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmInvoice_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmInvoice_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmInvoice_id_seq" OWNED BY public."CrmInvoice".id;


--
-- Name: CrmMasterRecord; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmMasterRecord_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmMasterRecord_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmMasterRecord_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmMasterRecord_id_seq" OWNED BY public."CrmMasterRecord".id;


--
-- Name: CrmNotification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CrmNotification" (
    id integer NOT NULL,
    "userId" integer,
    title text NOT NULL,
    message text NOT NULL,
    type text DEFAULT 'INFO'::text NOT NULL,
    is_read integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: CrmNotification_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmNotification_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmNotification_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmNotification_id_seq" OWNED BY public."CrmNotification".id;


--
-- Name: CrmPayment; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmPayment_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmPayment_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmPayment_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmPayment_id_seq" OWNED BY public."CrmPayment".id;


--
-- Name: CrmPosRegister; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmPosRegister_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmPosRegister_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmPosRegister_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmPosRegister_id_seq" OWNED BY public."CrmPosRegister".id;


--
-- Name: CrmProduct; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmProduct_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmProduct_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmProduct_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmProduct_id_seq" OWNED BY public."CrmProduct".id;


--
-- Name: CrmPurchase; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmPurchase_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmPurchase_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmPurchase_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmPurchase_id_seq" OWNED BY public."CrmPurchase".id;


--
-- Name: CrmRole; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CrmRole" (
    id integer NOT NULL,
    name text NOT NULL,
    permissions jsonb DEFAULT '{}'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);


--
-- Name: CrmRole_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmRole_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmRole_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmRole_id_seq" OWNED BY public."CrmRole".id;


--
-- Name: CrmSession; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmSetting; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CrmSetting" (
    key text NOT NULL,
    value jsonb DEFAULT '{}'::jsonb NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);


--
-- Name: CrmStockMovement; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmStockMovement_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmStockMovement_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmStockMovement_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmStockMovement_id_seq" OWNED BY public."CrmStockMovement".id;


--
-- Name: CrmStockRequest; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmStockRequest_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmStockRequest_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmStockRequest_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmStockRequest_id_seq" OWNED BY public."CrmStockRequest".id;


--
-- Name: CrmStockTransfer; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmStockTransfer_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmStockTransfer_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmStockTransfer_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmStockTransfer_id_seq" OWNED BY public."CrmStockTransfer".id;


--
-- Name: CrmSupplier; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmSupplier_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmSupplier_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmSupplier_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmSupplier_id_seq" OWNED BY public."CrmSupplier".id;


--
-- Name: CrmUser; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmUser_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmUser_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmUser_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmUser_id_seq" OWNED BY public."CrmUser".id;


--
-- Name: CrmVariant; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmVariant_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmVariant_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmVariant_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmVariant_id_seq" OWNED BY public."CrmVariant".id;


--
-- Name: CrmVoucher; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmVoucher_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmVoucher_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmVoucher_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmVoucher_id_seq" OWNED BY public."CrmVoucher".id;


--
-- Name: CrmWebhook; Type: TABLE; Schema: public; Owner: -
--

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


--
-- Name: CrmWebhookLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CrmWebhookLog" (
    id integer NOT NULL,
    webhook_name text NOT NULL,
    event_type text NOT NULL,
    response_status integer DEFAULT 200 NOT NULL,
    duration_ms integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'SUCCESS'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: CrmWebhookLog_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmWebhookLog_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmWebhookLog_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmWebhookLog_id_seq" OWNED BY public."CrmWebhookLog".id;


--
-- Name: CrmWebhook_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."CrmWebhook_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmWebhook_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."CrmWebhook_id_seq" OWNED BY public."CrmWebhook".id;


--
-- Name: crm_numeric_employee_code_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.crm_numeric_employee_code_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: CrmAuditLog id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmAuditLog" ALTER COLUMN id SET DEFAULT nextval('public."CrmAuditLog_id_seq"'::regclass);


--
-- Name: CrmBarcodeScan id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmBarcodeScan" ALTER COLUMN id SET DEFAULT nextval('public."CrmBarcodeScan_id_seq"'::regclass);


--
-- Name: CrmBranch id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmBranch" ALTER COLUMN id SET DEFAULT nextval('public."CrmBranch_id_seq"'::regclass);


--
-- Name: CrmCashControlLog id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmCashControlLog" ALTER COLUMN id SET DEFAULT nextval('public."CrmCashControlLog_id_seq"'::regclass);


--
-- Name: CrmCustomer id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmCustomer" ALTER COLUMN id SET DEFAULT nextval('public."CrmCustomer_id_seq"'::regclass);


--
-- Name: CrmEmployee id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmEmployee" ALTER COLUMN id SET DEFAULT nextval('public."CrmEmployee_id_seq"'::regclass);


--
-- Name: CrmExpense id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmExpense" ALTER COLUMN id SET DEFAULT nextval('public."CrmExpense_id_seq"'::regclass);


--
-- Name: CrmInvoice id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmInvoice" ALTER COLUMN id SET DEFAULT nextval('public."CrmInvoice_id_seq"'::regclass);


--
-- Name: CrmMasterRecord id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmMasterRecord" ALTER COLUMN id SET DEFAULT nextval('public."CrmMasterRecord_id_seq"'::regclass);


--
-- Name: CrmNotification id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmNotification" ALTER COLUMN id SET DEFAULT nextval('public."CrmNotification_id_seq"'::regclass);


--
-- Name: CrmPayment id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmPayment" ALTER COLUMN id SET DEFAULT nextval('public."CrmPayment_id_seq"'::regclass);


--
-- Name: CrmPosRegister id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmPosRegister" ALTER COLUMN id SET DEFAULT nextval('public."CrmPosRegister_id_seq"'::regclass);


--
-- Name: CrmProduct id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmProduct" ALTER COLUMN id SET DEFAULT nextval('public."CrmProduct_id_seq"'::regclass);


--
-- Name: CrmPurchase id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmPurchase" ALTER COLUMN id SET DEFAULT nextval('public."CrmPurchase_id_seq"'::regclass);


--
-- Name: CrmRole id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmRole" ALTER COLUMN id SET DEFAULT nextval('public."CrmRole_id_seq"'::regclass);


--
-- Name: CrmStockMovement id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmStockMovement" ALTER COLUMN id SET DEFAULT nextval('public."CrmStockMovement_id_seq"'::regclass);


--
-- Name: CrmStockRequest id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmStockRequest" ALTER COLUMN id SET DEFAULT nextval('public."CrmStockRequest_id_seq"'::regclass);


--
-- Name: CrmStockTransfer id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmStockTransfer" ALTER COLUMN id SET DEFAULT nextval('public."CrmStockTransfer_id_seq"'::regclass);


--
-- Name: CrmSupplier id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmSupplier" ALTER COLUMN id SET DEFAULT nextval('public."CrmSupplier_id_seq"'::regclass);


--
-- Name: CrmUser id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmUser" ALTER COLUMN id SET DEFAULT nextval('public."CrmUser_id_seq"'::regclass);


--
-- Name: CrmVariant id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmVariant" ALTER COLUMN id SET DEFAULT nextval('public."CrmVariant_id_seq"'::regclass);


--
-- Name: CrmVoucher id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmVoucher" ALTER COLUMN id SET DEFAULT nextval('public."CrmVoucher_id_seq"'::regclass);


--
-- Name: CrmWebhook id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmWebhook" ALTER COLUMN id SET DEFAULT nextval('public."CrmWebhook_id_seq"'::regclass);


--
-- Name: CrmWebhookLog id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmWebhookLog" ALTER COLUMN id SET DEFAULT nextval('public."CrmWebhookLog_id_seq"'::regclass);


--
-- Name: CrmAuditLog CrmAuditLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmAuditLog"
    ADD CONSTRAINT "CrmAuditLog_pkey" PRIMARY KEY (id);


--
-- Name: CrmBarcodeScan CrmBarcodeScan_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmBarcodeScan"
    ADD CONSTRAINT "CrmBarcodeScan_pkey" PRIMARY KEY (id);


--
-- Name: CrmBranch CrmBranch_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmBranch"
    ADD CONSTRAINT "CrmBranch_pkey" PRIMARY KEY (id);


--
-- Name: CrmCashControlLog CrmCashControlLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmCashControlLog"
    ADD CONSTRAINT "CrmCashControlLog_pkey" PRIMARY KEY (id);


--
-- Name: CrmCustomer CrmCustomer_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmCustomer"
    ADD CONSTRAINT "CrmCustomer_pkey" PRIMARY KEY (id);


--
-- Name: CrmEmployee CrmEmployee_employeeCode_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmEmployee"
    ADD CONSTRAINT "CrmEmployee_employeeCode_key" UNIQUE ("employeeCode");


--
-- Name: CrmEmployee CrmEmployee_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmEmployee"
    ADD CONSTRAINT "CrmEmployee_pkey" PRIMARY KEY (id);


--
-- Name: CrmExpense CrmExpense_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmExpense"
    ADD CONSTRAINT "CrmExpense_pkey" PRIMARY KEY (id);


--
-- Name: CrmInvoice CrmInvoice_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmInvoice"
    ADD CONSTRAINT "CrmInvoice_pkey" PRIMARY KEY (id);


--
-- Name: CrmMasterRecord CrmMasterRecord_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmMasterRecord"
    ADD CONSTRAINT "CrmMasterRecord_pkey" PRIMARY KEY (id);


--
-- Name: CrmNotification CrmNotification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmNotification"
    ADD CONSTRAINT "CrmNotification_pkey" PRIMARY KEY (id);


--
-- Name: CrmPayment CrmPayment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmPayment"
    ADD CONSTRAINT "CrmPayment_pkey" PRIMARY KEY (id);


--
-- Name: CrmPosRegister CrmPosRegister_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmPosRegister"
    ADD CONSTRAINT "CrmPosRegister_pkey" PRIMARY KEY (id);


--
-- Name: CrmProduct CrmProduct_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmProduct"
    ADD CONSTRAINT "CrmProduct_pkey" PRIMARY KEY (id);


--
-- Name: CrmPurchase CrmPurchase_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmPurchase"
    ADD CONSTRAINT "CrmPurchase_pkey" PRIMARY KEY (id);


--
-- Name: CrmRole CrmRole_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmRole"
    ADD CONSTRAINT "CrmRole_pkey" PRIMARY KEY (id);


--
-- Name: CrmSession CrmSession_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmSession"
    ADD CONSTRAINT "CrmSession_pkey" PRIMARY KEY (id);


--
-- Name: CrmSetting CrmSetting_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmSetting"
    ADD CONSTRAINT "CrmSetting_pkey" PRIMARY KEY (key);


--
-- Name: CrmStockMovement CrmStockMovement_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmStockMovement"
    ADD CONSTRAINT "CrmStockMovement_pkey" PRIMARY KEY (id);


--
-- Name: CrmStockRequest CrmStockRequest_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmStockRequest"
    ADD CONSTRAINT "CrmStockRequest_pkey" PRIMARY KEY (id);


--
-- Name: CrmStockTransfer CrmStockTransfer_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmStockTransfer"
    ADD CONSTRAINT "CrmStockTransfer_pkey" PRIMARY KEY (id);


--
-- Name: CrmSupplier CrmSupplier_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmSupplier"
    ADD CONSTRAINT "CrmSupplier_pkey" PRIMARY KEY (id);


--
-- Name: CrmUser CrmUser_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmUser"
    ADD CONSTRAINT "CrmUser_pkey" PRIMARY KEY (id);


--
-- Name: CrmVariant CrmVariant_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmVariant"
    ADD CONSTRAINT "CrmVariant_pkey" PRIMARY KEY (id);


--
-- Name: CrmVoucher CrmVoucher_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmVoucher"
    ADD CONSTRAINT "CrmVoucher_pkey" PRIMARY KEY (id);


--
-- Name: CrmWebhookLog CrmWebhookLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmWebhookLog"
    ADD CONSTRAINT "CrmWebhookLog_pkey" PRIMARY KEY (id);


--
-- Name: CrmWebhook CrmWebhook_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmWebhook"
    ADD CONSTRAINT "CrmWebhook_pkey" PRIMARY KEY (id);


--
-- Name: CrmAuditLog_action_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmAuditLog_action_createdAt_idx" ON public."CrmAuditLog" USING btree (action, "createdAt");


--
-- Name: CrmAuditLog_actorId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmAuditLog_actorId_createdAt_idx" ON public."CrmAuditLog" USING btree ("actorId", "createdAt");


--
-- Name: CrmAuditLog_branchId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmAuditLog_branchId_createdAt_idx" ON public."CrmAuditLog" USING btree ("branchId", "createdAt");


--
-- Name: CrmAuditLog_module_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmAuditLog_module_createdAt_idx" ON public."CrmAuditLog" USING btree (module, "createdAt");


--
-- Name: CrmAuditLog_status_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmAuditLog_status_createdAt_idx" ON public."CrmAuditLog" USING btree (status, "createdAt");


--
-- Name: CrmBarcodeScan_barcode_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmBarcodeScan_barcode_createdAt_idx" ON public."CrmBarcodeScan" USING btree (barcode, "createdAt");


--
-- Name: CrmBranch_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmBranch_code_key" ON public."CrmBranch" USING btree (code);


--
-- Name: CrmCustomer_mobile_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmCustomer_mobile_key" ON public."CrmCustomer" USING btree (mobile);


--
-- Name: CrmExpense_expense_no_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmExpense_expense_no_key" ON public."CrmExpense" USING btree (expense_no);


--
-- Name: CrmInvoice_invoice_no_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmInvoice_invoice_no_key" ON public."CrmInvoice" USING btree (invoice_no);


--
-- Name: CrmMasterRecord_collection_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmMasterRecord_collection_active_idx" ON public."CrmMasterRecord" USING btree (collection, active);


--
-- Name: CrmPayment_payment_no_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmPayment_payment_no_key" ON public."CrmPayment" USING btree (payment_no);


--
-- Name: CrmProduct_barcode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmProduct_barcode_key" ON public."CrmProduct" USING btree (barcode);


--
-- Name: CrmProduct_sku_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmProduct_sku_key" ON public."CrmProduct" USING btree (sku);


--
-- Name: CrmPurchase_bill_no_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmPurchase_bill_no_key" ON public."CrmPurchase" USING btree (bill_no);


--
-- Name: CrmRole_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmRole_name_key" ON public."CrmRole" USING btree (name);


--
-- Name: CrmSession_refreshTokenHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmSession_refreshTokenHash_key" ON public."CrmSession" USING btree ("refreshTokenHash");


--
-- Name: CrmSession_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmSession_userId_idx" ON public."CrmSession" USING btree ("userId");


--
-- Name: CrmStockRequest_request_no_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmStockRequest_request_no_key" ON public."CrmStockRequest" USING btree (request_no);


--
-- Name: CrmStockTransfer_transfer_no_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmStockTransfer_transfer_no_key" ON public."CrmStockTransfer" USING btree (transfer_no);


--
-- Name: CrmSupplier_phone_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmSupplier_phone_key" ON public."CrmSupplier" USING btree (phone);


--
-- Name: CrmUser_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmUser_email_key" ON public."CrmUser" USING btree (email);


--
-- Name: CrmUser_username_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmUser_username_key" ON public."CrmUser" USING btree (username);


--
-- Name: CrmVariant_barcode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmVariant_barcode_idx" ON public."CrmVariant" USING btree (barcode);


--
-- Name: CrmVariant_barcode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmVariant_barcode_key" ON public."CrmVariant" USING btree (barcode);


--
-- Name: CrmVariant_item_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmVariant_item_code_key" ON public."CrmVariant" USING btree (item_code);


--
-- Name: CrmVariant_product_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CrmVariant_product_id_idx" ON public."CrmVariant" USING btree (product_id);


--
-- Name: CrmVoucher_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CrmVoucher_code_key" ON public."CrmVoucher" USING btree (code);


--
-- Name: idx_crm_employee_branch; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_employee_branch ON public."CrmEmployee" USING btree ("branchId");


--
-- Name: idx_crm_employee_source_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_employee_source_status ON public."CrmEmployee" USING btree (source, status);


--
-- Name: idx_crm_invoice_branch; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_invoice_branch ON public."CrmInvoice" USING btree (branch_name);


--
-- Name: idx_crm_invoice_created_by; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_invoice_created_by ON public."CrmInvoice" USING btree (created_by_id);


--
-- Name: idx_crm_invoice_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_invoice_date ON public."CrmInvoice" USING btree (invoice_date DESC);


--
-- Name: idx_crm_invoice_payment_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_invoice_payment_mode ON public."CrmInvoice" USING btree (payment_mode);


--
-- Name: idx_crm_invoice_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_invoice_status ON public."CrmInvoice" USING btree (status);


--
-- Name: CrmEmployee CrmEmployee_branchId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmEmployee"
    ADD CONSTRAINT "CrmEmployee_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public."CrmBranch"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: CrmNotification CrmNotification_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmNotification"
    ADD CONSTRAINT "CrmNotification_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."CrmUser"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: CrmSession CrmSession_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmSession"
    ADD CONSTRAINT "CrmSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."CrmUser"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: CrmUser CrmUser_branchId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmUser"
    ADD CONSTRAINT "CrmUser_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public."CrmBranch"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: CrmUser CrmUser_roleId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmUser"
    ADD CONSTRAINT "CrmUser_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES public."CrmRole"(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: CrmVariant CrmVariant_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CrmVariant"
    ADD CONSTRAINT "CrmVariant_product_id_fkey" FOREIGN KEY (product_id) REFERENCES public."CrmProduct"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict jPsLhf2OqnHCj3vrG9g0QZeK1OWKLX6huAxHThYdEWsdsTPjrbktDNn4gwLaHKv

