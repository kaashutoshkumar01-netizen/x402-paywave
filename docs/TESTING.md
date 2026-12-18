# Testing

`npm test` runs `node --test test/*.test.ts`. Last run in the build sandbox: 165 tests, 163 pass, 0 fail, 2 skipped (they need Postgres).

Real-chain tests (ChainPay transfers, late confirmation, refund) start `anvil` if it is installed and skip otherwise.

Not tested here: `seller.ts` start-up, Base Sepolia, MetaMask against a real `/gw` paywall, the `railway-chain` Docker image. Please run these once on your machine; see docs/DEPLOYMENT.md and docs/RAILWAY-CHAIN-PAY.md.
