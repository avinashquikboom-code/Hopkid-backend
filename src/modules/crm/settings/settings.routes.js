const express = require('express');
const multer = require('multer');
const { crm } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { badRequest } = require('../../../common/http/errors');
const { authenticateCrm, requireCrmPermission, recordCrmAudit } = require('../middleware/crmAuth');
const gstinService = require('../contacts/gstin.service');
const messagingService = require('./messaging.service');
const s3Service = require('../../../common/storage/s3.service');
const razorpayService = require('./razorpay.service');

const s3UploadSingle = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
}).single('file');

const PROTECTED_KEYS = new Set([
  gstinService.SETTING_KEY,
  messagingService.WHATSAPP_KEY,
  messagingService.MSG91_KEY,
  s3Service.SETTING_KEY,
  razorpayService.SETTING_KEY,
]);

const router = express.Router();
router.use(authenticateCrm);
const can = (action) => requireCrmPermission('settings', action);
const keyOf = (req) => {
  if (!/^[\w.-]{1,60}$/.test(req.params.key)) throw badRequest('Unknown setting.');
  return req.params.key;
};

// Dedicated GSTINAPI.in integration endpoints (encrypted API key, never returned raw)
router.get('/integrations/gstinapi', can('canView'), handle(async (_req, res) => {
  const config = await gstinService.getGstIntegrationConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/gstinapi', can('canEdit'), handle(async (req, res) => {
  const config = await gstinService.saveGstIntegrationConfig(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: gstinService.SETTING_KEY,
    description: `Updated GSTINAPI.in integration configuration (enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/gstinapi/test', can('canEdit'), handle(async (req, res) => {
  const result = await gstinService.testGstConnection({ requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: gstinService.SETTING_KEY,
    description: 'Tested GSTINAPI.in connection successfully using sample GSTIN',
  });
  return res.json(result);
}));
router.post('/integrations/gstinapi/reveal', can('canEdit'), handle(async (req, res) => {
  const result = await gstinService.revealGstApiKey();
  await recordCrmAudit({
    req,
    action: 'VIEW',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: gstinService.SETTING_KEY,
    description: 'Authorized admin revealed/copied GSTINAPI.in API key',
  });
  return res.json({ success: true, apiKey: result.apiKey, source: result.source });
}));

// Dedicated WhatsApp Business integration endpoints
router.get('/integrations/whatsapp', can('canView'), handle(async (_req, res) => {
  const config = await messagingService.getWhatsAppConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/whatsapp', can('canEdit'), handle(async (req, res) => {
  const config = await messagingService.saveWhatsAppConfig(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.WHATSAPP_KEY,
    description: `Updated WhatsApp Business integration configuration (enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/whatsapp/test', can('canEdit'), handle(async (req, res) => {
  const result = await messagingService.testWhatsAppConnection({ requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.WHATSAPP_KEY,
    description: 'Tested WhatsApp Business connection successfully',
  });
  return res.json(result);
}));
router.post('/integrations/whatsapp/send-test', can('canEdit'), handle(async (req, res) => {
  const result = await messagingService.sendTestWhatsAppMessage({
    countryCode: req.body?.countryCode,
    mobile: req.body?.mobile ?? req.body?.mobileNumber,
    requestId: req.requestId,
  });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.WHATSAPP_KEY,
    description: `Sent test WhatsApp message to ${result.to}`,
  });
  return res.json(result);
}));
router.post('/integrations/whatsapp/reveal', can('canEdit'), handle(async (req, res) => {
  const field = req.body?.field === 'webhookVerifyToken' ? 'webhookVerifyToken' : 'accessToken';
  const result = await messagingService.revealWhatsAppSecret(field);
  await recordCrmAudit({
    req,
    action: 'VIEW',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.WHATSAPP_KEY,
    description: `Authorized admin revealed/copied WhatsApp ${field}`,
  });
  return res.json({ success: true, value: result.value, field, source: result.source });
}));
router.post('/integrations/msg91/reveal', can('canEdit'), handle(async (req, res) => {
  const result = await messagingService.revealMsg91AuthKey();
  await recordCrmAudit({
    req,
    action: 'VIEW',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.MSG91_KEY,
    description: 'Authorized admin revealed/copied MSG91 Auth Key',
  });
  return res.json({ success: true, value: result.value, source: result.source });
}));
router.post('/integrations/s3/reveal', can('canEdit'), handle(async (req, res) => {
  const field = req.body?.field === 'accessKeyId' ? 'accessKeyId' : 'secretAccessKey';
  const result = await s3Service.revealS3Secret(field);
  await recordCrmAudit({
    req,
    action: 'VIEW',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: s3Service.SETTING_KEY,
    description: `Authorized admin revealed/copied AWS S3 ${field}`,
  });
  return res.json({ success: true, value: result.value, field: result.field, source: result.source });
}));
router.post('/integrations/aws-s3/reveal', can('canEdit'), handle(async (req, res) => {
  const field = req.body?.field === 'accessKeyId' ? 'accessKeyId' : 'secretAccessKey';
  const result = await s3Service.revealS3Secret(field);
  await recordCrmAudit({
    req,
    action: 'VIEW',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: s3Service.SETTING_KEY,
    description: `Authorized admin revealed/copied AWS S3 ${field}`,
  });
  return res.json({ success: true, value: result.value, field: result.field, source: result.source });
}));

// Dedicated MSG91 SMS integration endpoints
router.get('/integrations/msg91', can('canView'), handle(async (_req, res) => {
  const config = await messagingService.getMsg91ConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/msg91', can('canEdit'), handle(async (req, res) => {
  const config = await messagingService.saveMsg91Config(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.MSG91_KEY,
    description: `Updated MSG91 SMS integration configuration (enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/msg91/test', can('canEdit'), handle(async (req, res) => {
  const result = await messagingService.testMsg91Connection({ requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: messagingService.MSG91_KEY,
    description: 'Tested MSG91 SMS connection successfully',
  });
  return res.json(result);
}));

// Dedicated Amazon S3 storage integration endpoints (AWS SDK v3, encrypted credentials)
router.get('/integrations/s3', can('canView'), handle(async (_req, res) => {
  const config = await s3Service.getS3ConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/s3', can('canEdit'), handle(async (req, res) => {
  const config = await s3Service.saveS3Config(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: s3Service.SETTING_KEY,
    description: `Updated Amazon S3 configuration (bucket=${config.bucket || 'unset'}, region=${config.region}, enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/s3/test', can('canEdit'), handle(async (req, res) => {
  const result = await s3Service.testS3Connection({ requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: s3Service.SETTING_KEY,
    description: 'Tested Amazon S3 connection (HeadBucket, PutObject, GetObject, DeleteObject) successfully',
  });
  return res.json(result);
}));
router.post('/integrations/s3/upload', can('canEdit'), (req, res, next) => {
  s3UploadSingle(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return next(badRequest('File can be at most 25 MB.'));
    if (err) return next(badRequest(err.message || 'Invalid file upload.'));
    if (!req.file) return next(badRequest('Choose a file to upload.'));
    return next();
  });
}, handle(async (req, res) => {
  const moduleName = req.body?.module || req.query?.module || 'uploads';
  const access = req.body?.access || req.query?.access || 'public';
  const file = await s3Service.uploadFile({
    buffer: req.file.buffer,
    fileName: req.file.originalname,
    contentType: req.file.mimetype,
    module: moduleName,
    access,
    requestId: req.requestId,
  });
  await recordCrmAudit({
    req,
    action: 'CREATE',
    module: 'Settings:Integrations',
    entityType: 'S3Object',
    entityId: file.key,
    description: `Uploaded S3 file "${file.fileName}" (${file.isPrivate ? 'private' : 'public'}, ${file.size} bytes)`,
  });
  return res.status(201).json({ success: true, file });
}));
router.get('/integrations/s3/metadata', can('canView'), handle(async (req, res) => {
  const metadata = await s3Service.getObjectMetadata(req.query.key, { requestId: req.requestId });
  return res.json({ success: true, metadata });
}));
router.get('/integrations/s3/signed-url', can('canView'), handle(async (req, res) => {
  const result = await s3Service.getSignedDownloadUrl(req.query.key, req.query.expiresIn);
  return res.json({ success: true, ...result });
}));
router.delete('/integrations/s3/object', can('canEdit'), handle(async (req, res) => {
  const key = req.query.key || req.body?.key;
  const result = await s3Service.deleteFile(key, { requestId: req.requestId });
  await recordCrmAudit({
    req,
    action: 'DELETE',
    module: 'Settings:Integrations',
    entityType: 'S3Object',
    entityId: result.key,
    description: `Deleted S3 object "${result.key}"`,
  });
  return res.json({ success: true, ...result });
}));

// Dedicated Razorpay integration endpoints (Test & Live Mode, encrypted secrets, never returned raw)
router.get('/integrations/razorpay', can('canView'), handle(async (_req, res) => {
  const config = await razorpayService.getRazorpayConfigPublic();
  return res.json({ success: true, config });
}));
router.put('/integrations/razorpay', can('canEdit'), handle(async (req, res) => {
  const config = await razorpayService.saveRazorpayConfig(req.body || {});
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: razorpayService.SETTING_KEY,
    description: `Updated Razorpay configuration (env=${config.environment}, enabled=${config.enabled})`,
  });
  return res.json({ success: true, config });
}));
router.post('/integrations/razorpay/test', can('canEdit'), handle(async (req, res) => {
  const result = await razorpayService.testRazorpayConnection({ environment: req.body?.environment });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: razorpayService.SETTING_KEY,
    description: `Tested Razorpay ${result.environment} mode connection successfully`,
  });
  return res.json(result);
}));
router.get('/integrations/razorpay/transactions', can('canView'), handle(async (req, res) => {
  const razorpayPayments = require('../../orders/razorpayPayment.service');
  const data = await razorpayPayments.listPaymentsForCrm({
    environment: req.query.environment,
    status: req.query.status,
    source: req.query.source,
    limit: req.query.limit,
  });
  return res.json({ success: true, ...data });
}));

router.post('/integrations/razorpay/switch-environment', can('canEdit'), handle(async (req, res) => {
  const config = await razorpayService.switchRazorpayEnvironment({
    environment: req.body?.environment,
    confirmed: Boolean(req.body?.confirmed),
  });
  await recordCrmAudit({
    req,
    action: 'UPDATE',
    module: 'Settings:Integrations',
    entityType: 'CrmSetting',
    entityId: razorpayService.SETTING_KEY,
    description: `Switched Razorpay active environment to ${config.environment.toUpperCase()} MODE`,
  });
  return res.json({ success: true, config });
}));

router.get('/', can('canView'), handle(async (_req, res) => {
  const rows = await crm.crmSetting.findMany();
  const safe = rows.filter((r) => !PROTECTED_KEYS.has(r.key));
  return res.json({ settings: Object.fromEntries(safe.map((r) => [r.key, r.value])) });
}));
router.get('/:key', can('canView'), handle(async (req, res) => {
  const key = keyOf(req);
  if (PROTECTED_KEYS.has(key)) throw badRequest('Use the dedicated /settings/integrations/* endpoint for this configuration.');
  return res.json({ key, value: (await crm.crmSetting.findUnique({ where: { key } }))?.value || {} });
}));
router.put('/:key', can('canEdit'), handle(async (req, res) => {
  const key = keyOf(req);
  if (PROTECTED_KEYS.has(key)) throw badRequest('Use the dedicated /settings/integrations/* endpoint for this configuration.');
  const value = req.body?.value ?? req.body ?? {};
  const item = await crm.crmSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  await recordCrmAudit({ req, action: 'UPDATE', module: 'Settings', entityType: 'CrmSetting', entityId: key, description: `Updated setting ${key}` });
  return res.json({ item });
}));

module.exports = router;
