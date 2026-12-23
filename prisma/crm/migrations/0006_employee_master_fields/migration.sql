-- Employee Master schema expansion (idempotent & non-destructive)
-- Preserves existing numeric employeeCode sequence (crm_numeric_employee_code_seq) and all records.

ALTER TABLE "CrmEmployee"
  ADD COLUMN IF NOT EXISTS "alternativeMobile" TEXT,
  ADD COLUMN IF NOT EXISTS "dateOfBirth" DATE,
  ADD COLUMN IF NOT EXISTS "gender" TEXT,
  ADD COLUMN IF NOT EXISTS "address" TEXT;

-- Ensure unique constraint/index exists on employeeCode
CREATE UNIQUE INDEX IF NOT EXISTS "CrmEmployee_employeeCode_key" ON "CrmEmployee"("employeeCode");

-- Ensure numeric sequence exists and stays ahead of existing numeric codes
CREATE SEQUENCE IF NOT EXISTS crm_numeric_employee_code_seq START 1 MINVALUE 1 INCREMENT 1;

DO $$
DECLARE
  max_num INTEGER;
BEGIN
  SELECT COALESCE(
    MAX(CAST("employeeCode" AS INTEGER)),
    0
  )
  INTO max_num
  FROM "CrmEmployee"
  WHERE "employeeCode" ~ '^[0-9]+$';

  IF max_num > 0 THEN
    PERFORM setval('crm_numeric_employee_code_seq', GREATEST(max_num, (SELECT last_value FROM crm_numeric_employee_code_seq)), true);
  END IF;
END $$;
