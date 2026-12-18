# Deployment: from your laptop to a public API

Order matters. Finish each stage before the next.

## Stage A: testnet (Base Sepolia), safe
1. `npm install`, `npm run setup`, `npm run doctor`. Fund the buyer with Base Sepolia ETH and USDC from faucets.
2. Deploy `contracts/ReceiptLog.sol` (see contracts/README). Set `RECEIPT_LOG_ADDRESS`, `SELLER_PRIVATE_KEY` (a dedicated low-value key), `ANCHOR_BLOCKS=on` if you want Merkle roots on-chain.
3. `npm run seller`, then `npm run buyer` and pay each of the 6 routes. For each, open the tx on https://sepolia.basescan.org (the dashboard links it) and `GET /verify-tx/<hash>`.
4. Test the gateway: run `examples/provider-endpoint.mjs`, set `ALLOW_HTTP_PROVIDERS=on SHOW_EMAIL_TOKENS=on` locally, register and verify an API, approve it as `ADMIN_EMAIL`, pay it.

## Stage B: Render (testnet, public)
1. Push to GitHub (never commit `.env`). Render -> New -> Blueprint -> pick the repo (`render.yaml`).
2. Set `SELLER_ADDRESS`, `ADMIN_EMAIL`. `SESSION_SECRET` is generated. Render's disk is ephemeral. The blueprint creates a PostgreSQL database and sets `DATABASE_URL`, so the registry, ledger and payments are stored there. The dashboard's payment log is also loaded from PostgreSQL. Add a Render Key Value (Redis) instance and set `REDIS_URL` for shared rate limits.
3. Check `/health`, the dashboard and one paid call.

## Stage C: Base Mainnet (REAL money). Do not skip steps
1. A production facilitator that supports Base Mainnet (for example Coinbase CDP; check its current eligibility, schemes and fees). The public x402.org facilitator is testnet only and Paywave refuses to start with it on mainnet.
2. Set `NETWORK=eip155:8453`, `FACILITATOR_URL=<yours>`, `CONFIRM_MAINNET=yes`, a private `RPC_URL`, and a fresh seller wallet (hardware or managed secrets). Never reuse a testnet key.
3. First test with a payment of about $0.001, verify it on https://basescan.org, and run `/verify-tx`.
4. Before opening to outside providers: confirm PostgreSQL backups, set `REDIS_URL`, `MAIL_WEBHOOK_URL`, `METRICS_TOKEN`, and watch `/admin/alerts`.
5. Use `FACILITATOR_AUTH=cdp` with `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` if you choose Coinbase CDP.

## Backups
`npm run backup` (needs `pg_dump` of the same major version as the server). `npm run backup -- restore <file>` with `RESTORE_CONFIRM=yes`. `.github/workflows/backup.yml` runs it nightly if you add the `DATABASE_URL` secret. Also enable your host's automatic database backups.

## Ubuntu localhost vs Railway (same code, two separate deployments)
- Ubuntu: `npm run seller` (port 4021) and `node paywave-dashboard-proxy.mjs` (port 8083, serves `public/` and forwards the rest). Chain: Hardhat 31338.
- Railway: the Dockerfile runs `seller.ts`. For real tx hashes set the `CHAIN_PAY_*` variables in docs/RAILWAY-CHAIN-PAY.md.
- The two keep separate payment histories; nothing is forwarded between them. The dashboard wallet panel follows `/stats` (`walletNet`), so each shows its own chain.
- After deploying, open `/stats`: `earnings.notes` should be empty; if not, it says which numbers disagree.
