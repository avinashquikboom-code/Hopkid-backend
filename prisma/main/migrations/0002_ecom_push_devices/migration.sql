-- Phones of store customers that can receive push messages from the admin panel.

-- CreateTable
CREATE TABLE IF NOT EXISTS "EcomPushDevice" (
    "id" SERIAL NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'ANDROID',
    "customerId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomPushDevice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EcomPushDevice_token_key" ON "EcomPushDevice"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EcomPushDevice_customerId_idx" ON "EcomPushDevice"("customerId");
