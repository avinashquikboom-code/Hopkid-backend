-- Ecommerce admin accounts, store settings and marketing content.
-- "Role", "User" and "EcomAdminSession" may already exist (older developer databases and the
-- session table the API used to create), so those three are created or completed in place.

-- CreateTable
CREATE TABLE IF NOT EXISTS "Role" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "Role"
  ADD COLUMN IF NOT EXISTS "code" TEXT,
  ADD COLUMN IF NOT EXISTS "description" TEXT,
  ADD COLUMN IF NOT EXISTS "isSystem" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE IF NOT EXISTS "User" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "roleId" INTEGER NOT NULL,
    "department" TEXT,
    "designation" TEXT,
    "preferredLanguage" TEXT,
    "timeZone" TEXT,
    "avatarUrl" TEXT,
    "notificationPreferences" JSONB NOT NULL DEFAULT '{}',
    "lastLoginAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "phone" TEXT,
  ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "department" TEXT,
  ADD COLUMN IF NOT EXISTS "designation" TEXT,
  ADD COLUMN IF NOT EXISTS "preferredLanguage" TEXT,
  ADD COLUMN IF NOT EXISTS "timeZone" TEXT,
  ADD COLUMN IF NOT EXISTS "avatarUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "notificationPreferences" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "lastLoginAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE IF NOT EXISTS "EcomAdminSession" (
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "deviceName" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomAdminSession_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "EcomAdminSession"
  ADD COLUMN IF NOT EXISTS "deviceName" TEXT,
  ADD COLUMN IF NOT EXISTS "ipAddress" TEXT,
  ADD COLUMN IF NOT EXISTS "userAgent" TEXT,
  ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "EcomPasswordReset" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomPasswordReset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomPermission" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "description" TEXT NOT NULL,

    CONSTRAINT "EcomPermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomRolePermission" (
    "roleId" INTEGER NOT NULL,
    "permissionId" INTEGER NOT NULL,

    CONSTRAINT "EcomRolePermission_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "EcomAuditLog" (
    "id" SERIAL NOT NULL,
    "actorUserId" INTEGER,
    "actorName" TEXT,
    "actorEmail" TEXT,
    "actorRole" TEXT,
    "action" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "description" TEXT NOT NULL DEFAULT '',
    "beforeData" JSONB,
    "afterData" JSONB,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "requestMethod" TEXT,
    "apiRoute" TEXT,
    "requestId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SUCCESS',
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "EcomPaymentMethod" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "minOrderAmount" DOUBLE PRECISION,
    "maxOrderAmount" DOUBLE PRECISION,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomPaymentMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomPaymentGateway" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'test',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "publicKey" TEXT,
    "secretKeyEnc" TEXT,
    "webhookSecretEnc" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomPaymentGateway_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomShippingZone" (
    "id" SERIAL NOT NULL,
    "zoneName" TEXT NOT NULL,
    "description" TEXT,
    "country" TEXT NOT NULL DEFAULT 'India',
    "state" TEXT,
    "city" TEXT,
    "district" TEXT,
    "pincodes" JSONB NOT NULL DEFAULT '[]',
    "shippingCharge" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "freeShippingThreshold" DOUBLE PRECISION,
    "minOrderAmount" DOUBLE PRECISION,
    "maxOrderWeight" DOUBLE PRECISION,
    "estimatedDays" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomShippingZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomShippingMethod" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "charge" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimatedDeliveryTime" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomShippingMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomCourierPartner" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "supportedServices" JSONB NOT NULL DEFAULT '[]',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "mode" TEXT NOT NULL DEFAULT 'test',
    "publicConfig" JSONB NOT NULL DEFAULT '{}',
    "passwordEnc" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomCourierPartner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomIntegration" (
    "provider" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'test',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
    "publicConfig" JSONB NOT NULL DEFAULT '{}',
    "secretsEnc" JSONB NOT NULL DEFAULT '{}',
    "lastCheckedAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomIntegration_pkey" PRIMARY KEY ("provider")
);

-- CreateTable
CREATE TABLE "EcomBanner" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "description" TEXT,
    "internalName" TEXT,
    "imageUrl" TEXT,
    "desktopImageUrl" TEXT,
    "tabletImageUrl" TEXT,
    "mobileImageUrl" TEXT,
    "thumbnailUrl" TEXT,
    "ctaText" TEXT,
    "redirectType" TEXT,
    "linkUrl" TEXT,
    "placement" TEXT NOT NULL DEFAULT 'HOME_HERO',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "websiteVisible" BOOLEAN NOT NULL DEFAULT true,
    "appVisible" BOOLEAN NOT NULL DEFAULT true,
    "autoPublish" BOOLEAN NOT NULL DEFAULT false,
    "autoExpire" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomBanner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomCampaign" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "campaignCode" TEXT NOT NULL,
    "campaignType" TEXT NOT NULL DEFAULT 'PROMOTIONAL',
    "destinationType" TEXT,
    "destinationUrl" TEXT,
    "internalRoute" TEXT,
    "platforms" JSONB NOT NULL DEFAULT '[]',
    "audienceType" TEXT NOT NULL DEFAULT 'ALL',
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "assets" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomNotificationTemplate" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "channel" TEXT NOT NULL DEFAULT 'PUSH',
    "subject" TEXT,
    "title" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomNotificationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomNotification" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "channelType" TEXT NOT NULL DEFAULT 'PUSH',
    "audienceType" TEXT NOT NULL DEFAULT 'ALL_CUSTOMERS',
    "channels" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "scheduledAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "deliveredCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomNotificationDelivery" (
    "id" SERIAL NOT NULL,
    "notificationId" INTEGER NOT NULL,
    "customerId" INTEGER,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomNotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomDataResetRun" (
    "id" SERIAL NOT NULL,
    "idempotencyKey" TEXT,
    "requestedById" INTEGER,
    "requestedBy" TEXT,
    "categories" JSONB NOT NULL DEFAULT '[]',
    "scope" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "affectedCounts" JSONB NOT NULL DEFAULT '{}',
    "retainedCounts" JSONB NOT NULL DEFAULT '{}',
    "backupReference" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomDataResetRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EcomFile" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EcomFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Role_name_key" ON "Role"("name");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Role_code_key" ON "Role"("code");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EcomAdminSession_refreshTokenHash_key" ON "EcomAdminSession"("refreshTokenHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_ecom_admin_session_user" ON "EcomAdminSession"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "EcomPasswordReset_tokenHash_key" ON "EcomPasswordReset"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "EcomPermission_code_key" ON "EcomPermission"("code");

-- CreateIndex
CREATE INDEX "EcomAuditLog_createdAt_idx" ON "EcomAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "EcomAuditLog_module_createdAt_idx" ON "EcomAuditLog"("module", "createdAt");

-- CreateIndex
CREATE INDEX "EcomAuditLog_actorUserId_createdAt_idx" ON "EcomAuditLog"("actorUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EcomPaymentMethod_code_key" ON "EcomPaymentMethod"("code");

-- CreateIndex
CREATE UNIQUE INDEX "EcomPaymentGateway_code_key" ON "EcomPaymentGateway"("code");

-- CreateIndex
CREATE UNIQUE INDEX "EcomShippingMethod_code_key" ON "EcomShippingMethod"("code");

-- CreateIndex
CREATE UNIQUE INDEX "EcomCourierPartner_code_key" ON "EcomCourierPartner"("code");

-- CreateIndex
CREATE INDEX "EcomBanner_status_placement_priority_idx" ON "EcomBanner"("status", "placement", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "EcomCampaign_campaignCode_key" ON "EcomCampaign"("campaignCode");

-- CreateIndex
CREATE INDEX "EcomCampaign_status_priority_idx" ON "EcomCampaign"("status", "priority");

-- CreateIndex
CREATE INDEX "EcomNotificationDelivery_notificationId_createdAt_idx" ON "EcomNotificationDelivery"("notificationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EcomDataResetRun_idempotencyKey_key" ON "EcomDataResetRun"("idempotencyKey");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_roleId_fkey') THEN
    ALTER TABLE "User" ADD CONSTRAINT "User_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EcomAdminSession_userId_fkey') THEN
    ALTER TABLE "EcomAdminSession" ADD CONSTRAINT "EcomAdminSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;
END $$;

-- AddForeignKey
ALTER TABLE "EcomPasswordReset" ADD CONSTRAINT "EcomPasswordReset_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcomRolePermission" ADD CONSTRAINT "EcomRolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcomRolePermission" ADD CONSTRAINT "EcomRolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "EcomPermission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EcomNotificationDelivery" ADD CONSTRAINT "EcomNotificationDelivery_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "EcomNotification"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Reference data ------------------------------------------------------------------------------

INSERT INTO "EcomPermission" (code, module, description) VALUES
  ('dashboard.view', 'dashboard', 'View dashboard'),
  ('orders.view', 'orders', 'View orders'),
  ('orders.update', 'orders', 'Update orders'),
  ('orders.export', 'orders', 'Export orders'),
  ('returns.manage', 'returns', 'Manage returns'),
  ('refunds.manage', 'refunds', 'Manage refunds'),
  ('reviews.moderate', 'reviews', 'Moderate reviews'),
  ('products.view', 'products', 'View products'),
  ('products.create', 'products', 'Create products'),
  ('products.update', 'products', 'Update products'),
  ('products.delete', 'products', 'Delete products'),
  ('categories.view', 'categories', 'View categories'),
  ('categories.create', 'categories', 'Create categories'),
  ('categories.update', 'categories', 'Update categories'),
  ('categories.delete', 'categories', 'Delete categories'),
  ('inventory.view', 'inventory', 'View inventory'),
  ('inventory.manage', 'inventory', 'Manage inventory'),
  ('customers.view', 'customers', 'View customers'),
  ('customers.update', 'customers', 'Update customers'),
  ('coupons.view', 'coupons', 'View coupons'),
  ('coupons.manage', 'coupons', 'Manage coupons'),
  ('marketing.view', 'marketing', 'View marketing'),
  ('marketing.manage', 'marketing', 'Manage marketing'),
  ('reports.view', 'reports', 'View reports'),
  ('users.view', 'users', 'View users'),
  ('users.create', 'users', 'Create users'),
  ('users.update', 'users', 'Update users'),
  ('users.deactivate', 'users', 'Deactivate users'),
  ('roles.create', 'roles', 'Create roles'),
  ('roles.delete', 'roles', 'Delete roles'),
  ('permissions.manage', 'permissions', 'Manage permissions'),
  ('integrations.view', 'integrations', 'View integrations'),
  ('integrations.manage', 'integrations', 'Manage integrations'),
  ('store_settings.view', 'store_settings', 'View store settings'),
  ('store_settings.manage', 'store_settings', 'Manage store settings'),
  ('audit_logs.view', 'audit_logs', 'View audit logs'),
  ('audit_logs.export', 'audit_logs', 'Export audit logs'),
  ('data_reset.view', 'data_reset', 'View data reset')
ON CONFLICT (code) DO NOTHING;

-- Give roles that already existed a code before adding the standard ones.
UPDATE "Role" r
SET code = UPPER(REGEXP_REPLACE(TRIM(r.name), '[^A-Za-z0-9]+', '_', 'g')),
    "isSystem" = (LOWER(r.name) = 'super admin') OR r."isSystem"
WHERE r.code IS NULL
  AND r.id = (SELECT MIN(x.id) FROM "Role" x
              WHERE UPPER(REGEXP_REPLACE(TRIM(x.name), '[^A-Za-z0-9]+', '_', 'g')) = UPPER(REGEXP_REPLACE(TRIM(r.name), '[^A-Za-z0-9]+', '_', 'g')));

INSERT INTO "Role" (code, name, description, "isSystem") VALUES
  ('SUPER_ADMIN', 'Super Admin', 'Full access to every module', true),
  ('ADMIN', 'Admin', 'Everything except roles, permissions and data reset', true),
  ('ORDER_MANAGER', 'Order Manager', 'Orders, returns, refunds, customers and stock', false),
  ('CONTENT_MANAGER', 'Content Manager', 'Products, categories, coupons, banners and campaigns', false)
ON CONFLICT DO NOTHING;

INSERT INTO "EcomRolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "Role" r CROSS JOIN "EcomPermission" p
WHERE r.code = 'SUPER_ADMIN'
   OR (r.code = 'ADMIN' AND p.module NOT IN ('roles', 'permissions', 'data_reset'))
   OR (r.code = 'ORDER_MANAGER' AND (p.module IN ('dashboard', 'orders', 'returns', 'refunds', 'inventory', 'customers') OR p.code IN ('products.view', 'categories.view')))
   OR (r.code = 'CONTENT_MANAGER' AND p.module IN ('dashboard', 'products', 'categories', 'coupons', 'marketing', 'reviews'))
ON CONFLICT DO NOTHING;

INSERT INTO "EcomPaymentMethod" (code, "displayName", description, "isEnabled", "displayOrder") VALUES
  ('COD', 'Cash on Delivery', 'Customer pays when the order arrives', true, 1),
  ('UPI', 'UPI', 'Google Pay, PhonePe, Paytm and other UPI apps', true, 2),
  ('CARD', 'Credit / Debit Card', 'Visa, Mastercard, RuPay', true, 3),
  ('NETBANKING', 'Net Banking', 'All major Indian banks', false, 4),
  ('WALLET', 'Wallet', 'Paytm, Amazon Pay and other wallets', false, 5);

INSERT INTO "EcomPaymentGateway" (code, name) VALUES
  ('razorpay', 'Razorpay'),
  ('stripe', 'Stripe'),
  ('cashfree', 'Cashfree');

-- Same charges the storefront checkout shows today.
INSERT INTO "EcomShippingMethod" (code, name, charge, "estimatedDeliveryTime") VALUES
  ('standard', 'Standard Delivery', 0, '4-6 business days'),
  ('express', 'Express Delivery', 49, '1-2 business days');

INSERT INTO "EcomCourierPartner" (code, name, "supportedServices") VALUES
  ('shiprocket', 'Shiprocket', '["Standard", "Express", "COD"]'),
  ('delhivery', 'Delhivery', '["Standard", "Express", "COD"]'),
  ('bluedart', 'Blue Dart', '["Express"]');
