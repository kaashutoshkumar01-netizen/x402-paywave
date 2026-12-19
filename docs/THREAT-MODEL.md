# Threat model: who can do what

Scope: Paywave on test networks (Hardhat/anvil, Base Sepolia, Ethereum Sepolia), test USDC only. Not audited. Written from the code and tests in this repository; each row names where the control is and how it is tested. "Gap" means we know it is not covered.

## Assets (what an attacker wants)
1. Money: buyers' USDC in a payment or in TaskEscrow; the seller's earnings.
2. Keys: facilitator gas wallet, receipt-log key, escrow verifier key, delivery signing key (ed25519), session secret, AI API keys, database URL.
3. Integrity: the audit ledger, signed receipts, refund and dispute decisions.
4. Availability: the paid API, the dashboard, the status page.
5. Privacy: provider and buyer accounts, tester feedback (we deliberately collect no e-mail or wallet there).

## Actors and what each can do
| Actor | Can | Cannot (and why) |
|---|---|---|
| Anonymous visitor | Read public pages, `/status.json`, `/marketplace`, `/ledger`, `/receipts`; get a 402 for paid routes | Call a paid route without paying (x402 middleware); read anything admin (session roles, `src/auth.ts`); flood us: per-IP limits (`src/limiter.ts`: free routes 60/min, login 5/min, register 5/h, feedback 5/h, assistant 10/min) |
| Buyer (any wallet) | Pay, get a signed receipt, open a dispute for **its own** payment by signing `paywave-dispute:<id>:<commitment>` | Dispute someone else's payment (signature must match the paying wallet); replay a payment (EIP-3009 nonce, tx hash accepted once in `src/chain-pay.ts` and `src/settlements.ts`) |
| Malicious buyer | Open pointless disputes; try to reuse a payment proof; send junk inputs | Get a refund without a decision (admin/provider flow); skip validation (400 comes before 402: nobody pays for a bad request) |
| Provider | Register an API, answer disputes on its own APIs | Read other providers' disputes; point the gateway at internal addresses (SSRF guard `src/ssrf.ts`, `test/ssrf.test.ts`); change prices of others |
| Malicious provider | Return bad data or nothing after being paid | Keep the money silently for escrowed tasks: TaskEscrow refunds the buyer after the deadline; for plain pay-per-call the buyer's remedy is a dispute (money is already settled: this is a known limit) |
| Admin / auditor | Decide disputes, read all ledger entries | (Gap) Admin is trusted: one compromised admin account can approve or reject disputes. No multi-party approval yet |
| Network attacker (on the path) | Read or alter traffic if TLS is missing | Do it on Railway (TLS at the edge). Locally use `localhost` only. Gap: nothing forces TLS on a self-hosted server without a reverse proxy |
| Compromised web server / operator | Read secrets from its environment, sign receipts, write the ledger | Be undetectable: the Merkle-chained ledger exposes edits (`firstBroken`); witness nodes keep independent verified copies and raise a fork alarm (`src/witness.ts`); anchors on a public testnet make the roots checkable (`npm run verify:anchors`). It is **tamper-evident, not immutable**: a full compromise can still delete or stop service |
| Compromised database | Edit rows | Same ledger detection as above. (Gap: we have not reviewed what an attacker with database access could learn from account rows.) |
| Facilitator operator | Verify and settle payments, pay gas | Move buyer funds without a buyer signature: settlement only uses the buyer-signed EIP-3009 authorization; the self-hosted facilitator (`facilitator.mjs`) refuses mainnet ids, binds to 127.0.0.1 and needs a gas key that is not the seller key (`test/facilitator-config.test.ts`) |
| AI assistant user | Ask questions | Make the assistant hold keys (it refuses private keys and seed phrases; AI keys stay server-side, `src/assistant.ts`); inject scripts through AI-made SVG (refused, `test/assistant.test.ts`) |
| Tester (classmate) | Submit feedback, pay with test USDC | Leave e-mail addresses in feedback (refused, `src/feedback.ts`); read other testers' comments (`/feedback/export` needs `METRICS_TOKEN` or an admin session) |
| Dependency / supply chain | Ship a vulnerable or malicious package | Be silent: `npm audit` in CI (`scripts/audit.mjs`), lock file, secret scan on every push. Gap: no signed builds, no SBOM |

## Trust boundaries
Browser ↔ server (HTTPS, session cookie) · server ↔ database (private network on Railway) · server ↔ facilitator (HTTP; loopback when self-hosted) · facilitator/server ↔ chain RPC (public RPC is untrusted for liveness, not for signatures) · server ↔ AI provider (API key, text only) · server ↔ alert webhook (https, text only, no personal data).

## Threats by type (STRIDE) and the control
| Threat | Example | Control | Status |
|---|---|---|---|
| Spoofing | Pretend to be the buyer in a dispute | Wallet signature over the dispute text | Tested |
| Spoofing | Fake provider endpoint | Providers are health-checked and the gateway blocks private IPs | Tested (SSRF) |
| Tampering | Edit a ledger entry | Hash chain + Merkle roots; witnesses; on-chain anchors | Tested; not immutable |
| Tampering | Edit a receipt | ed25519 signed receipts, `/tasks/verify` | Tested |
| Repudiation | "I never paid" / "I never delivered" | Signed receipts + ledger + on-chain receipt log (private chain and test networks) | Tested (contract + config); real testnet send not tested |
| Information disclosure | Keys in the repo or zip | `.gitignore`, `scripts/secret-scan.mjs`, CI, never a `VITE_` key | Tested (scanner) |
| Information disclosure | Wallets in the usage export | Wallets are hashed in `/export/payments`; feedback has no e-mail | Tested |
| Denial of service | Flood the API or login | Per-IP limits (Redis shared if `REDIS_URL`), 60 s reconcile, cluster | Limits tested; no load test (gap) |
| Elevation of privilege | Buyer acts as admin | Role checks per route (`need(...)`) | Tested |
| Money loss | Escrow bug | TaskEscrow: fuzz (12 properties x 1000 runs) and invariants (solvency, conservation, legal transitions) + 25 unit tests | Tested; **not audited** |

## Known gaps (said plainly)
1. No professional audit of TaskEscrow or the server. Testnet only; mainnet is not supported.
2. One admin can decide disputes alone. A multi-sig or arbitration process would fix it.
3. The ledger is tamper-evident, not immutable, unless you run witnesses on other machines and anchor on-chain.
4. Plain pay-per-call payments settle at once: the buyer's remedy after bad data is a dispute, not an automatic refund. Use the escrow route for anything that matters.
5. No load test, no penetration test, no WAF. Rate limits protect against casual abuse only.
6. A public RPC can lie about liveness. Use your own provider key for anything beyond a demo.
7. Alert webhooks go to a third party (Slack/Discord). Alert text contains component names only; do not point it somewhere you do not control.

## How to keep this document true
When a control changes, change the row and the test. `npm run secrets:scan`, `npm test`, `npm run foundry:fuzz`, `npm run e2e` are the checks behind the table.
