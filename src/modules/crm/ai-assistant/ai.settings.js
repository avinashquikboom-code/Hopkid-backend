/**
 * Where the AI keys come from. The admin panel saves them, encrypted, in the Integrations table
 * (provider codes openai, gemini, anthropic). Environment variables are the fallback, so a
 * server can still be set up without the admin page.
 */
const { main } = require('../../../database');
const { decrypt } = require('../../../common/security/secretBox');
const { PROVIDERS, readProviderConfig } = require('./ai.providers');

const CODE = { openai: 'OPENAI', gemini: 'GEMINI', anthropic: 'ANTHROPIC' };

function safeDecrypt(box) {
  if (!box) return '';
  try {
    return String(decrypt(box) || '').trim();
  } catch {
    return '';
  }
}

/**
 * Pure: merges saved rows with the environment. Exported for tests.
 * rows: [{ provider, isEnabled, secretsEnc, publicConfig }]
 */
function resolveAiConfig(rows, env = process.env, { readSecret = safeDecrypt } = {}) {
  const envConfig = readProviderConfig(env);
  const byName = {};
  const sources = {};
  for (const row of rows || []) {
    const name = CODE[row.provider];
    if (!name) continue;
    const saved = row.isEnabled ? readSecret(row.secretsEnc?.apiKey) : '';
    if (saved) {
      byName[name] = { apiKey: saved, model: String(row.publicConfig?.model || '').trim() || envConfig[name].model, maxTokens: envConfig[name].maxTokens };
      sources[name] = 'ADMIN';
    }
  }
  for (const name of PROVIDERS) {
    if (byName[name]) continue;
    if (envConfig[name].apiKey) {
      byName[name] = envConfig[name];
      sources[name] = 'ENV';
    }
  }
  const defaultRow = (rows || []).find((row) => CODE[row.provider] && row.isEnabled && row.publicConfig?.isDefault === 'true' && byName[CODE[row.provider]]);
  const primary = defaultRow ? CODE[defaultRow.provider] : String(env.HOPKID_AI_PRIMARY_PROVIDER || 'OPENAI').toUpperCase();
  return { config: Object.fromEntries(PROVIDERS.map((name) => [name, byName[name] || { apiKey: '', model: envConfig[name].model, maxTokens: envConfig[name].maxTokens }])), sources, primary };
}

/** Reads the saved AI keys and merges them with the environment. Called on every request. */
async function loadAiConfig(env = process.env) {
  const rows = await main.ecomIntegration.findMany({ where: { provider: { in: Object.keys(CODE) } } });
  return resolveAiConfig(rows, env);
}

module.exports = { resolveAiConfig, loadAiConfig, CODE };
