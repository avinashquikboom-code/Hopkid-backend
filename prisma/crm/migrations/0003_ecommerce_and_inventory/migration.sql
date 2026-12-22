-- Ecommerce catalogue fields, per-branch stock, cart, wishlist, coupons, reviews, returns,
-- and the CRM fields the panel already collects. Structure generated with prisma migrate diff;
-- the data backfill is at the end.

-- AlterTable
ALTER TABLE "CrmBranch" ADD COLUMN     "manager_name" TEXT;

-- AlterTable
ALTER TABLE "CrmCustomer" ADD COLUMN     "acquisition_channel" TEXT NOT NULL DEFAULT 'STORE',
ADD COLUMN     "address" TEXT,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "status_reason" TEXT;

-- AlterTable
ALTER TABLE "CrmExpense" ADD COLUMN     "bank_id" INTEGER,
ADD COLUMN     "branch_id" INTEGER,
ADD COLUMN     "expense_type_id" INTEGER,
ADD COLUMN     "financial_year" TEXT,
ADD COLUMN     "vendor_name" TEXT;

-- AlterTable
ALTER TABLE "CrmInvoice" ADD COLUMN     "register_id" INTEGER;

-- AlterTable
ALTER TABLE "CrmPayment" ADD COLUMN     "account_id" INTEGER,
ADD COLUMN     "branch_id" INTEGER,
ADD COLUMN     "financial_year" TEXT,
ADD COLUMN     "invoice_id" INTEGER,
ADD COLUMN     "txn_type" TEXT NOT NULL DEFAULT 'RECEIPT';

-- AlterTable
ALTER TABLE "CrmPosRegister" ADD COLUMN     "actual_cash" DOUBLE PRECISION,
ADD COLUMN     "branch_id" INTEGER,
ADD COLUMN     "closed_at" TIMESTAMP(3),
ADD COLUMN     "closed_by" TEXT;

-- AlterTable
ALTER TABLE "CrmProduct" ADD COLUMN     "age_group" TEXT,
ADD COLUMN     "allow_backorders" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "app_visible" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "discount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "discount_type" TEXT NOT NULL DEFAULT 'PERCENTAGE',
ADD COLUMN     "is_best_seller" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_featured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_new_arrival" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "product_type" TEXT,
ADD COLUMN     "seo_description" TEXT,
ADD COLUMN     "seo_title" TEXT,
ADD COLUMN     "short_description" TEXT,
ADD COLUMN     "sku_prefix" TEXT,
ADD COLUMN     "slug" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "tags" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "tax_rate" DOUBLE PRECISION NOT NULL DEFAULT 5,
ADD COLUMN     "track_inventory" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "website_visible" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "CrmPurchase" ADD COLUMN     "branch_id" INTEGER,
ADD COLUMN     "financial_year" TEXT;

-- AlterTable
ALTER TABLE "CrmStockMovement" ADD COLUMN     "balance_after" INTEGER,
ADD COLUMN     "branch_id" INTEGER,
ADD COLUMN     "created_by" TEXT,
ADD COLUMN     "previous_quantity" INTEGER,
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "reference_type" TEXT;

-- AlterTable
ALTER TABLE "CrmStockRequest" ADD COLUMN     "decided_at" TIMESTAMP(3),
ADD COLUMN     "decided_by" TEXT,
ADD COLUMN     "dest_branch_id" INTEGER,
ADD COLUMN     "items" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "source_branch_id" INTEGER,
ADD COLUMN     "source_branch_name" TEXT;

-- AlterTable
ALTER TABLE "CrmStockTransfer" ADD COLUMN     "created_by" TEXT,
ADD COLUMN     "from_branch_id" INTEGER,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "received_at" TIMESTAMP(3),
ADD COLUMN     "reference" TEXT,
ADD COLUMN     "to_branch_id" INTEGER;

-- AlterTable
ALTER TABLE "CrmSupplier" ADD COLUMN     "address" TEXT,
ADD COLUMN     "opening_balance" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "CrmVoucher" ADD COLUMN     "min_bill_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "title" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "CrmWebhook" ADD COLUMN     "auth_config" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "auth_type" TEXT NOT NULL DEFAULT 'NONE',
ADD COLUMN     "headers" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "http_method" TEXT NOT NULL DEFAULT 'POST',
ADD COLUMN     "payload_template" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "CrmWebhookLog" ADD COLUMN     "error_message" TEXT,
ADD COLUMN     "payload" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "webhook_id" INTEGER;

-- AlterTable
ALTER TABLE "OnlineOrder" ADD COLUMN     "coupon_code" TEXT,
ADD COLUMN     "coupon_discount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "delivery_method" TEXT,
ADD COLUMN     "internal_notes" TEXT,
ADD COLUMN     "invoice_issued_at" TIMESTAMP(3),
ADD COLUMN     "invoice_no" TEXT,
ADD COLUMN     "loyalty_earned" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "refunded_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "stock_branch_id" INTEGER,
ADD COLUMN     "voucher_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "voucher_code" TEXT;

-- CreateTable
CREATE TABLE "CrmInventoryLevel" (
    "id" SERIAL NOT NULL,
    "variant_id" INTEGER NOT NULL,
    "branch_id" INTEGER NOT NULL,
    "on_hand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "low_stock_threshold" INTEGER NOT NULL DEFAULT 5,
    "reorder_quantity" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmInventoryLevel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductImage" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "file_name" TEXT,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductReview" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER NOT NULL,
    "customer_id" INTEGER,
    "author_name" TEXT NOT NULL,
    "author_email" TEXT,
    "rating" INTEGER NOT NULL,
    "title" TEXT,
    "comment" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "admin_notes" TEXT,
    "moderation_history" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerCartItem" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "variant_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerCartItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerWishlistItem" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "product_id" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerWishlistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerLoyaltyTransaction" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "balance_after" INTEGER NOT NULL,
    "description" TEXT,
    "reference_id" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerLoyaltyTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsletterSubscriber" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'WEBSITE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsletterSubscriber_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomCoupon" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "internal_notes" TEXT,
    "type" TEXT NOT NULL DEFAULT 'PERCENTAGE',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "discount_value" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "max_discount_amount" DOUBLE PRECISION,
    "min_order_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "min_item_quantity" INTEGER NOT NULL DEFAULT 0,
    "buy_quantity" INTEGER,
    "get_quantity" INTEGER,
    "reward_discount_percent" DOUBLE PRECISION,
    "first_order_only" BOOLEAN NOT NULL DEFAULT false,
    "customer_eligibility" TEXT NOT NULL DEFAULT 'ALL',
    "target_category_ids" JSONB NOT NULL DEFAULT '[]',
    "target_brand_ids" JSONB NOT NULL DEFAULT '[]',
    "usage_limit" INTEGER,
    "per_customer_limit" INTEGER,
    "daily_usage_limit" INTEGER,
    "one_time_use" BOOLEAN NOT NULL DEFAULT false,
    "is_stackable" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "channels" JSONB NOT NULL DEFAULT '[]',
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomCoupon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CouponRedemption" (
    "id" SERIAL NOT NULL,
    "coupon_id" INTEGER NOT NULL,
    "customer_id" INTEGER,
    "order_id" INTEGER,
    "channel" TEXT NOT NULL DEFAULT 'WEBSITE',
    "status" TEXT NOT NULL DEFAULT 'REDEEMED',
    "discount_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "redeemed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CouponRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnlineOrderReturn" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "customer_id" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "items" JSONB NOT NULL DEFAULT '[]',
    "admin_notes" TEXT,
    "refund_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "pickup" JSONB NOT NULL DEFAULT '{}',
    "status_history" JSONB NOT NULL DEFAULT '[]',
    "restocked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OnlineOrderReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnlineOrderRefund" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "return_id" INTEGER,
    "amount" DOUBLE PRECISION NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'ORIGINAL_PAYMENT',
    "gateway_refund_id" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "processed_by" TEXT,
    "processed_at" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OnlineOrderRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmInventoryLevel_branch_id_idx" ON "CrmInventoryLevel"("branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInventoryLevel_variant_id_branch_id_key" ON "CrmInventoryLevel"("variant_id", "branch_id");

-- CreateIndex
CREATE INDEX "ProductImage_product_id_position_idx" ON "ProductImage"("product_id", "position");

-- CreateIndex
CREATE INDEX "ProductReview_status_createdAt_idx" ON "ProductReview"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProductReview_product_id_customer_id_key" ON "ProductReview"("product_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerCartItem_customer_id_variant_id_key" ON "CustomerCartItem"("customer_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerWishlistItem_customer_id_product_id_key" ON "CustomerWishlistItem"("customer_id", "product_id");

-- CreateIndex
CREATE INDEX "CustomerLoyaltyTransaction_customer_id_createdAt_idx" ON "CustomerLoyaltyTransaction"("customer_id", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "NewsletterSubscriber_email_key" ON "NewsletterSubscriber"("email");

-- CreateIndex
CREATE UNIQUE INDEX "EcomCoupon_code_key" ON "EcomCoupon"("code");

-- CreateIndex
CREATE INDEX "EcomCoupon_status_idx" ON "EcomCoupon"("status");

-- CreateIndex
CREATE INDEX "CouponRedemption_coupon_id_redeemed_at_idx" ON "CouponRedemption"("coupon_id", "redeemed_at");

-- CreateIndex
CREATE INDEX "CouponRedemption_customer_id_idx" ON "CouponRedemption"("customer_id");

-- CreateIndex
CREATE INDEX "CouponRedemption_order_id_idx" ON "CouponRedemption"("order_id");

-- CreateIndex
CREATE INDEX "OnlineOrderReturn_order_id_idx" ON "OnlineOrderReturn"("order_id");

-- CreateIndex
CREATE INDEX "OnlineOrderReturn_status_idx" ON "OnlineOrderReturn"("status");

-- CreateIndex
CREATE INDEX "OnlineOrderRefund_order_id_idx" ON "OnlineOrderRefund"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmProduct_slug_key" ON "CrmProduct"("slug");

-- CreateIndex
CREATE INDEX "CrmProduct_active_status_idx" ON "CrmProduct"("active", "status");

-- CreateIndex
CREATE INDEX "CrmProduct_category_id_idx" ON "CrmProduct"("category_id");

-- CreateIndex
CREATE INDEX "CrmProduct_brand_id_idx" ON "CrmProduct"("brand_id");

-- CreateIndex
CREATE INDEX "CrmStockMovement_variant_id_createdAt_idx" ON "CrmStockMovement"("variant_id", "createdAt");

-- CreateIndex
CREATE INDEX "CrmStockMovement_createdAt_idx" ON "CrmStockMovement"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OnlineOrder_invoice_no_key" ON "OnlineOrder"("invoice_no");

-- CreateIndex
CREATE INDEX "OnlineOrder_customer_id_createdAt_idx" ON "OnlineOrder"("customer_id", "createdAt");

-- AddForeignKey
ALTER TABLE "CrmInventoryLevel" ADD CONSTRAINT "CrmInventoryLevel_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "CrmVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInventoryLevel" ADD CONSTRAINT "CrmInventoryLevel_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "CrmBranch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "CrmProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductReview" ADD CONSTRAINT "ProductReview_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "CrmProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductReview" ADD CONSTRAINT "ProductReview_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "CrmCustomer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerCartItem" ADD CONSTRAINT "CustomerCartItem_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "CrmCustomer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerCartItem" ADD CONSTRAINT "CustomerCartItem_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "CrmVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerWishlistItem" ADD CONSTRAINT "CustomerWishlistItem_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "CrmCustomer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerLoyaltyTransaction" ADD CONSTRAINT "CustomerLoyaltyTransaction_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "CrmCustomer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CouponRedemption" ADD CONSTRAINT "CouponRedemption_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "EcomCoupon"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnlineOrderReturn" ADD CONSTRAINT "OnlineOrderReturn_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "OnlineOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnlineOrderRefund" ADD CONSTRAINT "OnlineOrderRefund_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "OnlineOrderReturn"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill ---------------------------------------------------------------------------------

-- Readable, unique product URLs for the storefront.
UPDATE "CrmProduct"
SET slug = COALESCE(NULLIF(TRIM(BOTH '-' FROM REGEXP_REPLACE(LOWER(name), '[^a-z0-9]+', '-', 'g')), ''), 'product') || '-' || id
WHERE slug IS NULL;

UPDATE "CrmProduct" SET status = 'ARCHIVED' WHERE active = 0;
UPDATE "CrmCustomer" SET acquisition_channel = 'WEBSITE' WHERE password_hash IS NOT NULL;

UPDATE "CrmPosRegister" r SET branch_id = b.id FROM "CrmBranch" b WHERE LOWER(b.name) = LOWER(r.branch_name);
UPDATE "CrmStockTransfer" t SET from_branch_id = b.id FROM "CrmBranch" b WHERE LOWER(b.name) = LOWER(t.from_branch_name);
UPDATE "CrmStockTransfer" t SET to_branch_id = b.id FROM "CrmBranch" b WHERE LOWER(b.name) = LOWER(t.to_branch_name);
UPDATE "CrmStockRequest" r SET dest_branch_id = b.id FROM "CrmBranch" b WHERE LOWER(b.name) = LOWER(r.branch_name);
UPDATE "CrmStockMovement" m SET branch_id = b.id FROM "CrmBranch" b WHERE LOWER(b.name) = LOWER(m.branch_name);

-- Stock levels need a branch. Only a database that already has variants but no branch gets one here.
INSERT INTO "CrmBranch" (code, name, type, is_default, active, "updatedAt")
SELECT 'HK-MUM-01', 'Hopkid Flagship - Bandra', 'Retail Store', 1, 1, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "CrmVariant") AND NOT EXISTS (SELECT 1 FROM "CrmBranch");

-- Free stock goes to the branch named on the variant, or to the default branch.
INSERT INTO "CrmInventoryLevel" (variant_id, branch_id, on_hand)
SELECT v.id,
       COALESCE(
         (SELECT b.id FROM "CrmBranch" b WHERE LOWER(b.name) = LOWER(v.branch_name) ORDER BY b.id LIMIT 1),
         (SELECT b.id FROM "CrmBranch" b ORDER BY b.active DESC, b.is_default DESC, b.id LIMIT 1)
       ),
       GREATEST(v.stock_qty, 0)
FROM "CrmVariant" v;

-- Orders that already hold stock: it was subtracted from stock_qty when they were assigned, so
-- it comes back as on hand and reserved in the branch that has the order. Free stock is unchanged.
INSERT INTO "CrmInventoryLevel" (variant_id, branch_id, on_hand, reserved)
SELECT v.id, o.assigned_branch_id, SUM(q.qty)::int, SUM(q.qty)::int
FROM "OnlineOrder" o
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) AS item
CROSS JOIN LATERAL (
  SELECT CASE WHEN item->>'variant_id' ~ '^[0-9]{1,9}$' THEN (item->>'variant_id')::int END AS variant_id,
         CASE WHEN item->>'qty' ~ '^[0-9]{1,6}$' THEN GREATEST((item->>'qty')::int, 1) ELSE 1 END AS qty
) q
JOIN "CrmVariant" v ON v.id = q.variant_id
WHERE o.stock_reserved AND NOT o.stock_deducted AND o.assigned_branch_id IS NOT NULL
GROUP BY v.id, o.assigned_branch_id
ON CONFLICT (variant_id, branch_id) DO UPDATE
SET on_hand = "CrmInventoryLevel".on_hand + EXCLUDED.on_hand,
    reserved = "CrmInventoryLevel".reserved + EXCLUDED.reserved;

UPDATE "CrmVariant" SET stock_qty = 0 WHERE stock_qty < 0;
UPDATE "CrmProduct" p
SET total_stock = s.qty, variant_count = s.n
FROM (SELECT product_id, SUM(stock_qty)::int AS qty, COUNT(*)::int AS n FROM "CrmVariant" GROUP BY product_id) s
WHERE s.product_id = p.id;

-- Fields that the CRM product form edits.
ALTER TABLE "CrmProduct" ADD COLUMN "hsn_code" TEXT, ADD COLUMN "department_id" INTEGER, ADD COLUMN "tax_group_id" INTEGER;

-- The not-found register used to list failed barcode scans. It is now a list that staff can edit.
INSERT INTO "CrmMasterRecord" (collection, name, data, "createdAt", "updatedAt")
SELECT 'not-found-register', s.barcode,
       jsonb_build_object('product_name', '', 'barcode', s.barcode, 'qty_requested', count(*), 'reported_by', max(s.scanned_by), 'status', 'OPEN', 'notes', ''),
       max(s."createdAt"), max(s."createdAt")
FROM "CrmBarcodeScan" s WHERE NOT s.matched GROUP BY s.barcode;
