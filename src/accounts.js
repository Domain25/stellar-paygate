import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import { ENV_FILE } from './config.js';
import { ensureFunded } from './stellar.js';

/** Loads a secret from the environment, or generates one and saves it to .env (gitignored). */
function loadOrCreate(name) {
  if (process.env[name]) return Keypair.fromSecret(process.env[name]);
  const keypair = Keypair.random();
  const current = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';
  const separator = current && !current.endsWith('\n') ? '\n' : '';
  appendFileSync(ENV_FILE, `${separator}${name}=${keypair.secret()}\n`, { mode: 0o600 });
  process.env[name] = keypair.secret();
  return keypair;
}

/** Ready-to-use testnet accounts. Re-funds them if testnet has been reset. */
export async function prepareAccounts({ log = console.log } = {}) {
  const accounts = { seller: loadOrCreate('SELLER_SECRET'), buyer: loadOrCreate('BUYER_SECRET') };
  for (const [role, keypair] of Object.entries(accounts)) {
    const funded = await ensureFunded(keypair.publicKey());
    log(`${role.padEnd(6)} ${keypair.publicKey()}${funded ? '  (funded by Friendbot)' : ''}`);
  }
  return accounts;
}
