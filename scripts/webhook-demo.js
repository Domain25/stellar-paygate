// Puts PayGate in front of a separate HTTP service, then runs the buyer agent against it.
// Usage: npm run demo:webhook [-- "text to analyze"]
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createWebhook } from '../examples/webhook.js';
import { listen } from '../src/app.js';

const input = process.argv[2]
  || 'Agents pay for each task. Each payment names one task, so agents never need an account.';
const token = randomUUID();
const webhook = createWebhook(token);
const url = await listen(webhook, 0, '127.0.0.1');

console.log(`> Call the service directly, without paying\n${url}`);
const direct = await fetch(url, { method: 'POST', body: JSON.stringify({ input }) });
console.log(`HTTP ${direct.status}`);
if (direct.status !== 401) throw new Error('The service should refuse direct calls');

console.log('\n> Now buy the same service through PayGate');
const agent = spawn(
  process.execPath,
  [fileURLToPath(new URL('./agent-demo.js', import.meta.url)), input, 'webhook'],
  { stdio: 'inherit', env: { ...process.env, WORKFLOW_WEBHOOK_URL: url, WORKFLOW_WEBHOOK_TOKEN: token } },
);
const [code] = await once(agent, 'exit');
webhook.close();
webhook.closeAllConnections();
process.exitCode = code ?? 1;
