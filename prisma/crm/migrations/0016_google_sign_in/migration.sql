-- The Google account that a member of staff signs in with. Google's own id, because an email address can change hands.
ALTER TABLE "CrmUser" ADD COLUMN "googleId" TEXT;
CREATE UNIQUE INDEX "CrmUser_googleId_key" ON "CrmUser"("googleId");
