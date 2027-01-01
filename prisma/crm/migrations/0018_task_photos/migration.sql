-- A task can be finished with several photos. photo_file_id stays the first of them.
ALTER TABLE "HrTask" ADD COLUMN IF NOT EXISTS "photo_file_ids" TEXT[] NOT NULL DEFAULT '{}';
UPDATE "HrTask" SET photo_file_ids = ARRAY[photo_file_id] WHERE photo_file_id IS NOT NULL AND photo_file_ids = '{}';
-- The messages of one user, newest first.
CREATE INDEX IF NOT EXISTS "CrmNotification_userId_id_idx" ON "CrmNotification" ("userId", id DESC);
