import { join } from 'node:path';
import { prepareAccounts } from './accounts.js';
import { createApp, listen } from './app.js';
import { config, ROOT } from './config.js';
import { createStore } from './store.js';

console.log('Preparing testnet accounts...');
const accounts = await prepareAccounts();
const app = createApp({ ...accounts, store: createStore(join(ROOT, 'data', 'invoices.json')) });
const url = await listen(app, config.port, config.host);
console.log(`\nPayGate is running: ${url}`);
