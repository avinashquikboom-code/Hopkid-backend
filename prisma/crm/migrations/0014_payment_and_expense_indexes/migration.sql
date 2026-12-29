-- The summary of a till session adds up the payments, expenses and cash entries of its store.
CREATE INDEX IF NOT EXISTS "CrmPayment_branch_id_createdAt_idx" ON "CrmPayment" (branch_id, "createdAt");
CREATE INDEX IF NOT EXISTS "CrmPayment_invoice_id_idx" ON "CrmPayment" (invoice_id);
CREATE INDEX IF NOT EXISTS "CrmExpense_branch_id_createdAt_idx" ON "CrmExpense" (branch_id, "createdAt");
CREATE INDEX IF NOT EXISTS "CrmCashControlLog_register_id_idx" ON "CrmCashControlLog" (register_id);
