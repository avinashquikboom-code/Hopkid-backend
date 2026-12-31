const test = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../src/modules/crm/ai-assistant/ai.providers');
const { chat } = require('../src/modules/crm/ai-assistant/ai.service');

/** Replaces fetch for one test. `handler(url, init)` returns { status, body }. */
function withFetch(handler, fn) {
  const real = global.fetch;
  const calls = [];
  global.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), headers: init.headers, body });
    const { status = 200, body: out } = handler(String(url), { headers: init.headers, body });
    return { ok: status >= 200 && status < 300, status, json: async () => out };
  };
  return Promise.resolve(fn(calls)).finally(() => { global.fetch = real; });
}

const TOOL = { name: 'get_sales_summary', description: 'd', parameters: { type: 'object', properties: {} }, run: async () => ({ total_sales: 500 }) };

test('OpenAI: sends the key, system prompt and tools, and reads the answer', () => withFetch(
  () => ({ body: { choices: [{ message: { content: 'Sales are 500.' } }] } }),
  async (calls) => {
    const out = await providers.ADAPTERS.OPENAI({ apiKey: 'sk-test', model: 'gpt-4o-mini' }, { system: 'SYS', messages: [{ role: 'user', content: 'q' }], tools: [TOOL] });
    assert.equal(out.text, 'Sales are 500.');
    assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(calls[0].headers.authorization, 'Bearer sk-test');
    assert.equal(calls[0].body.model, 'gpt-4o-mini');
    assert.equal(calls[0].body.messages[0].role, 'system');
    assert.equal(calls[0].body.tools[0].function.name, 'get_sales_summary');
  },
));

test('Gemini: sends the key header, system instruction and tools, and reads text', () => withFetch(
  () => ({ body: { candidates: [{ content: { parts: [{ text: 'Sales ' }, { text: 'are 500.' }] } }] } }),
  async (calls) => {
    const out = await providers.ADAPTERS.GEMINI({ apiKey: 'g-test', model: 'gemini-2.5-flash' }, { system: 'SYS', messages: [{ role: 'user', content: 'q' }], tools: [TOOL] });
    assert.equal(out.text, 'Sales are 500.');
    assert.match(calls[0].url, /models\/gemini-2\.5-flash:generateContent$/);
    assert.equal(calls[0].headers['x-goog-api-key'], 'g-test');
    assert.equal(calls[0].body.tools[0].functionDeclarations[0].name, 'get_sales_summary');
    assert.equal(calls[0].body.systemInstruction.parts[0].text, 'SYS');
  },
));

test('Anthropic: sends x-api-key and version headers, and reads text blocks', () => withFetch(
  () => ({ body: { content: [{ type: 'text', text: 'Sales are 500.' }] } }),
  async (calls) => {
    const out = await providers.ADAPTERS.ANTHROPIC({ apiKey: 'a-test', model: 'claude-sonnet-5-6', maxTokens: 1024 }, { system: 'SYS', messages: [{ role: 'user', content: 'q' }], tools: [TOOL] });
    assert.equal(out.text, 'Sales are 500.');
    assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
    assert.equal(calls[0].headers['x-api-key'], 'a-test');
    assert.equal(calls[0].headers['anthropic-version'], '2023-06-01');
    assert.equal(calls[0].body.system, 'SYS');
    assert.equal(calls[0].body.tools[0].input_schema.type, 'object');
  },
));

test('each provider completes a tool round trip through chat()', async () => {
  const handlers = {
    'api.openai.com': (body) => (body.messages.some((m) => m.role === 'tool')
      ? { body: { choices: [{ message: { content: 'OpenAI: 500' } }] } }
      : { body: { choices: [{ message: { content: '', tool_calls: [{ id: 'c1', function: { name: 'get_sales_summary', arguments: '{}' } }] } }] } }),
    'generativelanguage.googleapis.com': (body) => (body.contents.some((c) => c.parts.some((p) => p.functionResponse))
      ? { body: { candidates: [{ content: { parts: [{ text: 'Gemini: 500' }] } }] } }
      : { body: { candidates: [{ content: { parts: [{ functionCall: { name: 'get_sales_summary', args: {} } }] } }] } }),
    'api.anthropic.com': (body) => (body.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'))
      ? { body: { content: [{ type: 'text', text: 'Claude: 500' }] } }
      : { body: { content: [{ type: 'tool_use', id: 't1', name: 'get_sales_summary', input: {} }] } }),
  };
  const cfg = providers.readProviderConfig({ OPENAI_API_KEY: 'o', GEMINI_API_KEY: 'g', ANTHROPIC_API_KEY: 'a' });
  for (const name of ['OPENAI', 'GEMINI', 'ANTHROPIC']) {
    await withFetch((url, init) => handlers[new URL(url).hostname](init.body), async () => {
      const out = await chat({ message: 'sales?', order: [name], adapters: { [name]: (turn) => providers.ADAPTERS[name](cfg[name], turn) }, tools: [TOOL] });
      assert.equal(out.provider, name);
      assert.match(out.answer, /500/);
      assert.ok(out.answer.startsWith({ OPENAI: 'OpenAI', GEMINI: 'Gemini', ANTHROPIC: 'Claude' }[name]));
    });
  }
});

test('verifyAiKey accepts a good key and reports a rejected one', async () => {
  await withFetch(() => ({ status: 200, body: {} }), async (calls) => {
    const out = await providers.verifyAiKey('OPENAI', { apiKey: 'ok' });
    assert.equal(out.verified, true);
    assert.equal(calls[0].url, 'https://api.openai.com/v1/models');
  });
  await withFetch(() => ({ status: 401, body: {} }), async () => {
    const out = await providers.verifyAiKey('GEMINI', { apiKey: 'bad' });
    assert.equal(out.verified, false);
    assert.match(out.message, /rejected the key/);
  });
  const empty = await providers.verifyAiKey('ANTHROPIC', { apiKey: '' });
  assert.equal(empty.verified, false);
});
