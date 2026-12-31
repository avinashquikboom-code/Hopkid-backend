/** HopKid AI for the ecommerce admin panel. Read-only: it answers questions and summarises, and proposes nothing. */
const express = require('express');
const { handle, ok } = require('../../../common/http/respond');
const { can } = require('../../auth/authenticate');
const { READ_TOOLS } = require('../../crm/ai-assistant/ai.tools');
const providers = require('../../crm/ai-assistant/ai.providers');
const { chat, SYSTEM_PROMPT } = require('../../crm/ai-assistant/ai.service');

const router = express.Router();

/** The ecommerce admin permission each read tool needs. */
const NEEDS = {
  get_sales_summary: 'dashboard.view',
  get_online_order_summary: 'dashboard.view',
  get_low_stock: 'inventory.view',
  search_products: 'inventory.view',
  get_customer_summary: 'customers.view',
};

const ECOM_PROMPT = SYSTEM_PROMPT
  .replace('You may propose adding a product or a category with the propose_* tools. A proposal is not saved until the user confirms it, so say that when you propose one.', 'In this panel you are read-only. Do not offer to add or change anything.')
  .replace('You are HopKid AI, the assistant inside the HopKid CRM admin panel.', 'You are HopKid AI, the assistant inside the HopKid ecommerce admin panel.');

const tools = (admin) => READ_TOOLS.filter((tool) => NEEDS[tool.name] && can(admin, NEEDS[tool.name]));
const config = () => providers.readProviderConfig(process.env);
const primary = () => String(process.env.HOPKID_AI_PRIMARY_PROVIDER || 'OPENAI').toUpperCase();

router.get('/status', handle(async (req, res) => {
  const cfg = config();
  return ok(res, {
    name: 'HopKid AI',
    primaryProvider: primary(),
    providers: providers.providerStatus(cfg),
    available: providers.providerOrder(cfg, primary()).length > 0,
    tools: tools(req.admin).map((t) => t.name),
  });
}));

router.post('/chat', handle(async (req, res) => {
  const cfg = config();
  const order = providers.providerOrder(cfg, String(req.body?.provider || primary()).toUpperCase());
  const adapters = Object.fromEntries(order.map((name) => [name, (turn) => providers.ADAPTERS[name](cfg[name], turn)]));
  const result = await chat({
    message: req.body?.message,
    history: req.body?.history,
    order,
    adapters,
    tools: tools(req.admin),
    systemPrompt: ECOM_PROMPT,
    context: { admin: req.admin },
    logger: console,
  });
  return ok(res, { answer: result.answer, provider: result.provider, proposals: [] });
}));

module.exports = router;
