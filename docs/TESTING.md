# Testing

`npm test` runs `node --test test/*.test.ts`. Last run in the build sandbox: 165 tests, 163 pass, 0 fail, 2 skipped (they need Postgres).

Real-chain tests (ChainPay transfers, late confirmation, refund) start `anvil` if it is installed and skip otherwise.

Not tested here: `seller.ts` start-up, Base Sepolia, MetaMask against a real `/gw` paywall, the `railway-chain` Docker image. Please run these once on your machine; see docs/DEPLOYMENT.md and docs/RAILWAY-CHAIN-PAY.md.

## Multi-server and witness tests
- `test/cluster.test.ts` runs the lock, leader election and shared ledger on a REAL PostgreSQL, including 2 and 6 separate server processes. Set `PWTEST_PG="-h /tmp -p 45432 -U postgres -d paywave"` (any psql connection options for a scratch database with `database/schema.sql` applied). Without it these tests are skipped.
- `test/witness.test.ts` starts 20 witness nodes over real HTTP and checks that a valid re-hashed forgery is caught by all of them.
- `test/anchor-verify.test.ts` deploys the real ReceiptLog contract on a local Foundry anvil chain and checks anchored / not anchored / mismatched blocks (skipped without Foundry).

## Foundry and Ethereum Sepolia tests
`test/foundry-sepolia.test.ts` needs anvil/forge/cast (skipped without them; set `FOUNDRY_BIN=<dir>` if they are not on PATH).
`test/facilitator-config.test.ts` and the Sepolia cases in `test/networks.test.ts` are pure. `npm run foundry:test` runs the Solidity tests.

## Zip 5 tests
- `npm run e2e`: real Chromium against the demo server (needs `npm i -D playwright && npx playwright install chromium`). 19 checks: 10 pages without JavaScript errors, phone width, status page, feedback form, dashboard numbers.
- `npm run foundry:fuzz` (and `npm run foundry:test` for everything): TaskEscrow fuzz and invariants.
- `test/status.test.ts`, `test/feedback.test.ts`, `test/security-tools.test.ts`: pure unit tests.
## Zip 6 tests (trust and proof)
- `test/provider-trust.test.ts` (attack scenarios: fresh-wallet spam, provider ring, self-dealing, wash trading, whale, disputes, cold start, decay, properties) and `npm run trust:sim` (10,000 spam wallets vs. naive ranking).
- `test/binding.test.ts`: signed delivery binding (substitution, tamper, other payer, replay, wrong key, expiry).
- `test/onchain-audit.test.ts` (fakes) and `test/onchain-audit-anvil.test.ts` (a real EIP-3009 settlement on local anvil, re-read over JSON-RPC; skipped without Foundry).
- `test/trust-compare.test.ts` (five ranking methods under the same attacks), `npm run trust:compare`; `test/pilot-report.test.ts`, `npm run pilot:report`.
- `test/agent-guard.test.ts`: challenge policy, per-host budget, lost-response rule.
- Not run here: `seller.ts` start-up with the new routes (`/trust`, `/settlements/verification`, the `X-Paywave-Binding` header) and `buyer.ts` against a live seller; only `node --check` was possible. Run `npm run seller`, pay once with `npm run buyer`, then open `/trust.html`.
- CI: `.github/workflows/ci.yml` (tests with PostgreSQL, forge, e2e, secret scan, npm audit). Not run by the author.

## Sign in and sign up
`node --test test/password-reset.test.ts` checks forgot password: one-time link, 30-minute expiry, only a hash stored, weak password refused, one request per minute, older sessions ended, trusted link address. `node --test test/auth-gate.test.ts` checks the gate rules and the "next page" check. The login and signup pages are in the Playwright run (`node e2e/run.mjs`): they load without errors and do not scroll sideways on a phone. The full sign-up, sign-in, verification and gate flow was run in Chromium against a stub server that uses the real `Registry`, session and gate code; `seller.ts` itself needs `npm install` (express) and was only syntax-checked here, so run `npm run seller` and try it once.

## QR payments
`node --test test/invoices.test.ts test/qr.test.ts`. The Receive and Pay pages were run in Chromium against a stub server that uses the real `Invoices` class and a fake chain and fake wallet: create a request, decode the QR image back to the link, pay from a phone-size page, wrong amount refused, no-wallet page, invalid link, HTML in a label, phone width. Real wallets and `seller.ts` itself need your own try: see `docs/QR-PAYMENTS.md`.
