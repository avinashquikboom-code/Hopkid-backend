-- Returns and exchanges are kept in CrmMasterRecord. The till asks for those of one bill.
CREATE INDEX IF NOT EXISTS "idx_crm_return_invoice" ON "CrmMasterRecord" ((data->>'invoice_id')) WHERE collection IN ('sale_returns', 'exchanges');
CREATE INDEX IF NOT EXISTS "idx_crm_return_invoice_no" ON "CrmMasterRecord" (upper(data->>'invoice_no')) WHERE collection IN ('sale_returns', 'exchanges');
CREATE INDEX IF NOT EXISTS "idx_crm_return_idempotency" ON "CrmMasterRecord" ((data->>'idempotency_key')) WHERE collection IN ('sale_returns', 'exchanges');
CREATE INDEX IF NOT EXISTS "CrmMasterRecord_collection_createdAt_idx" ON "CrmMasterRecord" (collection, "createdAt");
