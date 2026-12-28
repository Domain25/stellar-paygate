import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { config, explorerTx } from './config.js';
import {
  fetchTransaction, rejectionReason, sendPayment, sha256Hex, signReceipt, taskHash,
} from './stellar.js';
import { workflows as defaultWorkflows } from './workflows.js';

const MAX_BODY = 16 * 1024;
const INDEX = new URL('../public/index.html', import.meta.url);

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

async function readJson(req) {
  // Requiring JSON also stops other websites from posting here without a CORS preflight.
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw new HttpError(415, 'Send application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Expected a JSON object');
  return body;
}

export function createApp({
  seller, buyer, store, workflows = defaultWorkflows, getTransaction = fetchTransaction,
}) {
  const inFlight = new Map(); // invoice id -> promise, so a workflow never runs twice at once

  const findInvoice = (id) => {
    const invoice = store.get(id);
    if (!invoice) throw new HttpError(404, 'Unknown task');
    return invoice;
  };

  const paymentTerms = (invoice) => ({
    id: invoice.id,
    network: 'stellar:testnet',
    asset: 'XLM',
    amount: invoice.amount,
    destination: invoice.destination,
    memoType: 'hash',
    memo: invoice.memoHash,
    expiresAt: invoice.expiresAt,
    redeem: `/api/tasks/${invoice.id}/redeem`,
  });

  const response = (invoice) => ({
    id: invoice.id,
    status: invoice.status,
    result: invoice.result,
    receipt: invoice.receipt,
    explorer: explorerTx(invoice.txHash),
  });

  function createTask({ workflow, input }) {
    if (typeof workflow !== 'string' || !Object.hasOwn(workflows, workflow)) {
      throw new HttpError(400, `Unknown workflow. Available: ${Object.keys(workflows).join(', ')}`);
    }
    if (typeof input !== 'string') throw new HttpError(400, 'Input must be a string');
    const problem = workflows[workflow].validate(input);
    if (problem) throw new HttpError(400, problem);

    const task = { id: randomUUID(), workflow, input };
    const invoice = {
      ...task,
      status: 'awaiting_payment',
      amount: config.priceXlm,
      destination: seller.publicKey(),
      memoHash: taskHash(task),
      expiresAt: new Date(Date.now() + config.invoiceTtlMs).toISOString(),
    };
    store.save(invoice);
    return paymentTerms(invoice);
  }

  async function redeem(invoice, txHash) {
    if (invoice.status === 'awaiting_payment') {
      const onChain = await getTransaction(txHash);
      const reason = onChain ? rejectionReason(onChain, invoice) : 'Transaction not found on testnet';
      if (reason) throw new HttpError(402, reason, { payment: paymentTerms(invoice) });
      // Record the payment first: if the workflow fails, the buyer can retry without paying again.
      Object.assign(invoice, { status: 'paid', txHash });
      store.save(invoice);
    }
    if (invoice.txHash !== txHash) throw new HttpError(409, 'Task was paid with a different transaction');
    if (invoice.status === 'paid') {
      let result;
      try {
        result = await workflows[invoice.workflow].run(invoice.input, invoice);
      } catch (err) {
        console.error(`Workflow ${invoice.workflow} failed:`, err.message);
        throw new HttpError(502, 'Payment accepted, but the workflow failed. Redeem again to retry for free.');
      }
      const receipt = signReceipt(seller.secret(), {
        invoiceId: invoice.id,
        taskHash: invoice.memoHash,
        txHash,
        resultHash: sha256Hex(JSON.stringify(result)),
        issuedAt: new Date().toISOString(),
      });
      Object.assign(invoice, { status: 'complete', result, receipt });
      store.save(invoice);
    }
    return response(invoice);
  }

  async function redeemOnce(id, { txHash }) {
    if (typeof txHash !== 'string' || !/^[0-9a-f]{64}$/i.test(txHash)) {
      throw new HttpError(400, 'txHash must be 64 hex characters');
    }
    const invoice = findInvoice(id);
    while (inFlight.has(id)) await inFlight.get(id).catch(() => {});
    const job = redeem(invoice, txHash.toLowerCase());
    inFlight.set(id, job);
    try {
      return await job;
    } finally {
      inFlight.delete(id);
    }
  }

  async function payFromDemoWallet(id) {
    if (!config.demoWallet || !buyer) throw new HttpError(404, 'Demo wallet is disabled');
    const invoice = findInvoice(id);
    if (invoice.status !== 'awaiting_payment') throw new HttpError(409, 'Task is already paid');
    const txHash = await sendPayment({
      secret: buyer.secret(),
      destination: invoice.destination,
      amount: invoice.amount,
      memoHash: invoice.memoHash,
    });
    return { txHash, explorer: explorerTx(txHash) };
  }

  async function route(req) {
    const { pathname } = new URL(req.url, 'http://localhost');
    const key = `${req.method} ${pathname}`;
    if (key === 'GET /api/info') {
      return [200, {
        network: 'stellar:testnet',
        seller: seller.publicKey(),
        priceXlm: config.priceXlm,
        demoWallet: config.demoWallet && buyer ? buyer.publicKey() : null,
        workflows: Object.entries(workflows).map(([name, { description, inputLabel }]) => (
          { name, description, inputLabel })),
      }];
    }
    if (key === 'POST /api/tasks') {
      return [402, { error: 'Payment required', payment: createTask(await readJson(req)) }];
    }
    const match = /^\/api\/tasks\/([\w-]+)\/(redeem|demo-pay)$/.exec(pathname);
    if (match && req.method === 'POST') {
      const body = await readJson(req);
      const [, id, action] = match;
      return [200, action === 'redeem' ? await redeemOnce(id, body) : await payFromDemoWallet(id)];
    }
    throw new HttpError(404, 'Not found');
  }

  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'GET' && req.url === '/') {
        const html = await readFile(INDEX);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      send(...await route(req));
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message, ...err.extra });
      console.error(err);
      send(502, { error: 'Could not reach or use the Stellar network. Try again.' });
    }
  });
}

export const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, host, () => resolve(`http://${host}:${server.address().port}`));
});
