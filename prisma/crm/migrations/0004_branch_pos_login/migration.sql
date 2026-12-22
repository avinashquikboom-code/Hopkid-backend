-- Add POS Store Login fields to CrmBranch (idempotent & non-destructive)
ALTER TABLE "CrmBranch"
  ADD COLUMN IF NOT EXISTS "pos_login_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "pos_password_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "pos_last_login_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "pos_failed_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pos_locked_until" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "idx_crm_branch_pos_login_active"
  ON "CrmBranch"("active", "pos_login_enabled");
