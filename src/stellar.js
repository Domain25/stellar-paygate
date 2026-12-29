import { createHash } from 'node:crypto';
import {
  Asset, BASE_FEE, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder,
} from '@stellar/stellar-sdk';
import { config } from './config.js';

export const horizon = new Horizon.Server(config.horizonUrl);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isNotFound = (err) => err?.response?.status === 404 || err?.name === 'NotFoundError';

/** Retries a Horizon read, so a brief network failure does not break the flow. */
async function retryRead(read, { attempts = 4, retryNotFound = false } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await read();
    } catch (err) {
      if (i >= attempts || (isNotFound(err) && !retryNotFound)) throw err;
      await sleep(1000);
    }
  }
}

const loadAccount = (publicKey) => retryRead(() => horizon.loadAccount(publicKey));

export const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Commitment to one exact task. It is the transaction's hash memo, so a payment
 * can only ever unlock the invoice, workflow and input it was made for.
 */
export const taskHash = ({ id, workflow, input }) =>
  sha256Hex(JSON.stringify(['paygate:v1', id, workflow, input]));

/** "1.5" XLM -> 15000000n stroops. Avoids floating point for money. */
export function toStroops(amount) {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  if (!match) throw new Error(`Invalid XLM amount: ${amount}`);
  return BigInt(match[1]) * 10_000_000n + BigInt((match[2] || '').padEnd(7, '0'));
}

/** Funds the account through Friendbot if it does not exist on testnet yet. */
export async function ensureFunded(publicKey) {
  try {
    await loadAccount(publicKey);
    return false;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  const res = await fetch(`${config.friendbotUrl}/?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`Friendbot failed (${res.status}): ${await res.text()}`);
  return true;
}

/** Signs and submits a native XLM payment on testnet. Returns the tx hash. */
export async function sendPayment({ secret, destination, amount, memoHash }) {
  const keypair = Keypair.fromSecret(secret);
  const account = await loadAccount(keypair.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({ destination, asset: Asset.native(), amount }))
    .setTimeout(60);
  if (memoHash) builder.addMemo(Memo.hash(memoHash));
  const tx = builder.build();
  tx.sign(keypair);
  const { hash } = await horizon.submitTransaction(tx);
  return hash;
}

/** Reads a transaction and its operations from Horizon, or null if unknown. */
export async function fetchTransaction(txHash) {
  try {
    return await retryRead(async () => {
      const [tx, operations] = await Promise.all([
        horizon.transactions().transaction(txHash).call(),
        horizon.operations().forTransaction(txHash).limit(200).call(),
      ]);
      return { tx, operations: operations.records };
    }, { retryNotFound: true }); // Horizon can lag a ledger behind.
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}
/** Pure check of on-chain data against an invoice. Returns a rejection reason or null. */
export function rejectionReason({ tx, operations }, invoice) {
  if (!tx.successful) return 'Transaction failed on-chain';
  const memo = tx.memo_type === 'hash' ? Buffer.from(tx.memo, 'base64').toString('hex') : null;
  if (memo !== invoice.memoHash) return 'Memo does not match this task';
  if (Date.parse(tx.created_at) > Date.parse(invoice.expiresAt)) return 'Paid after the invoice expired';

  const paid = operations
    .filter((op) => op.type === 'payment' && op.asset_type === 'native' && op.to === invoice.destination)
    .reduce((sum, op) => sum + toStroops(op.amount), 0n);
  if (paid < toStroops(invoice.amount)) return `Expected ${invoice.amount} XLM to ${invoice.destination}`;
  return null;
}

const receiptBody = ({ invoiceId, taskHash, txHash, resultHash, issuedAt }) =>
  Buffer.from(JSON.stringify([invoiceId, taskHash, txHash, resultHash, issuedAt]));

/** Receipt signed with the seller's Stellar key: ties payment, task and result together. */
export function signReceipt(secret, fields) {
  const keypair = Keypair.fromSecret(secret);
  return {
    ...fields,
    signer: keypair.publicKey(),
    signature: Buffer.from(keypair.sign(receiptBody(fields))).toString('base64'),
  };
}

export function verifyReceipt(receipt, result, expectedSigner) {
  return receipt.signer === expectedSigner
    && receipt.resultHash === sha256Hex(JSON.stringify(result))
    && Keypair.fromPublicKey(expectedSigner).verify(
      receiptBody(receipt),
      Buffer.from(receipt.signature, 'base64'),
    );
}
