/** Services that can be connected on the Integrations page. Payment and courier keys are under Store Settings. */
const text = (key, label, placeholder) => ({ key, label, type: 'text', required: true, secret: false, placeholder });
const secret = (key, label) => ({ key, label, type: 'password', required: true, secret: true });

const CATEGORIES = [
  { id: 'NOTIFICATIONS', label: 'Notifications' },
  { id: 'ANALYTICS', label: 'Analytics' },
  { id: 'SOCIAL_MARKETING', label: 'Social & Marketing' },
  { id: 'CLOUD_STORAGE', label: 'Cloud Storage' },
];

/** `idPattern` marks services that only need a public id, which can be checked by its form. */
const PROVIDERS = [
  {
    provider: 'smtp', category: 'NOTIFICATIONS', displayName: 'Email (SMTP)', description: 'Mail server for order and marketing emails.', supportsEnvironment: false,
    fields: [text('host', 'Host', 'smtp.example.com'), { ...text('port', 'Port', '587'), type: 'number' }, text('username', 'User name'), secret('password', 'Password'), text('fromEmail', 'From address', 'hello@example.com')],
  },
  {
    provider: 'fcm', category: 'NOTIFICATIONS', displayName: 'Firebase Cloud Messaging', description: 'Push notifications for the mobile app.', supportsEnvironment: false,
    fields: [text('projectId', 'Project ID'), { ...secret('serviceAccountJson', 'Service account JSON'), type: 'textarea' }],
  },
  {
    provider: 'msg91', category: 'NOTIFICATIONS', displayName: 'MSG91 SMS', description: 'Text messages and one-time passwords.', supportsEnvironment: false,
    fields: [text('senderId', 'Sender ID'), secret('authKey', 'Auth key')],
  },
  {
    provider: 'google_analytics', category: 'ANALYTICS', displayName: 'Google Analytics 4', description: 'Visits and purchases on the website.', supportsEnvironment: false,
    fields: [text('measurementId', 'Measurement ID', 'G-XXXXXXXXXX')], idPattern: ['measurementId', /^G-[A-Z0-9]{6,12}$/i],
  },
  {
    provider: 'meta_pixel', category: 'SOCIAL_MARKETING', displayName: 'Meta Pixel', description: 'Measures Facebook and Instagram ads.', supportsEnvironment: false,
    fields: [text('pixelId', 'Pixel ID')], idPattern: ['pixelId', /^\d{10,20}$/],
  },
  {
    provider: 'aws_s3', category: 'CLOUD_STORAGE', displayName: 'Amazon S3', description: 'Storage bucket for uploaded files.', supportsEnvironment: true,
    fields: [text('bucket', 'Bucket'), text('region', 'Region', 'ap-south-1'), text('accessKeyId', 'Access key ID'), secret('secretAccessKey', 'Secret access key')],
  },
];

module.exports = { CATEGORIES, PROVIDERS };
