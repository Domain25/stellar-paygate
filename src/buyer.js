import { sendPayment, taskHash, toStroops, verifyReceipt } from './stellar.js';

async function request(url, body) {
  const res = await fetch(url, body && {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/**
 * Buyer wallet for a PayGate server. The budget is enforced here, in code, so
 * whoever drives it (a script or an AI model) can ask to buy but never overspend.
 */
export function createBuyer({ baseUrl, secret, budgetXlm, pay = sendPayment }) {
  let remaining = toStroops(budgetXlm);
  let queue = Promise.resolve();

  const listServices = async () => (await request(`${baseUrl}/api/info`)).body;

  /** Asks for a price and refuses any quote that is not for this exact task. */
  async function quote(task) {
    const { status, body } = await request(`${baseUrl}/api/tasks`, task);
    if (status !== 402) throw new Error(body.error || `Expected HTTP 402, got ${status}`);
    const { payment } = body;
    if (payment.memo !== taskHash({ id: payment.id, ...task })) {
      throw new Error('Quote refused: its memo does not commit to this task');
    }
    return payment;
  }

  async function payQuote(payment) {
    const price = toStroops(payment.amount);
    if (price > remaining) throw new Error(`Payment refused: ${payment.amount} XLM is over the remaining budget`);
    // Reserved before sending: a submission that times out may still have gone through.
    remaining -= price;
    return pay({
      secret,
      destination: payment.destination,
      amount: payment.amount,
      memoHash: payment.memo,
    });
  }

  async function redeem(payment, txHash) {
    const { status, body } = await request(`${baseUrl}${payment.redeem}`, { txHash });
    if (status !== 200) throw new Error(`${body.error} (paid with ${txHash})`);
    if (!verifyReceipt(body.receipt, body.result, payment.destination)) {
      throw new Error(`Receipt signature is not valid (paid with ${txHash})`);
    }
    return body;
  }

  async function buyNow(task) {
    const payment = await quote(task);
    const txHash = await payQuote(payment);
    const { result, receipt } = await redeem(payment, txHash);
    return { result, receipt, txHash, amount: payment.amount };
  }

  /** Quote, pay and redeem. Runs one at a time: a Stellar account signs in sequence. */
  function buy(task) {
    const purchase = queue.then(() => buyNow(task));
    queue = purchase.catch(() => {});
    return purchase;
  }

  return { listServices, quote, payQuote, redeem, buy };
}
