-- Push messages to phones, greetings that are sent once, and a second address of employees.
-- AlterTable
ALTER TABLE "HrProfile" ADD COLUMN     "permanent_address" TEXT;

-- AlterTable
ALTER TABLE "HrCampaign" ADD COLUMN     "dedupe_key" TEXT,
ADD COLUMN     "image_file_id" TEXT;

-- AlterTable
ALTER TABLE "HrNotification" ADD COLUMN     "pushed_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "HrDevice" (
    "id" SERIAL NOT NULL,
    "token" TEXT NOT NULL,
    "user_id" INTEGER NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'android',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrDevice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrDevice_token_key" ON "HrDevice"("token");

-- CreateIndex
CREATE INDEX "HrDevice_user_id_idx" ON "HrDevice"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "HrCampaign_dedupe_key_key" ON "HrCampaign"("dedupe_key");

-- AddForeignKey
ALTER TABLE "HrDevice" ADD CONSTRAINT "HrDevice_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "CrmUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

