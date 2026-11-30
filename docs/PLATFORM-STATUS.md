# Platform status against your roadmap (honest)

"Built" = code exists in this pack and its logic is unit-tested (142 tests, including a real Redis server, a real PostgreSQL 16 and real sharp image processing) or Foundry-tested. "Not run live" = needs npm install and a real wallet or network, which could not be done where this was built. "Not built" = not in this pack.

| Roadmap item | Status |
|---|---|
| Remove campus branding, universal categories (13) | Built. Campus code and data deleted. 6 working services: validate, currency, text analysis, distance, statistics, developer inspect |
| Geocoding (30-city offline gazetteer), CSV processing, workflow runner | Built and tested |
| Weather | Built: calls Open-Meteo (default). Tested with a fake upstream, never against the live service. Open-Meteo is free for non-commercial use only: read their terms or set `WEATHER_API_URL` to a paid plan |
| Image analysis | Built and tested with real `sharp`: format, size, orientation, brightness, dominant colours. It is NOT object recognition or classification (that needs an ML model) |
| Document analysis | Built and tested: words, reading time, language, headings, links, keywords, readability. Rule-based, not ML |
| Translation | Built and tested: any language pair through a LibreTranslate-compatible server (`TRANSLATE_API_URL`), otherwise an offline phrasebook of 14 common phrases (es, fr, de, hi) |
| Built-in services in total | 13 |
| Provider accounts: register, email verify, scrypt passwords, sessions, roles (buyer/provider/admin/auditor), suspension | Built and tested. Email is printed to the console until you connect a mail service |
| API registration, domain challenge, wallet signature, admin approval, periodic re-check | Built (logic tested; HTTP routes not run live) |
| Gateway: pay a provider, USDC straight to provider wallet, no charge if the provider fails | Built, SSRF-guarded and tested; not run live against the x402 SDK |
| Base Sepolia + Base Mainnet separate config, mainnet confirmation, no testnet facilitator on mainnet | Built and tested |
| Real tx hashes and explorer links per network | Built (hash from facilitator hook; links tested) |
| Independent on-chain verification (token, recipient, amount, status) | Built and tested offline (`/verify-tx`); needs a live RPC |
| ReceiptLog + Merkle anchoring | Contract Foundry-tested; deploy and `ANCHOR_BLOCKS=on` are yours to run |
| Marketplace, provider console, developer console pages | Built; checked in a browser in demo mode |
| Rate limiting: login 5/min, sign-up 5/h, API registration 5/h, admin 60/min, free routes 60/min | Built. With `REDIS_URL` the limits are shared across servers (own RESP client, tested against a real redis-server; login limits fail closed if Redis is down) |
| PostgreSQL | Built: `src/store.ts`, schema auto-created on first start, registry and ledger stored as documents, payments/transactions tables. SQL tested against a real PostgreSQL 16. The `pg` driver connection itself was not run (npm blocked) |
| Production facilitator (CDP) | `FACILITATOR_AUTH=cdp` loads Coinbase's `@coinbase/x402` package. Written from their documented usage, not run; you need CDP keys and to check eligibility and fees |
| Mainnet payment | NOT done and cannot be done for you: needs your wallet and real USDC. Built instead: `npm run preflight` (chain id, USDC contract, production safeguards; tested with a fake RPC) and `docs/MAINNET-RUNBOOK.md` |
| Render deployment | `render.yaml` ready; not deployed |
| Idempotency, settlement reconciliation after a timeout | Built and tested on real PostgreSQL: replayed payments are not double counted, revenue counts only settled AND on-chain verified payments, unsettled payments are re-checked on-chain instead of re-paid |
| Solana | Built from the x402 docs, not run: optional second payment option (`SOLANA_PAY_TO`), devnet/mainnet config with safeguards, explorer links, on-chain check of a Solana payment (tested with fixtures). Needs `@x402/svm` and a facilitator that supports Solana. Gateway providers are Base only |
| Other EVM chains | Built, not run live: `EXTRA_NETWORKS=eip155:137,...` (Polygon, Arbitrum, OP, Avalanche, Ethereum + their testnets) adds extra payment options, on-chain checks and explorer links per network. USDC addresses are flagged "to be verified": the server reads the token on-chain at startup and refuses to start on a wrong address. The facilitator must support each network |
| Image object recognition | Built and tested: `classifier/` sidecar runs MobileNetV2 (ONNX, ImageNet-1k, 1000 classes) in Python; service `/v1/media/classify` appears when `CLASSIFIER_URL` is set. Tested end to end with the real model (cat photo -> Egyptian cat 81%, coffee -> espresso 61%). General objects only, not faces or custom classes |
| Intent tasks, spending policy, trust levels, signed delivery receipts, service descriptors | Built and tested (`test/orchestration.test.ts`, real handlers, real ed25519). Free-language LLM planner (validated, rule fallback; tested with a fake model, not the live API), two fee tiers ($0.01 / 3 steps, $0.02 / 6 steps), persistent signing key. Routes tested with a fake app object, not real express. See `docs/ARCHITECTURE-ANALYSIS.md` |
| Task escrow contract | Built: `contracts/TaskEscrow.sol`, 25 Foundry tests pass, deploy script for Base Sepolia. Wired into the task routes (`escrowId`), tested on a real local chain (anvil); not deployed to Base Sepolia. See `docs/ESCROW.md` |
| Solana buyer client | Built: `npm run solana-wallet` makes a throwaway devnet keypair (written to `.env`, never committed), `BUYER_NETWORK=solana npm run buyer` pays with it. Key handling and base58 tested; the `@x402/svm` payment path was not run (npm blocked) |
| Python/JS/cURL examples | Built (`examples/`); Python shows the 402 step only |
| Monitoring and alerts | Built: `/metrics` (Prometheus), `/admin/alerts` (broken ledger, failed or stuck payments, unhealthy APIs). Tested |
| Email | Built: `MAIL_WEBHOOK_URL` relay, tested with a local server; you must host the relay |
| Database backups | Built: `npm run backup` (pg_dump with retention, restore command) tested on real PostgreSQL; nightly GitHub Action included (not run). Also turn on your host's own backups |
| Disputes | Built: payer opens a signed dispute, provider responds, admin decides, approval creates a refund request. Logic tested; `disputes.html` page syntax-checked, not exercised against a running seller |
| `payments.json` on Render | Fixed: with `DATABASE_URL` the payment log is loaded from and written to PostgreSQL |

## Next steps in order
0. Deploy order is in docs/DEPLOYMENT.md.
1. `npm install`, run the tests, run the seller, pay all 6 routes on testnet, verify on BaseScan.
2. Register and approve a provider API locally.
3. Set `DATABASE_URL` and `REDIS_URL` (docker-compose.yml starts both locally), then deploy on testnet.
4. Mainnet last, with a tiny payment.

## Running the database test yourself
`npm test` skips the PostgreSQL tests (store and backup) unless you point it at a database that has `database/schema.sql` applied:
```
docker compose up -d db
PWTEST_PG="-h localhost -p 5432 -U paywave -d paywave" PGPASSWORD=paywave-local-only npm test
```
The Redis test runs automatically when `redis-server` is installed.

## The three things I could not test here (and the one command for each)
This build environment has no access to npm, Base Sepolia or the Anthropic API, so these were NOT run. Each now has a check you run yourself; paste the output to Claude if anything fails.
| Not tested here | Run on your machine | What it proves |
|---|---|---|
| Real express + x402 packages | `npm install`, then `npm run seller` in one terminal and `npm run smoke` in another | 10 checks: health, 400 (not 402) for bad requests, the real 402 challenge, both task routes, plan, receipt verification, marketplace, trust, dashboard |
| AI planner with a real key | `ANTHROPIC_API_KEY=... npm run planner-check` | 4 real requests (3 plannable, 1 not): plan came from the model (`[llm]`) and passed validation. `[rules-fallback]` means the call failed or the answer was rejected. The script itself was tested against a local fake of the API over real HTTP, so only the real API's acceptance of the request is unproven |
| Escrow on Base Sepolia | `cd contracts && npm install && npm run wallet`, fund the address, `npm run deploy-escrow`, then set `ESCROW_ADDRESS` / `ESCROW_VERIFIER_PRIVATE_KEY` (VERIFIER_ADDRESS must equal that key's address) and run a task with `escrowId` | The same flow already proven on a local chain, now on the real testnet |

## Private chain (local-chain/)
- Tested: local facilitator + MockUSDC (EIP-3009) against a real anvil node, 7 tests; end-to-end demo with a real 402 / signature / settlement flow; `src/networks.ts` private-chain config (3 tests).
- Not tested: the Paywave seller on the private chain with the real `@x402/express` and `@x402/fetch` packages; Hardhat's node (anvil was used).
