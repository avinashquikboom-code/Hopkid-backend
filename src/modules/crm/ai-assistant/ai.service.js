/**
 * The HopKid AI chat loop. It asks a provider, runs the tools the provider calls, and repeats
 * until the provider answers in text. Tools and the provider are injected, so this file has no
 * database or network dependency of its own.
 */
const { ApiError } = require('../../../common/http/errors');

const MAX_TOOL_ROUNDS = 6;
const MAX_HISTORY = 12;
const MAX_MESSAGE = 2000;

const SYSTEM_PROMPT = [
  'You are HopKid AI, the assistant inside the HopKid CRM admin panel.',
  'Use the tools to read real data before you state any number, count, customer or product. Never invent figures.',
  'You may analyse data and write summaries: sales, orders, stock, customers.',
  'You may propose adding a product or a category with the propose_* tools. A proposal is not saved until the user confirms it, so say that when you propose one.',
  'You cannot delete, cancel, refund, edit or archive any record. If asked, say that the change must be made by a staff member in the panel.',
  'Answer in short plain sentences. Use Indian rupee amounts as given by the data.',
].join('\n');

function normalizeHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((item) => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')
    .slice(-MAX_HISTORY)
    .map((item) => ({ role: item.role, content: item.content.slice(0, MAX_MESSAGE) }));
}

/**
 * @param {object} deps
 * @param {Array<string>} deps.order       provider names to try, in order
 * @param {object} deps.adapters           name -> async ({ system, messages, tools }) => { text, toolCalls }
 * @param {Array} deps.tools               [{ name, description, parameters, run(args, ctx) }]
 * @param {object} [deps.logger]
 */
async function chat({ message, history, order, adapters, tools, context = {}, systemPrompt = SYSTEM_PROMPT, logger = console }) {
  const question = String(message || '').trim().slice(0, MAX_MESSAGE);
  if (!question) throw new ApiError(400, 'Type a question first.');
  if (!order.length) {
    throw new ApiError(503, 'No AI provider key is saved. Add one under Settings > Integrations > AI Services.', { code: 'AI_NOT_CONFIGURED' });
  }

  const toolByName = new Map(tools.map((t) => [t.name, t]));
  const declarations = tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
  const proposals = [];
  const errors = [];

  for (const provider of order) {
    const adapter = adapters[provider];
    if (!adapter) continue;
    const messages = [...normalizeHistory(history), { role: 'user', content: question }];
    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const turn = await adapter({ system: systemPrompt, messages, tools: declarations });
        if (!turn.toolCalls.length) {
          if (!turn.text) throw new Error('Empty answer');
          return { answer: turn.text, provider, proposals };
        }
        messages.push({ role: 'assistant', content: turn.text, toolCalls: turn.toolCalls });
        for (const call of turn.toolCalls) {
          const tool = toolByName.get(call.name);
          let result;
          try {
            if (!tool) throw new Error(`Unknown tool ${call.name}`);
            result = await tool.run(call.args || {}, context);
            if (tool.proposal) proposals.push({ type: tool.proposal, payload: result.payload, summary: result.summary });
            result = result.result ?? result;
          } catch (error) {
            result = { error: error.message || 'Tool failed' };
          }
          messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify(result).slice(0, 20000) });
        }
      }
      throw new Error('Too many tool steps');
    } catch (error) {
      logger.warn?.(`[HopKid AI] ${provider} failed: ${error.message}`);
      errors.push(`${provider}: ${error.message}`);
    }
  }
  throw new ApiError(502, `The AI provider did not answer (${errors.join('; ')}). Check the API key and model in Settings > Integrations > AI Services.`, { code: 'AI_PROVIDER_FAILED' });
}

module.exports = { chat, normalizeHistory, SYSTEM_PROMPT, MAX_MESSAGE };
