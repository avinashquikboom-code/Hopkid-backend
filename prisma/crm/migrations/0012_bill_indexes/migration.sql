-- A bill is looked up by its till session, customer, store, seller and time on nearly every CRM screen.
-- Each migration here covers one large table, because writing to it waits while its indexes are built.
CREATE INDEX IF NOT EXISTS "CrmInvoice_register_id_idx" ON "CrmInvoice" (register_id);
CREATE INDEX IF NOT EXISTS "CrmInvoice_customer_id_id_idx" ON "CrmInvoice" (customer_id, id DESC);
CREATE INDEX IF NOT EXISTS "CrmInvoice_branch_id_id_idx" ON "CrmInvoice" (branch_id, id DESC);
CREATE INDEX IF NOT EXISTS "CrmInvoice_createdAt_idx" ON "CrmInvoice" ("createdAt");
CREATE INDEX IF NOT EXISTS "CrmInvoice_created_by_name_idx" ON "CrmInvoice" (created_by_name);
-- A till that sends the same bill twice gets the first one back.
CREATE INDEX IF NOT EXISTS "idx_crm_invoice_idempotency" ON "CrmInvoice" ((adjustments->>'idempotencyKey')) WHERE adjustments->>'idempotencyKey' IS NOT NULL;
