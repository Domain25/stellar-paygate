import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const env = process.env;

export const config = {
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT || 4021),
  horizonUrl: env.HORIZON_URL || 'https://horizon-testnet.stellar.org',
  friendbotUrl: env.FRIENDBOT_URL || 'https://friendbot.stellar.org',
  priceXlm: env.PRICE_XLM || '1',
  invoiceTtlMs: Number(env.INVOICE_TTL_MINUTES || 15) * 60_000,
  demoWallet: env.DEMO_WALLET !== 'false',
  webhookUrl: env.WORKFLOW_WEBHOOK_URL || '',
  webhookToken: env.WORKFLOW_WEBHOOK_TOKEN || '',
};

export const explorerTx = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
