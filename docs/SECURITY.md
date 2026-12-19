# Security controls and the test for each

Testnet only. Never put a real private key in the repo, a `VITE_` variable or a MetaMask profile with real funds. Hardhat keys are for the local chain only.

| Teacher's point | Control | Where | Test |
|---|---|---|---|
| Input validation | JSON-only bodies on POST routes; amount range and address format on ChainPay; receipt fields validated with specific messages | `seller.ts` (`jsonOnly`), `src/chain-pay.ts`, `public/paywave-lib.js` | `test/chain-pay.test.ts`, `test/paywave-lib.test.ts` |
| Replay protection | A tx hash is accepted once (ChainPay + settlements); idempotency key per payment; EIP-3009 nonce on x402 payments | `src/chain-pay.ts`, `src/settlements.ts`, `src/chain-ledger.ts` | `test/chain-pay.test.ts` (duplicate), `test/ledger.test.ts` |
| Abuse prevention | Per-IP limits on sign-up, login, ChainPay and demo transfers; per-payment and daily ChainPay caps; SSRF guard on provider URLs | `src/ratelimit.ts`, `src/limiter.ts`, `src/ssrf.ts` | `test/ratelimit.test.ts`, `test/ssrf.test.ts`, `test/chain-pay.test.ts` |
| Access control | Admin vs provider vs buyer; disputes/refunds need a signature from the paying wallet over `paywave-dispute:<id>:<commitment>`; provider can only see its own disputes | `src/auth.ts`, `src/disputes.ts`, `src/refunds.ts` | `test/disputes.test.ts`, `test/refunds.test.ts` |
| Reliability | Pending kept when confirmation is late; reconcile loop every 60 s; failure only after a clean pre-send error or 30 min without a receipt; refund checks balance before and after | `src/chain-pay.ts`, `src/refund-pay.ts` | `test/chain-pay.test.ts` |
| Mainnet safety | ChainPay refuses real-money chain ids | `src/chain-pay.ts` | `test/chain-pay.test.ts` |
| AI assistant | Key server-side only; input limits; per-IP rate limit and daily cap; AI-made SVG refused if it has scripts, external links or images | `src/assistant.ts` | `test/assistant.test.ts` |
| Secrets | `.env` and `.delivery-key` are never shipped; dedicated signing keys | `.gitignore`, `docs/DEPLOYMENT.md` | manual check of the zips |

| Secret scanning | `npm run secrets:scan` finds keys, tokens, `.env`, runtime data; runs in CI; never prints the secret | `scripts/secret-scan.mjs` | `test/security-tools.test.ts` |
| Key rotation | `npm run keys:rotate`, procedure in `docs/KEY-ROTATION.md` | `scripts/rotate-keys.mjs` | `test/security-tools.test.ts` |
| Dependency audit | `npm run audit:deps` (needs internet), in CI | `scripts/audit.mjs` | CI only: not run by the author |
| Escrow properties | Fuzz (12 properties x 1000 runs) and invariants (solvency, conservation, legal transitions) | `contracts/test/TaskEscrowFuzz.t.sol`, `TaskEscrowInvariant.t.sol` | `npm run foundry:fuzz` |
| Threat model | Actors, assets, STRIDE, known gaps | `docs/THREAT-MODEL.md` | n/a |
| Rate limits | free 60/min, login 5/min, register 5/h, API registration 5/h, feedback 5/h, assistant 10/min, ChainPay 5/min | `seller.ts` `makeLimiter` | `test/ratelimit.test.ts` |

Not covered: a professional audit, load testing, and the real Base Sepolia facilitator path.
