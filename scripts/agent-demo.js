// End-to-end demo: a buyer agent meets the paywall, pays on testnet and gets its result.
import { prepareAccounts } from '../src/accounts.js';
import { createApp, listen } from '../src/app.js';
import { config, explorerTx } from '../src/config.js';
import { sendPayment, taskHash, toStroops, verifyReceipt } from '../src/stellar.js';
import { createStore } from '../src/store.js';

const MAX_PRICE_XLM = '5'; // the agent's own spending limit
const step = (title) => console.log(`\n> ${title}`);
const assert = (ok, message) => { if (!ok) throw new Error(message); };

step('Prepare testnet accounts');
const { seller, buyer } = await prepareAccounts();
const app = createApp({ seller, store: createStore() });
const base = await listen(app, 0, '127.0.0.1');

const post = async (path, body) => {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

try {
  const [input = seller.publicKey(), workflow = 'account-report'] = process.argv.slice(2);
  const task = { workflow, input };

  step('Agent requests a task without paying');
  const quote = await post('/api/tasks', task);
  assert(quote.status === 402, `Expected HTTP 402, got ${quote.status}: ${quote.body.error}`);
  const { payment } = quote.body;
  console.log(`HTTP 402: pay ${payment.amount} XLM\nmemo ${payment.memo}`);

  step('Agent checks the quote before signing');
  assert(payment.memo === taskHash({ id: payment.id, ...task }), 'Memo does not commit to this task');
  assert(toStroops(payment.amount) <= toStroops(MAX_PRICE_XLM), 'Price is over the spending limit');
  console.log(`Memo commits to this exact task; price is within the ${MAX_PRICE_XLM} XLM limit`);

  step('Agent pays on Stellar testnet');
  const txHash = await sendPayment({
    secret: buyer.secret(),
    destination: payment.destination,
    amount: payment.amount,
    memoHash: payment.memo,
  });
  console.log(`tx hash  ${txHash}\nexplorer ${explorerTx(txHash)}`);

  step('Agent redeems the hash; the gate verifies it on-chain and runs the workflow');
  const paid = await post(payment.redeem, { txHash });
  assert(paid.status === 200, `Redeem failed: ${paid.body.error}`);
  console.log(JSON.stringify(paid.body.result, null, 2));

  step('Agent verifies the signed receipt');
  assert(verifyReceipt(paid.body.receipt, paid.body.result, payment.destination), 'Bad receipt');
  console.log(`Valid signature from ${paid.body.receipt.signer}`);

  step('Agent tries to reuse the same payment for a second task');
  const second = await post('/api/tasks', task);
  const replay = await post(second.body.payment.redeem, { txHash });
  assert(replay.status === 402, 'Replay was not rejected');
  console.log(`HTTP 402: ${replay.body.error}`);

  console.log(`\nDone. ${config.horizonUrl}/transactions/${txHash}`);
} finally {
  app.close();
  app.closeAllConnections();
}
