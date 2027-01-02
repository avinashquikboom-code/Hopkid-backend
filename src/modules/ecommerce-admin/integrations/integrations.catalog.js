const { PROVIDER: GOOGLE_SIGN_IN, CLIENT_ID } = require('../../auth/google.service');

/** Services that can be connected on the Integrations page. Payment and courier keys are under Store Settings. */
const text = (key, label, placeholder) => ({ key, label, type: 'text', required: true, secret: false, placeholder });
const secret = (key, label) => ({ key, label, type: 'password', required: true, secret: true });

const CATEGORIES = [
  { id: 'SIGN_IN', label: 'Sign-in' },
  { id: 'NOTIFICATIONS', label: 'Notifications' },
  { id: 'ANALYTICS', label: 'Analytics' },
  { id: 'SOCIAL_MARKETING', label: 'Social & Marketing' },
  { id: 'CLOUD_STORAGE', label: 'Cloud Storage' },
  { id: 'AI_SERVICES', label: 'AI Services' },
];

/**
 * `idPattern` marks services that only need a public id, which can be checked by its form. With
 * `checkOnSave` a wrong id is refused at once. `help` are the steps shown above the form.
 */
const PROVIDERS = [
  {
    provider: GOOGLE_SIGN_IN, category: 'SIGN_IN', displayName: 'Google Sign-In', description: 'Staff sign in with their Google account. One client ID for all panels. In use by the HRM.', supportsEnvironment: false,
    fields: [text('clientId', 'Client ID', '1234567890-abc123.apps.googleusercontent.com')], idPattern: ['clientId', CLIENT_ID], checkOnSave: true,
    help: [
      'In Google Cloud Console, open APIs & Services, then Credentials.',
      'Create an OAuth client ID of the type "Web application".',
      'Under "Authorized JavaScript origins", add the address of each panel that shows the button, such as the HRM. A redirect address is not needed.',
      'Paste the client ID here. The client secret is not needed, so never paste it.',
    ],
  },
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
  {
    provider: 'openai', category: 'AI_SERVICES', displayName: 'OpenAI', description: 'HopKid AI chat in the admin panels.', supportsEnvironment: false,
    fields: [secret('apiKey', 'API key'), { key: 'model', label: 'Model (optional)', type: 'select', required: false, secret: false, options: [{value: "", label: "Server default (recommended)"}, {value: "gpt-6.3-astra", label: "gpt-6.3-astra"}, {value: "gpt-6.2-sol", label: "gpt-6.2-sol"}, {value: "gpt-6.1-terra", label: "gpt-6.1-terra"}, {value: "gpt-6-luna", label: "gpt-6-luna"}] }, { key: 'isDefault', label: 'Use as the default AI provider', type: 'select', required: false, secret: false, options: [{ value: 'false', label: 'No' }, { value: 'true', label: 'Yes' }] }],
  },
  {
    provider: 'gemini', category: 'AI_SERVICES', displayName: 'Google Gemini', description: 'HopKid AI chat in the admin panels.', supportsEnvironment: false,
    fields: [secret('apiKey', 'API key'), { key: 'model', label: 'Model (optional)', type: 'select', required: false, secret: false, options: [{value: "", label: "Server default (recommended)"}, {value: "gemini-4-argon", label: "gemini-4-argon"}, {value: "gemini-3.8-flash", label: "gemini-3.8-flash"}, {value: "gemini-3.6-flash", label: "gemini-3.6-flash"}, {value: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite"}, {value: "gemini-3.1-flash-lite", label: "gemini-3.1-flash-lite"}, {value: "gemini-3.1-pro-preview", label: "gemini-3.1-pro-preview"}, {value: "gemini-3-flash-preview", label: "gemini-3-flash-preview"}] }, { key: 'isDefault', label: 'Use as the default AI provider', type: 'select', required: false, secret: false, options: [{ value: 'false', label: 'No' }, { value: 'true', label: 'Yes' }] }],
  },
  {
    provider: 'anthropic', category: 'AI_SERVICES', displayName: 'Anthropic Claude', description: 'HopKid AI chat in the admin panels.', supportsEnvironment: false,
    fields: [secret('apiKey', 'API key'), { key: 'model', label: 'Model (optional)', type: 'select', required: false, secret: false, options: [{value: "", label: "Server default (recommended)"}, {value: "claude-opus-5-6", label: "claude-opus-5-6"}, {value: "claude-sonnet-5-6", label: "claude-sonnet-5-6"}, {value: "claude-haiku-5-5", label: "claude-haiku-5-5"}] }, { key: 'isDefault', label: 'Use as the default AI provider', type: 'select', required: false, secret: false, options: [{ value: 'false', label: 'No' }, { value: 'true', label: 'Yes' }] }],
  },
];

module.exports = { CATEGORIES, PROVIDERS };
