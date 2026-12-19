# Paywave: universal pay-per-request API platform (x402)

Anyone can sell or buy an API by the request, in USDC, with no subscriptions or API keys for buyers. Works for any field: data, finance, AI, maps, developer tools, healthcare reference data and more.

- **Marketplace** `/marketplace.html`: 13 built-in services plus provider APIs, by category.
- **Provider console** `/provider.html`: account, register an API, prove ownership (domain file + wallet signature), admin approval, payout straight to your wallet.
- **Developer console** `/app.html`: API explorer, curl and JavaScript snippets.
- **Dashboard** `/`: live payments, tier, tx links to the right explorer. **Blockchain page**: Merkle ledger, proofs, tamper demo.
- **Networks:** Base Sepolia (default) or Base Mainnet by configuration (`NETWORK`, `FACILITATOR_URL`, `CONFIRM_MAINNET`).

Built-in routes (first six; also geocode, CSV, workflow, weather, image, document, translate): `/v1/data/validate` $0.001, `/v1/finance/convert` $0.001, `/v1/ai/analyze` $0.002, `/v1/maps/distance` $0.002, `/v1/data/stats` $0.003, `/v1/dev/inspect` $0.005 (demand tiers 100/150/200%). Free: `/marketplace`, `/price`, `/stats`, `/ledger`, `/verify-tx/:hash`.

**Try without a wallet:** `npm run demo` then open http://localhost:4021 (simulated payments). **Real flow:** `npm run seller` and `npm run buyer`.
**Status and honesty table:** `docs/PLATFORM-STATUS.md`. Providers: `docs/PROVIDERS.md`. Deploy: `docs/DEPLOYMENT.md`. Examples: `examples/`.

---

## Original guide (setup, wallets, receipts)
Older text below was written before the universal version; use the /v1 routes above.

## Step 3: Wallets and test funds (replaces "Deploy")
1. In MetaMask create **two accounts**: **Seller** and **Buyer**.
2. Add the **Base Sepolia** network (chain ID 84532).
3. Fund the **Buyer** with **Base Sepolia ETH** (gas) and **Base Sepolia USDC** (payments) from a faucet (CDP faucet or Circle USDC faucet).
4. (Optional) Deploy `ReceiptLog.sol` from Remix on Base Sepolia, same as the Message Board deploy.

Checklist: Network = Base Sepolia (84532); the Buyer shows USDC on the Base Sepolia explorer.

## Step 4: Environment
```bash
cp .env.example .env        # Windows PowerShell: copy .env.example .env
```
Fill in `SELLER_ADDRESS` (public address) and `BUYER_PRIVATE_KEY` (**test wallet only**).
Never commit `.env` and never use a wallet that holds real money.

## Step 5: Run the seller (the "React" step of this project)
```bash
npm run seller
```
Open http://localhost:4021/ for the dashboard.

## Step 6: Check the paywall (the "Styling" step)
In a second terminal:
```bash
curl -i http://localhost:4021/v1/data/validate?type=email&value=a@b.co
```
Expected: **HTTP/1.1 402 Payment Required** with payment instructions in the `PAYMENT-REQUIRED` header.

## Step 7: Run the buyer
```bash
npm run buyer                  # pays for /v1/data/validate?type=email&value=a@b.co once
npm run buyer -- /v1/data/stats?values=1,2,3 3    # pays for /v1/data/stats?values=1,2,3 three times
```
Expected: `200 { menu: ..., paid: true }`

## Step 8: Test checklist
- [ ] `curl` without payment returns 402
- [ ] Buyer prints 200 and the data
- [ ] Dashboard shows the new paid call and updated earnings
- [ ] Seller wallet USDC balance goes up on the Base Sepolia explorer
- [ ] Failure tests: run the buyer with an unfunded wallet, with the wrong network, and replay an old payment header; write down what happens

## Step 9: Build and deploy
- For the report: screenshots of the 402 response, the buyer output, the dashboard, and the explorer.
- To host the seller online, use a Node host (Render, Railway), not a static host like Vercel/Netlify, because the seller is a server. Set `SELLER_ADDRESS` as an environment variable there.
- The test facilitator (`x402.org/facilitator`) is **testnet only**. Do not use it for real money.

---

## Extra commands
```bash
npm test            # unit tests (pricing, spending guard)
npm run agent       # AI agent with its own wallet; writes agent-log.json
npm run bench -- 10 # latency + card-fee comparison; writes bench-results.md
```

## Stretch goals (brownie points)
1. Run **your own facilitator** instead of the public one.
2. **Usage-based pricing**: x402 has an `upto` scheme where the client authorises a maximum and the server charges only what was used.
3. Record receipts on-chain with `ReceiptLog.sol`.
4. **Project #18**: an AI agent with its own wallet and hard spending limits that pays this API.

## Report outline
Problem (micropayments and machine payments) → HTTP 402 flow diagram → architecture → why EIP-3009 means no gas for the buyer's payment → tests and failure cases → real-world uses → limitations (testnet only, trusted facilitator).

## Troubleshooting
- **Import errors**: this uses the `@x402/*` package family. Older tutorials use `x402-express` / `x402-fetch`; do not mix them.
- **Payment fails**: check the Buyer has USDC (not only ETH) on Base Sepolia.
- **Dashboard balance shows n/a**: the public RPC was slow; refresh.
- **Edited `.env`?** Restart the seller.

## Dashboard and backend features (from the Pick A Side course patterns)
Open http://localhost:4021/ after `npm run seller`.
| Where | Feature |
|---|---|
| Backend `GET /events` | Live Server-Sent Events: each paid call appears instantly (like the course's contract event watcher) |
| Backend `GET /leaderboard` | Top buyers and calls-per-minute for the demand chart |
| Backend `GET /receipts?offset&limit` | Paged on-chain receipts via `ReceiptLog.getReceipts` (one call per page) |
| Backend `POST /verify` | Checks commitment, nonce and body |
| Backend receipts | Simulate before sending, fallback RPC (`BASE_SEPOLIA_RPC_URL`), friendly errors |
| Dashboard | Live badge, toasts, demand chart, top buyers, live payments, paged receipts (Load older), Try-the-API (shows the 402 and decoded payment instructions), wallet panel (connect, switch to Base Sepolia, ETH and USDC balance), receipt verifier (SHA-256 in the browser) |
Redeploy ReceiptLog.sol (it gained `getReceipts`). The dashboard was browser-tested against a mock backend; `seller.ts` itself could not be run here (npm registry blocked).

## Shipping (course lesson 10 equivalent)
- Seller API needs a Node host: `Dockerfile` and `render.yaml` are included (Render free plan; set SELLER_ADDRESS, optional SELLER_PRIVATE_KEY/RECEIPT_LOG_ADDRESS).
- Static dashboard on Netlify/Vercel/GitHub Pages: upload the `public/` folder and set `window.PAYWAVE_API` in `public/config.js` to the API URL; set `CORS_ORIGIN` on the API to the site URL.
- Free routes are rate limited (60/min per IP); security headers and CORS are on. Not deployed or run here.

## Website pages (public/)
index.html (live dashboard) · how.html (animated x402 flow, makes a real 402 call) · docs.html (routes, live prices, copy-curl) · receipts.html (on-chain explorer with filter, CSV export and commitment lookup) · marketplace.html, provider.html and app.html (developer console). All share dashboard.css and config.js. Browser-tested on desktop and phone width against a mock backend.

`spec.html` explains the official sources (whitepaper, x402.org, Coinbase page, spec v2): version table, whitepaper-vs-Paywave table, error codes. `src/x402errors.ts` holds the same error explanations (tested).

## Aligned with the official docs (new)
| Item | Where |
|---|---|
| Current buyer API (`x402Client.fromConfig`, `ExactEvmScheme`, `wrapFetchWithPayment`, `x402HTTPClient`) | `src/payclient.ts` (used by buyer, agent, bench) |
| SDK spend controls + guard inside `onBeforePaymentCreation` | `src/payclient.ts` |
| Settlement result and tx hash printed and saved in `my-receipts.json` | `buyer.ts` |
| Server hooks: payer blocklist (`BLOCKED_PAYERS`), real settlement log | `seller.ts`, `src/settlements.ts`, `GET /settlements`, dashboard card |
| Optional official extensions `SIGNED_RECEIPTS`, `BAZAAR` | `seller.ts`, `.env.example` |
| Bazaar discovery script | `npm run discover` |
| Client error explainer | `src/x402errors.ts` |
None of the SDK-dependent code could be run here (npm registry blocked); it follows the official quickstarts and hooks pages.

---
## Docs (added 2026-12-11)
- docs/FEATURES.md: what works and what is not verified
- docs/SECURITY.md: each control and its test
- docs/ARCHITECTURE.md: modules and payment lifecycle
- docs/TESTING.md, docs/DEPLOYMENT.md, docs/RAILWAY-CHAIN-PAY.md
- Theme: use the "Light mode / Dark mode" button at the top of the dashboard.
- docs/ASSISTANT.md: the AI chatbot (works at once in basic mode; add a free GROQ_API_KEY or GEMINI_API_KEY for full AI)

## Many servers and witness nodes
Any number of seller servers can share one PostgreSQL database ([docs/MULTI-SERVER.md](docs/MULTI-SERVER.md)). Any number of independent witness nodes can keep verified copies of the ledger, and `npm run verify:anchors` checks it against the blockchain ([docs/DECENTRALIZATION.md](docs/DECENTRALIZATION.md)).
How many nodes, where they run, which blockchain (EVM), and a PoW/PoS demo: [docs/DECENTRALIZED-NODES.md](docs/DECENTRALIZED-NODES.md) (`npm run minichain`).


## Foundry and Ethereum Sepolia
- `docs/FOUNDRY.md`: anvil, `forge test`, `forge script` deploy, `npm run foundry:up`.
- `docs/ETHEREUM-SEPOLIA.md`: `NETWORK=eip155:11155111` with a self-hosted facilitator (the public x402.org one does not support this chain).

## Quality, security and monitoring
- `docs/THREAT-MODEL.md`, `docs/KEY-ROTATION.md`, `docs/SECURITY.md`: who can do what, rotating keys, the controls and tests.
- `docs/MONITORING.md`: `/status`, `/status.json`, `/health`, webhook alerts.
- `docs/NICHE.md`, `docs/PILOT-PLAN.md`, `docs/TRUST-COMPARISON.md`: target audience, 7-day classmates pilot, and the measured comparison of ranking methods (synthetic data).
- `docs/TRUST-AND-PROOF.md`: Sybil-resistant provider trust, signed delivery binding, independent on-chain settlement audit, safe autonomous buyer.
- `docs/USER-TESTING.md`: run a classmate test, collect feedback at `/feedback.html`, build the numbers with `npm run report:usage`.
- `npm run e2e`, `npm run foundry:fuzz`, `npm run secrets:scan`, `npm run audit:deps`, `npm run keys:rotate`.
- `docs/AUTH.md`: Sign in / Sign up / Forgot password pages, `AUTH_GATE`, `EMAIL_VERIFY`, the mail relay, and how accounts are kept safe.
- `docs/QR-PAYMENTS.md`: scan-and-pay with a QR code (Receive page, pay page, settings, limits).
