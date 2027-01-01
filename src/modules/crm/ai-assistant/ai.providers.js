/**
 * Provider adapters for HopKid AI. Each adapter turns one normalized chat turn into a provider
 * request and returns { text, toolCalls: [{ id, name, args }] }.
 *
 * Normalized messages:
 *   { role: 'user', content }
 *   { role: 'assistant', content, toolCalls? }
 *   { role: 'tool', toolCallId, name, content }   (content is a JSON string)
 *
 * Keys come from server environment variables only. They are never sent to the browser.
 */
const TIMEOUT_MS = 25_000;

const PROVIDERS = ['OPENAI', 'GEMINI', 'ANTHROPIC'];

function readProviderConfig(env = process.env) {
  const clean = (value) => String(value || '').trim();
  return {
    OPENAI: { apiKey: clean(env.OPENAI_API_KEY), model: clean(env.OPENAI_MODEL) || 'gpt-6.1-terra' },
    GEMINI: { apiKey: clean(env.GEMINI_API_KEY), model: clean(env.GEMINI_MODEL) || 'gemini-3.6-flash' },
    ANTHROPIC: {
      apiKey: clean(env.ANTHROPIC_API_KEY),
      model: clean(env.ANTHROPIC_MODEL) || 'claude-sonnet-5-6',
      maxTokens: Number(env.ANTHROPIC_MAX_TOKENS) || 1024,
    },
  };
}

/** Public status only: whether each provider has a key, never the key itself. */
function providerStatus(config, sources = {}) {
  return Object.fromEntries(PROVIDERS.map((name) => [name, { configured: Boolean(config[name]?.apiKey), model: config[name]?.model, source: sources[name] || 'NONE' }]));
}

/** Providers with a key, primary first, then the rest in a fixed order. */
function providerOrder(config, primary) {
  const first = PROVIDERS.includes(primary) ? primary : 'OPENAI';
  return [first, ...PROVIDERS.filter((p) => p !== first)].filter((p) => config[p]?.apiKey);
}

async function postJson(url, headers, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`Provider returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

// ---- OpenAI -----------------------------------------------------------------------------------

function toOpenAi(system, messages) {
  return [
    { role: 'system', content: system },
    ...messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } })),
        };
      }
      return { role: m.role, content: m.content };
    }),
  ];
}

async function openAi({ apiKey, model }, { system, messages, tools }) {
  const data = await postJson('https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${apiKey}` }, {
    model,
    messages: toOpenAi(system, messages),
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
  });
  const message = data?.choices?.[0]?.message || {};
  return {
    text: String(message.content || '').trim(),
    toolCalls: (message.tool_calls || []).map((c) => ({ id: c.id, name: c.function?.name, args: safeJson(c.function?.arguments) })),
  };
}

// ---- Gemini -----------------------------------------------------------------------------------

function toGemini(messages) {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'user', parts: [{ functionResponse: { name: m.name, response: { result: safeJson(m.content) } } }] };
    }
    if (m.role === 'assistant') {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      for (const c of m.toolCalls || []) parts.push({ functionCall: { name: c.name, args: c.args || {} } });
      return { role: 'model', parts: parts.length ? parts : [{ text: '' }] };
    }
    return { role: 'user', parts: [{ text: m.content }] };
  });
}

async function gemini({ apiKey, model }, { system, messages, tools }) {
  const data = await postJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': apiKey },
    {
      systemInstruction: { parts: [{ text: system }] },
      contents: toGemini(messages),
      tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }],
    },
  );
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return {
    text: parts.filter((p) => p.text).map((p) => p.text).join('').trim(),
    toolCalls: parts.filter((p) => p.functionCall).map((p, i) => ({ id: `gemini-${i}`, name: p.functionCall.name, args: p.functionCall.args || {} })),
  };
}

// ---- Anthropic --------------------------------------------------------------------------------

function toAnthropic(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
      const last = out[out.length - 1];
      if (last?.role === 'user' && Array.isArray(last.content) && last.content[0]?.type === 'tool_result') last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    } else if (m.role === 'assistant' && m.toolCalls?.length) {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args || {} });
      out.push({ role: 'assistant', content: blocks });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

async function anthropic({ apiKey, model, maxTokens }, { system, messages, tools }) {
  const data = await postJson('https://api.anthropic.com/v1/messages', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, {
    model,
    max_tokens: maxTokens,
    system,
    messages: toAnthropic(messages),
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
  });
  const blocks = data?.content || [];
  return {
    text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join('').trim(),
    toolCalls: blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input || {} })),
  };
}

function safeJson(value) {
  if (value && typeof value === 'object') return value;
  try {
    return JSON.parse(value || '{}');
  } catch {
    return {};
  }
}

const ADAPTERS = { OPENAI: openAi, GEMINI: gemini, ANTHROPIC: anthropic };

/**
 * Checks a key with a free "list models" call, so nothing is generated and nothing is billed.
 * Returns { verified, error, message }.
 */
async function verifyAiKey(name, { apiKey }) {
  const label = { OPENAI: 'OpenAI', GEMINI: 'Google Gemini', ANTHROPIC: 'Anthropic Claude' }[name];
  if (!apiKey) return { verified: false, error: true, message: `Enter the ${label} API key first.` };
  const requests = {
    OPENAI: ['https://api.openai.com/v1/models', { authorization: `Bearer ${apiKey}` }],
    GEMINI: ['https://generativelanguage.googleapis.com/v1beta/models', { 'x-goog-api-key': apiKey }],
    ANTHROPIC: ['https://api.anthropic.com/v1/models', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }],
  };
  const [url, headers] = requests[name];
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (response.ok) return { verified: true, error: false, message: `${label} accepted the key.` };
    const reason = response.status === 401 || response.status === 403 ? 'rejected the key' : `answered HTTP ${response.status}`;
    return { verified: false, error: true, message: `${label} ${reason}.` };
  } catch {
    return { verified: false, error: true, message: `Could not reach ${label} from the server.` };
  }
}

module.exports = { verifyAiKey, PROVIDERS, readProviderConfig, providerStatus, providerOrder, ADAPTERS, toGemini, toAnthropic, toOpenAi };
