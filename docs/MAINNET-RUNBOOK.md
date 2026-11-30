# Mainnet runbook (real money). Only you can do the payment steps

Paywave cannot make a mainnet payment for you: it needs your wallet and real USDC. This runbook is the safe order.

1. Finish everything on testnet first (docs/DEPLOYMENT.md, stage A and B).
2. Choose a production facilitator that supports Base Mainnet (for example Coinbase CDP). Check its current eligibility, fees and supported schemes yourself.
3. Create a NEW seller wallet for mainnet (never reuse a testnet key). Keep the key in your host's secret store, never in git.
4. Set in the host's environment: `NETWORK=eip155:8453`, `CONFIRM_MAINNET=yes`, `FACILITATOR_URL=...` (or `FACILITATOR_AUTH=cdp` with the CDP keys), `SELLER_ADDRESS`, `RPC_URL` (a private RPC), `NODE_ENV=production`, `SESSION_SECRET`, `DATABASE_URL`, `REDIS_URL`, `ADMIN_EMAIL`, `CORS_ORIGIN`, `METRICS_TOKEN`, `MAIL_WEBHOOK_URL`.
5. Run `npm run preflight`. It checks the chain id, the USDC contract (code, decimals, symbol) and every production safeguard. Do not continue while any line says FAIL.
6. Start the seller. Fund a small buyer wallet with about $1 of USDC on Base.
7. Make ONE tiny payment: `npm run buyer -- "/v1/data/validate?type=email&value=a@b.co"` (about $0.001).
8. Verify it three ways: the transaction link on the dashboard opens https://basescan.org; `GET /verify-tx/<hash>?to=<SELLER_ADDRESS>` returns all checks true; the payment shows `settled` in `/stats` (`paymentsByStatus`) and `/admin/alerts` is empty.
9. Only then open the site to others. Take a database backup (`npm run backup`) and confirm your host's automatic backups are on.

## Solana (optional)
Needs `npm i @x402/svm`, a facilitator that supports Solana, `SOLANA_PAY_TO` and `SOLANA_NETWORK` (`devnet` by default). Repeat the same runbook on devnet first. Buyers use a Solana x402 client (this project's buyer scripts are Base only). `/verify-tx/<signature>` checks a Solana payment from the cluster's RPC. Solana support is written from the x402 documentation and was not run.

## If something looks wrong
Stop the service (suspend providers with the admin API), keep the database, read `/admin/alerts` and `/admin/audit`, and compare the dashboard with BaseScan. A payment is real only if the chain says so.
