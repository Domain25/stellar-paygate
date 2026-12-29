// End-to-end demo: a scripted buyer meets the paywall, pays on testnet and gets its result.
// Usage: npm run demo [-- <input> <workflow>]
import { prepareAccounts } from '../src/accounts.js';
import { createApp, listen } from '../src/app.js';
import { createBuyer } from '../src/buyer.js';
import { config, explorerTx } from '../src/config.js';
import { createStore } from '../src/store.js';

const budgetXlm = '5';
const step = (title) => console.log(`\n> ${title}`);

step('Prepare testnet accounts');
const { seller, buyer: wallet } = await prepareAccounts();
const app = createApp({ seller, store: createStore() });
const baseUrl = await listen(app, 0, '127.0.0.1');
const buyer = createBuyer({ baseUrl, secret: wallet.secret(), budgetXlm });

try {
  const [input = seller.publicKey(), workflow = 'account-report'] = process.argv.slice(2);
  const task = { workflow, input };

  step('Agent requests a task without paying');
  const payment = await buyer.quote(task);
  console.log(`HTTP 402: pay ${payment.amount} XLM\nmemo ${payment.memo}`);
  console.log('Agent recomputed the memo: it commits to this exact task');

  step(`Agent pays on Stellar testnet (budget ${budgetXlm} XLM)`);
  const txHash = await buyer.payQuote(payment);
  console.log(`tx hash  ${txHash}\nexplorer ${explorerTx(txHash)}`);

  step('Agent redeems the hash; the gate verifies it on-chain and runs the workflow');
  const { result, receipt } = await buyer.redeem(payment, txHash);
  console.log(JSON.stringify(result, null, 2));
  console.log(`Receipt signature is valid, signed by ${receipt.signer}`);

  step('Agent tries to reuse the same payment for a second task');
  const replay = await buyer.redeem(await buyer.quote(task), txHash).then(() => null, (err) => err);
  if (!replay) throw new Error('Replay was not rejected');
  console.log(`Rejected: ${replay.message}`);

  console.log(`\nDone. ${config.horizonUrl}/transactions/${txHash}`);
} finally {
  app.close();
  app.closeAllConnections();
}
