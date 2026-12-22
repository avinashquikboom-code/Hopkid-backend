const crypto = require('crypto');
const env = require('../../config/env');

const key = crypto.hkdfSync('sha256', env.settingsEncryptionKey, 'hopkid', 'admin-settings', 32);
const KEY = Buffer.from(key);

/** AES-256-GCM. Output: base64(iv).base64(tag).base64(ciphertext) */
const encrypt = (text) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
};

/** Returns null when the value can't be read, for example after the key changed. */
const decrypt = (box) => {
  if (!box) return null;
  try {
    const [iv, tag, data] = String(box).split('.').map((s) => Buffer.from(s, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
};

/** What the admin sees instead of a saved secret. */
const mask = (box) => {
  const value = decrypt(box);
  return value ? `••••${value.length > 8 ? value.slice(-4) : ''}` : null;
};

module.exports = { encrypt, decrypt, mask };
