-- Product Master schema expansion (idempotent & non-destructive)
-- Preserves all existing product IDs, SKUs, variants, inventory and ecommerce links.

ALTER TABLE "CrmProduct"
  ADD COLUMN IF NOT EXISTS "website_display_name" TEXT,
  ADD COLUMN IF NOT EXISTS "item_code" TEXT,
  ADD COLUMN IF NOT EXISTS "pattern_code" TEXT,
  ADD COLUMN IF NOT EXISTS "sub_category_id" INTEGER,
  ADD COLUMN IF NOT EXISTS "sub_category_name" TEXT,
  ADD COLUMN IF NOT EXISTS "alert_stock" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "opening_stock" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "unit" TEXT DEFAULT 'PCS',
  ADD COLUMN IF NOT EXISTS "tax_type" TEXT DEFAULT 'Exclusive',
  ADD COLUMN IF NOT EXISTS "gst_tax_type" TEXT DEFAULT 'GST',
  ADD COLUMN IF NOT EXISTS "purchase_tax" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "sales_tax" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "is_woocommerce" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "is_gift" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS "CrmProduct_item_code_key" ON "CrmProduct"("item_code");
CREATE INDEX IF NOT EXISTS "idx_crm_product_sub_category" ON "CrmProduct"("sub_category_id");

ALTER TABLE "CrmVariant"
  ADD COLUMN IF NOT EXISTS "online_size" TEXT,
  ADD COLUMN IF NOT EXISTS "image_url" TEXT;

-- Atomic sequence for auto-generated ITM-XXXX product item codes
CREATE SEQUENCE IF NOT EXISTS crm_product_item_code_seq START 1 MINVALUE 1 INCREMENT 1;

DO $$
DECLARE
  max_num INTEGER;
BEGIN
  SELECT COALESCE(
    MAX(CAST(SUBSTRING(UPPER("item_code") FROM '^ITM-([0-9]+)$') AS INTEGER)),
    0
  )
  INTO max_num
  FROM "CrmProduct"
  WHERE "item_code" IS NOT NULL AND UPPER("item_code") ~ '^ITM-[0-9]+$';

  IF max_num > 0 THEN
    PERFORM setval('crm_product_item_code_seq', GREATEST(max_num, (SELECT last_value FROM crm_product_item_code_seq)), true);
  END IF;
END $$;
