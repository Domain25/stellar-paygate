// Sends one real testnet payment and prints its hash. Usage: npm run tx [-- <amount>]
import { prepareAccounts } from '../src/accounts.js';
import { explorerTx } from '../src/config.js';
import { sendPayment } from '../src/stellar.js';

const amount = process.argv[2] || '1';
const { seller, buyer } = await prepareAccounts();
const hash = await sendPayment({ secret: buyer.secret(), destination: seller.publicKey(), amount });
console.log(`\nSent ${amount} XLM\ntx hash  ${hash}\nexplorer ${explorerTx(hash)}`);
