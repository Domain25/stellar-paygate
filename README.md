# PayGate

**Pay-per-task access to AI agents, webhooks and APIs, settled on Stellar testnet.**

A buyer (a person or an autonomous agent) requests a task and gets an HTTP `402 Payment Required` with a price. They pay in XLM and send back the transaction hash. PayGate checks the payment on-chain, runs the task, and returns the result with a signed receipt.

## Who it is for

- **People who sell automations or APIs** and want to charge per call, without accounts, API keys or card processing. Point PayGate at an n8n, Zapier or agent webhook and it becomes a paid endpoint.
- **People who build AI agents** that need to buy a single service call within a spending limit, with no human signing up first.

## How to run

You need [Node.js](https://nodejs.org) 22.12 or newer and an internet connection. No wallet, keys or configuration are needed.

```
git clone https://github.com/Domain25/stellar-paygate.git
cd stellar-paygate
npm start
```

Open <http://127.0.0.1:4021>, click **Get price**, then **Pay with demo wallet**.

`npm start` installs dependencies, creates two testnet accounts, funds them with Friendbot and starts the server. The generated keys are saved in `.env`, which is gitignored.

| Command | What it does |
| --- | --- |
| `npm start` | Web app and API |
| `npm run demo` | Full agent flow in the terminal: 402, pay, verify, result, receipt, rejected replay |
| `npm run demo:webhook` | Same flow, selling a separate HTTP service that refuses unpaid calls |
| `npm run demo:ai` | A Claude model decides what to buy within a budget (needs an API key, see below) |
| `npm run tx` | Sends one testnet payment and prints its hash (run `npm start` or `npm run demo` first) |
| `npm test` | Offline tests |

## Verifiable testnet transactions

| What | Transaction hash |
| --- | --- |
| Agent demo (`npm run demo`) | [`29d627d9b0a356c8ea177a8ad6a9988fba147bc919baf0440e109833581049c6`](https://stellar.expert/explorer/testnet/tx/29d627d9b0a356c8ea177a8ad6a9988fba147bc919baf0440e109833581049c6) |
| Web app payment | [`501048df277e65b2222f9328bfb61913e854ea61412d5bfd5d35f0a0790ee8b4`](https://stellar.expert/explorer/testnet/tx/501048df277e65b2222f9328bfb61913e854ea61412d5bfd5d35f0a0790ee8b4) |
| Webhook demo (`npm run demo:webhook`) | [`bbb832b7d8a1a2afd2ec8b50fc08445dd2669f0865ea12a81d1c04173eab6d7e`](https://stellar.expert/explorer/testnet/tx/bbb832b7d8a1a2afd2ec8b50fc08445dd2669f0865ea12a81d1c04173eab6d7e) |
| Plain payment (`npm run tx`) | [`1abbfe0e15cb2760c85c66312540a580b41693eed7aafd6ad7dc748a69840525`](https://stellar.expert/explorer/testnet/tx/1abbfe0e15cb2760c85c66312540a580b41693eed7aafd6ad7dc748a69840525) |
| _Add yours_ | |

- Seller account: [`GCGHRNWQ3T5XFZD3UTM4HMJWUPKC7B5OELGQY72H4RWHCNR67LZJQA7V`](https://stellar.expert/explorer/testnet/account/GCGHRNWQ3T5XFZD3UTM4HMJWUPKC7B5OELGQY72H4RWHCNR67LZJQA7V)
- Contract IDs: none. PayGate uses standard Stellar payments and has no Soroban contract.

Testnet is reset periodically, after which old hashes stop resolving. Run `npm run demo` for a fresh one.

## Check the claims yourself

| Claim | How to confirm it |
| --- | --- |
| No result without payment | `npm run demo`: the first request returns HTTP 402 |
| Payments are real | Open the printed transaction hash in the explorer |
| A payment only unlocks its own task | `npm run demo`: reusing the hash for a second task returns HTTP 402 |
| Receipts are signed by the seller | `npm run demo` checks the signature against the account that was paid |
| It can sell an existing HTTP service | `npm run demo:webhook`: a direct call gets HTTP 401, the paid call gets a result |
| A buyer cannot exceed its budget | `npm test`: parallel purchases stop at the limit |
| Bad payments are rejected | `npm test`: wrong memo, recipient, asset or amount, late or failed payments |
| A failed task can be retried for free | `npm test` |

## How it works

```
Buyer                          PayGate                       Stellar testnet
  | POST /api/tasks              |                                  |
  |----------------------------->|                                  |
  | 402: amount, address, memo   |                                  |
  |<-----------------------------|                                  |
  | payment with hash memo       |                                  |
  |---------------------------------------------------------------->|
  | POST /api/tasks/:id/redeem   |                                  |
  |----------------------------->| fetch transaction and operations |
  |                              |--------------------------------->|
  | 200: result, signed receipt  | run the workflow                 |
  |<-----------------------------|                                  |
```

**The payment commits to the exact task.** The transaction's hash memo is the SHA-256 of the task ID, workflow and input. The buyer recomputes it before signing, and a payment for one task cannot unlock another.

Before running anything, PayGate checks that the transaction:

1. exists on testnet and succeeded
2. carries this task's hash memo
3. was made before the invoice expired
4. paid at least the price, in native XLM, to the seller

The receipt is signed with the seller's Stellar key and covers the task, transaction and result hashes, so the buyer holds proof of what the seller says it delivered for that payment. If a workflow fails after payment, the buyer can redeem the same hash again at no cost.

### API

```
POST /api/tasks              {"workflow": "account-report", "input": "G..."}   -> 402 + payment terms
POST /api/tasks/:id/redeem   {"txHash": "..."}                                 -> 200 + result + receipt
GET  /api/info                                                                 -> price and workflows
```

### Let an AI agent do the buying

`npm run demo:ai` gives a Claude model a goal, a 3 XLM budget and a market with two services. The model decides what is worth buying, pays on testnet and answers from the results.

Put a [Claude API key](https://platform.claude.com) in `.env` as `ANTHROPIC_API_KEY` first. Usage is billed to that key. You can also set your own goal:

```
npm run demo:ai -- "your goal"
```

The model never sees a Stellar key and cannot send payments itself. It can only ask to buy. The code in `src/buyer.js` checks that each quote matches the task and stops at the budget, whatever the model asks for.

### Sell your own webhook

Set these in `.env` and restart. A new workflow appears in the app and API. PayGate posts `{taskId, input, txHash}` to your URL after payment and returns its response to the buyer.

```
WORKFLOW_WEBHOOK_URL=https://your-n8n.example/webhook/abc
WORKFLOW_WEBHOOK_TOKEN=optional-bearer-token
```

Have your webhook check the token. Otherwise anyone who learns the URL can bypass the payment. See [.env.example](.env.example) for all settings.

## What is live and what is not

**Live**

- Account creation and funding through Friendbot
- Payments, signed and submitted to Stellar testnet
- Payment verification, using transaction data read from Horizon
- The account report, built from current testnet data
- Receipt signing and verification

**Simplified or simulated**

- **Only `npm run demo:ai` uses an AI model.** So far it has been tested with real testnet payments but a scripted stand-in for the Claude API, not yet with a live model. The buyer in `npm run demo` is a script, and the account report uses fixed rules.
- The webhook workflow is off by default. `npm run demo:webhook` uses a small example service in this repo (a rule-based text analyzer). We have not tested it with n8n or Zapier.
- "Pay with demo wallet" signs on the server with a throwaway testnet key, so that judges need no wallet. You can also pay from your own wallet and paste the hash.
- `npm test` uses stubbed blockchain data so that it runs offline. The app and demo do not.

**Known limits**

- Testnet only, with no real money.
- Buyers trust the seller to deliver: there is no escrow or automatic refund, including for late or insufficient payments.
- Invoices are kept in a local JSON file, which suits one server process.
- There is no rate limiting, and the server listens only on your machine by default. Before exposing it, set `DEMO_WALLET=false`.
- The 402 flow is inspired by x402 but does not implement that protocol.

## Project layout

```
src/app.js         HTTP API and invoice lifecycle
src/stellar.js     Payments, on-chain verification, receipts
src/workflows.js   Tasks that can be sold
src/buyer.js       Buyer wallet: checks quotes, enforces the budget
src/ai-agent.js    Claude model that decides what to buy
src/accounts.js    Testnet account setup
scripts/           Agent demos and payment script
examples/          Example service to sell through the webhook
public/            Web app
test/              Offline tests
```

## License

[MIT](LICENSE)
