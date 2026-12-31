-- A commission rate can count on the price without GST. Rates that exist keep counting with it.
ALTER TABLE "HrCommissionRate" ADD COLUMN IF NOT EXISTS "before_tax" BOOLEAN NOT NULL DEFAULT false;
