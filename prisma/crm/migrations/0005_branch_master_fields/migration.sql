-- Branch Master schema expansion (idempotent & non-destructive)
-- Adds full Branch Master fields, CrmCompany lookup table, and atomic BR-XXXX code sequence.

ALTER TABLE "CrmBranch"
  ADD COLUMN IF NOT EXISTS "company_name" TEXT,
  ADD COLUMN IF NOT EXISTS "pan_number" TEXT,
  ADD COLUMN IF NOT EXISTS "contact_person_name" TEXT,
  ADD COLUMN IF NOT EXISTS "contact_person_mobile" TEXT,
  ADD COLUMN IF NOT EXISTS "contact_person_email" TEXT,
  ADD COLUMN IF NOT EXISTS "country" TEXT DEFAULT 'India',
  ADD COLUMN IF NOT EXISTS "state_code" TEXT,
  ADD COLUMN IF NOT EXISTS "pincode" TEXT,
  ADD COLUMN IF NOT EXISTS "logo_url" TEXT,
  ADD COLUMN IF NOT EXISTS "latitude" TEXT,
  ADD COLUMN IF NOT EXISTS "longitude" TEXT,
  ADD COLUMN IF NOT EXISTS "bill_prefix" TEXT,
  ADD COLUMN IF NOT EXISTS "credit_note_prefix" TEXT,
  ADD COLUMN IF NOT EXISTS "exchange_prefix" TEXT,
  ADD COLUMN IF NOT EXISTS "google_review_link" TEXT,
  ADD COLUMN IF NOT EXISTS "stock_tally_barcode" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "scan_barcode" BOOLEAN NOT NULL DEFAULT false;

-- Update default branch type for newly created records without changing existing rows
ALTER TABLE "CrmBranch"
  ALTER COLUMN "type" SET DEFAULT 'Local Branch';

-- Ensure unique constraint/index exists on branch code
CREATE UNIQUE INDEX IF NOT EXISTS "CrmBranch_code_key" ON "CrmBranch"("code");

-- Helpful lookup indexes for filtering/sorting on Branch Master Records
CREATE INDEX IF NOT EXISTS "idx_crm_branch_company_name" ON "CrmBranch"("company_name");
CREATE INDEX IF NOT EXISTS "idx_crm_branch_type_active" ON "CrmBranch"("type", "active");
CREATE INDEX IF NOT EXISTS "idx_crm_branch_state_city" ON "CrmBranch"("state", "city");

-- Dynamic Company lookup table for Branch Master dropdown
CREATE TABLE IF NOT EXISTS "CrmCompany" (
  "id" SERIAL NOT NULL,
  "name" TEXT NOT NULL,
  "code" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CrmCompany_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CrmCompany_name_key" ON "CrmCompany"("name");
CREATE UNIQUE INDEX IF NOT EXISTS "CrmCompany_code_key" ON "CrmCompany"("code");

INSERT INTO "CrmCompany" ("name", "code")
VALUES ('Hopkid by Little Laugh', 'HOPKID'),
       ('Little Laugh Retail Pvt Ltd', 'LLR')
ON CONFLICT ("name") DO NOTHING;

-- Atomic sequence for automatic BR-XXXX branch code generation
CREATE SEQUENCE IF NOT EXISTS crm_branch_code_seq START 1 MINVALUE 1 INCREMENT 1;

DO $$
DECLARE
  max_num INTEGER;
BEGIN
  SELECT COALESCE(
    MAX(CAST(SUBSTRING(UPPER("code") FROM '^BR-([0-9]+)$') AS INTEGER)),
    0
  )
  INTO max_num
  FROM "CrmBranch"
  WHERE UPPER("code") ~ '^BR-[0-9]+$';

  IF max_num > 0 THEN
    PERFORM setval('crm_branch_code_seq', GREATEST(max_num, (SELECT last_value FROM crm_branch_code_seq)), true);
  END IF;
END $$;
