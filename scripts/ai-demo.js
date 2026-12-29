// A Claude model decides what to buy to reach a goal, within a fixed budget.
// Usage: npm run demo:ai [-- "your goal"]   (needs Claude credentials, see README)
import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { createWebhook } from '../examples/webhook.js';
import { prepareAccounts } from '../src/accounts.js';
import { runAgent } from '../src/ai-agent.js';
import { createApp, listen } from '../src/app.js';
import { createBuyer } from '../src/buyer.js';
import { explorerTx } from '../src/config.js';
import { createStore } from '../src/store.js';
import { webhookWorkflow, workflows } from '../src/workflows.js';

const budgetXlm = '3';

console.log('> Prepare testnet accounts');
const { seller, buyer: wallet } = await prepareAccounts();

// Two unrelated services are for sale, so the model has a real choice to make.
const token = randomUUID();
const webhook = createWebhook(token);
const webhookUrl = await listen(webhook, 0, '127.0.0.1');
const app = createApp({
  seller,
  store: createStore(),
  workflows: {
    'account-report': workflows['account-report'],
    'text-analysis': webhookWorkflow({
      url: webhookUrl, token, description: 'Word count, reading time and keywords of a text',
    }),
  },
});
const baseUrl = await listen(app, 0, '127.0.0.1');

const goal = process.argv[2]
  || `Is it safe to send a large payment to ${seller.publicKey()}? Tell me the main risk in its setup.`;

const log = {
  list: (services) => console.log(`\n> Model looks at the market\n${services.map((s) => `- ${s.name}: ${s.description}`).join('\n')}`),
  decision: ({ service, input, reason }) => console.log(`\n> Model decides to buy ${service}\ninput   ${input}\nreason  ${reason}`),
  purchase: ({ amount, txHash }) => console.log(`paid    ${amount} XLM, receipt verified\ntx hash ${txHash}\n${explorerTx(txHash)}`),
  refused: (message) => console.log(`refused ${message}`),
};

try {
  console.log(`\n> Goal (budget ${budgetXlm} XLM)\n${goal}`);
  const answer = await runAgent({
    goal,
    budgetXlm,
    buyer: createBuyer({ baseUrl, secret: wallet.secret(), budgetXlm }),
    onEvent: (type, data) => log[type](data),
  });
  console.log(`\n> Answer\n${answer}`);
} catch (err) {
  process.exitCode = 1;
  const noCredentials = err instanceof Anthropic.AuthenticationError
    || (err instanceof Anthropic.AnthropicError && !(err instanceof Anthropic.APIError));
  if (noCredentials) {
    console.error('\nThis demo needs a Claude API key. Set ANTHROPIC_API_KEY in .env and try again.');
    console.error('The other demos need no key: npm start, npm run demo, npm run demo:webhook');
  } else {
    console.error(`\nAgent failed: ${err.message}`);
  }
} finally {
  for (const server of [app, webhook]) {
    server.close();
    server.closeAllConnections();
  }
}
