import { StrKey } from '@stellar/stellar-sdk';
import { config } from './config.js';
import { horizon } from './stellar.js';

/** Live, rule-based health report on any Stellar testnet account. */
async function accountReport(address) {
  let account;
  try {
    account = await horizon.loadAccount(address);
  } catch (err) {
    if (err?.response?.status !== 404) throw err;
    return { address, exists: false, findings: ['Account does not exist on testnet.'] };
  }
  const { records } = await horizon.operations().forAccount(address).order('desc').limit(50).call();

  const operationTypes = {};
  for (const op of records) operationTypes[op.type] = (operationTypes[op.type] || 0) + 1;

  const { low_threshold: low, med_threshold: medium, high_threshold: high } = account.thresholds;
  const signers = account.signers.filter((s) => s.weight > 0);
  const master = signers.find((s) => s.key === address);
  const findings = [];
  if (signers.length === 1) findings.push('Single signer: losing this key means losing the account.');
  if (!master) findings.push('Master key is disabled; control is delegated to other signers.');
  if (signers.length > 1 && signers.some((s) => s.weight >= Math.max(high, 1))) {
    findings.push('One signer alone meets the high threshold, so multisig is not enforced.');
  }
  if (account.flags.auth_clawback_enabled) findings.push('Issuer can claw back assets it issues.');
  if (account.flags.auth_revocable) findings.push('Issuer can freeze trustlines to its assets.');
  if (!account.home_domain) findings.push('No home domain set, so the owner is not publicly identified.');

  return {
    address,
    exists: true,
    balances: account.balances.map((b) => ({
      asset: b.asset_type === 'native' ? 'XLM' : b.asset_code || b.asset_type,
      balance: b.balance,
    })),
    signers: signers.length,
    thresholds: { low, medium, high },
    recentOperations: { sampled: records.length, latest: records[0]?.created_at || null, types: operationTypes },
    findings,
  };
}

/** Sells any HTTP automation (n8n, Zapier, an LLM agent...) by forwarding paid tasks to it. */
export const webhookWorkflow = ({ url, token, description }) => ({
  description,
  inputLabel: 'Prompt or input text',
  validate: (input) => (input ? null : 'Input is required'),
  run: (input, invoice) => callWebhook({ url, token, input, invoice }),
});

async function callWebhook({ url, token, input, invoice }) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ taskId: invoice.id, input, txHash: invoice.txHash }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Webhook returned HTTP ${res.status}`);
  try {
    return JSON.parse(body);
  } catch {
    return { output: body };
  }
}

// `validate` runs before an invoice is issued, so nobody pays for a task that cannot run.
export const workflows = {
  'account-report': {
    description: 'Health and security report on a Stellar testnet account',
    inputLabel: 'Stellar address (G...)',
    validate: (input) => (StrKey.isValidEd25519PublicKey(input) ? null : 'Input must be a Stellar address (G...)'),
    run: accountReport,
  },
  ...(config.webhookUrl && {
    webhook: webhookWorkflow({
      url: config.webhookUrl,
      token: config.webhookToken,
      description: 'Run the connected automation or AI agent',
    }),
  }),
};
