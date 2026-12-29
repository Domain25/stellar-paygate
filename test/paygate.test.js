// Offline tests: Horizon and the workflow are stubbed here (and only here).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { createApp, listen } from '../src/app.js';
import { createBuyer } from '../src/buyer.js';
import { rejectionReason, toStroops, verifyReceipt } from '../src/stellar.js';
import { createStore } from '../src/store.js';

const seller = Keypair.random();
const TX = 'a'.repeat(64);
const invoice = {
  amount: '1',
  destination: seller.publicKey(),
  memoHash: 'cd'.repeat(32),
  expiresAt: '2030-01-01T00:00:00Z',
};

function onChain({ tx, op, memoHash = invoice.memoHash } = {}) {
  return {
    tx: {
      successful: true,
      memo_type: 'hash',
      memo: Buffer.from(memoHash, 'hex').toString('base64'),
      created_at: '2029-01-01T00:00:00Z',
      ...tx,
    },
    operations: [{
      type: 'payment', asset_type: 'native', to: seller.publicKey(), amount: '1.0000000', ...op,
    }],
  };
}

test('toStroops is exact and rejects bad amounts', () => {
  assert.equal(toStroops('0.0000001'), 1n);
  assert.equal(toStroops('12.5'), 125_000_000n);
  for (const bad of ['-1', '1e3', '', '0.00000001']) assert.throws(() => toStroops(bad));
});

test('accepts a matching payment', () => {
  assert.equal(rejectionReason(onChain(), invoice), null);
});

const badPayments = {
  'failed transaction': { tx: { successful: false } },
  'wrong memo': { memoHash: 'ef'.repeat(32) },
  'text memo': { tx: { memo_type: 'text', memo: invoice.memoHash } },
  'late payment': { tx: { created_at: '2031-01-01T00:00:00Z' } },
  underpayment: { op: { amount: '0.9999999' } },
  'wrong recipient': { op: { to: Keypair.random().publicKey() } },
  'non-native asset': { op: { asset_type: 'credit_alphanum4' } },
};
for (const [name, change] of Object.entries(badPayments)) {
  test(`rejects ${name}`, () => assert.ok(rejectionReason(onChain(change), invoice)));
}

let app;
let base;
let chain;
let run;
let runs;

before(async () => {
  app = createApp({
    seller,
    store: createStore(),
    getTransaction: async () => chain,
    workflows: { echo: { validate: (v) => (v ? null : 'empty'), run: (input) => run(input) } },
  });
  base = await listen(app, 0, '127.0.0.1');
});
after(() => { app.close(); app.closeAllConnections(); });
beforeEach(() => {
  runs = 0;
  run = async (input) => { runs++; return { echoed: input }; };
});

const post = async (path, body) => {
  const res = await fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
async function quote() {
  const { status, body } = await post('/api/tasks', { workflow: 'echo', input: 'hello' });
  assert.equal(status, 402);
  return body.payment;
}

test('unlocks the result once, with a valid receipt', async () => {
  const payment = await quote();
  chain = onChain({ memoHash: payment.memo, tx: { created_at: new Date().toISOString() } });
  const [first, second] = await Promise.all([
    post(payment.redeem, { txHash: TX }), post(payment.redeem, { txHash: TX }),
  ]);
  assert.equal(first.status, 200);
  assert.deepEqual(second, first);
  assert.equal(runs, 1);
  assert.ok(verifyReceipt(first.body.receipt, first.body.result, seller.publicKey()));
  assert.ok(!verifyReceipt(first.body.receipt, { echoed: 'forged' }, seller.publicKey()));

  const other = await quote();
  assert.equal((await post(other.redeem, { txHash: TX })).status, 402, 'replay is rejected');
});

test('an unknown transaction does not unlock anything', async () => {
  const payment = await quote();
  chain = null;
  assert.equal((await post(payment.redeem, { txHash: TX })).status, 402);
  assert.equal(runs, 0);
});

test('a failed workflow can be retried without paying again', async () => {
  const payment = await quote();
  chain = onChain({ memoHash: payment.memo, tx: { created_at: new Date().toISOString() } });
  const working = run;
  run = async () => { throw new Error('simulated workflow failure'); };
  assert.equal((await post(payment.redeem, { txHash: TX })).status, 502);
  run = working;
  assert.equal((await post(payment.redeem, { txHash: TX })).status, 200);
});

test('invalid requests are refused before an invoice is issued', async () => {
  assert.equal((await post('/api/tasks', { workflow: 'constructor', input: 'x' })).status, 400);
  assert.equal((await post('/api/tasks', { workflow: 'echo', input: '' })).status, 400);
  assert.equal((await post('/api/tasks', null)).status, 400);
});

function testBuyer(budgetXlm, baseUrl = base) {
  const payments = [];
  const buyer = createBuyer({
    baseUrl,
    budgetXlm,
    pay: async ({ memoHash }) => {
      payments.push(memoHash);
      chain = onChain({ memoHash, tx: { created_at: new Date().toISOString() } });
      return TX;
    },
  });
  return { buyer, payments };
}

test('a buyer cannot exceed its budget, even with parallel purchases', async () => {
  const { buyer, payments } = testBuyer('2');
  const task = { workflow: 'echo', input: 'hello' };
  const results = await Promise.allSettled([1, 2, 3].map(() => buyer.buy(task)));
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled', 'rejected']);
  assert.match(results[2].reason.message, /over the remaining budget/);
  assert.equal(payments.length, 2);
});

test('a buyer does not pay a quote made for a different task', async () => {
  const dishonest = createServer((req, res) => {
    res.writeHead(402, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ payment: { id: 'x', amount: '1', memo: 'ab'.repeat(32) } }));
  });
  const url = await listen(dishonest, 0, '127.0.0.1');
  const { buyer, payments } = testBuyer('5', url);
  await assert.rejects(buyer.buy({ workflow: 'echo', input: 'hello' }), /does not commit to this task/);
  assert.equal(payments.length, 0);
  dishonest.close();
  dishonest.closeAllConnections();
});