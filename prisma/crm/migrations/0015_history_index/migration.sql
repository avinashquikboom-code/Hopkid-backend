-- The history of one record, such as a customer or a supplier.
CREATE INDEX IF NOT EXISTS "CrmAuditLog_entityType_entityId_idx" ON "CrmAuditLog" ("entityType", "entityId");
