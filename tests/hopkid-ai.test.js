const test = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../src/modules/crm/ai-assistant/ai.providers');
const { chat, normalizeHistory } = require('../src/modules/crm/ai-assistant/ai.service');

test('provider order puts the primary first and skips providers without a key', () => {
  const cfg = providers.readProviderConfig({ OPENAI_API_KEY: '', GEMINI_API_KEY: ' g-key ', ANTHROPIC_API_KEY: 'a-key' });
  assert.deepEqual(providers.providerOrder(cfg, 'ANTHROPIC'), ['ANTHROPIC', 'GEMINI']);
  assert.deepEqual(providers.providerOrder(cfg, 'OPENAI'), ['GEMINI', 'ANTHROPIC']);
  assert.deepEqual(providers.providerOrder(readNone(), 'OPENAI'), []);
});

test('provider status reports configured flags and never the key', () => {
  const status = providers.providerStatus(providers.readProviderConfig({ OPENAI_API_KEY: 'secret-value' }));
  assert.equal(status.OPENAI.configured, true);
  assert.equal(status.GEMINI.configured, false);
  assert.ok(!JSON.stringify(status).includes('secret-value'));
});

test('anthropic adapter groups tool results into one user turn', () => {
  const out = providers.toAnthropic([
    { role: 'user', content: 'q' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'x', args: {} }, { id: 'b', name: 'y', args: {} }] },
    { role: 'tool', toolCallId: 'a', name: 'x', content: '{}' },
    { role: 'tool', toolCallId: 'b', name: 'y', content: '{}' },
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[2].role, 'user');
  assert.equal(out[2].content.length, 2);
});

test('chat runs read tools, collects a proposal and answers in text', async () => {
  const seen = [];
  const adapters = {
    OPENAI: async ({ messages, tools }) => {
      seen.push(tools.map((t) => t.name));
      const last = messages[messages.length - 1];
      if (last.role === 'user') return { text: '', toolCalls: [{ id: '1', name: 'get_sales_summary', args: {} }] };
      if (last.role === 'tool' && last.name === 'get_sales_summary') return { text: '', toolCalls: [{ id: '2', name: 'propose_create_category', args: { name: 'Frocks' } }] };
      return { text: 'Sales were 100. I proposed the category.', toolCalls: [] };
    },
  };
  const tools = [
    { name: 'get_sales_summary', description: 'd', parameters: {}, run: async () => ({ total_sales: 100 }) },
    {
      name: 'propose_create_category', description: 'd', parameters: {}, proposal: 'create_category',
      run: async (args) => ({ payload: { name: args.name }, summary: `Add ${args.name}`, result: { status: 'proposed' } }),
    },
  ];
  const out = await chat({ message: 'summary?', history: [], order: ['OPENAI'], adapters, tools });
  assert.equal(out.answer, 'Sales were 100. I proposed the category.');
  assert.equal(out.provider, 'OPENAI');
  assert.deepEqual(out.proposals, [{ type: 'create_category', payload: { name: 'Frocks' }, summary: 'Add Frocks' }]);
  assert.ok(seen[0].includes('get_sales_summary'));
});

test('chat falls back to the next provider when one fails', async () => {
  const adapters = {
    OPENAI: async () => { throw new Error('down'); },
    GEMINI: async () => ({ text: 'from gemini', toolCalls: [] }),
  };
  const out = await chat({ message: 'hi', order: ['OPENAI', 'GEMINI'], adapters, tools: [], logger: { warn() {} } });
  assert.equal(out.provider, 'GEMINI');
});

test('chat reports an error when no provider is configured', async () => {
  await assert.rejects(chat({ message: 'hi', order: [], adapters: {}, tools: [] }), (err) => err.status === 503);
});

test('a tool error is returned to the model, not thrown', async () => {
  let calls = 0;
  const adapters = {
    OPENAI: async ({ messages }) => {
      calls += 1;
      if (calls === 1) return { text: '', toolCalls: [{ id: 'x', name: 'missing_tool', args: {} }] };
      assert.match(messages[messages.length - 1].content, /Unknown tool/);
      return { text: 'ok', toolCalls: [] };
    },
  };
  const out = await chat({ message: 'hi', order: ['OPENAI'], adapters, tools: [] });
  assert.equal(out.answer, 'ok');
});

test('history is trimmed and only user or assistant turns are kept', () => {
  const history = [{ role: 'system', content: 'x' }, { role: 'user', content: 'a'.repeat(3000) }];
  const out = normalizeHistory(history);
  assert.equal(out.length, 1);
  assert.equal(out[0].content.length, 2000);
});

function readNone() {
  return providers.readProviderConfig({});
}
