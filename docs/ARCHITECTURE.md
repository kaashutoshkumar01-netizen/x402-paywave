# Architecture

```
Browser (public/*.html, paywave-lib.js, theme.js)
   │  /stats  /chain-pay  /receipts  /disputes  /refunds
seller.ts  (Express: routes + wiring only)
   ├─ src/chain-pay.ts      test-USDC transfers, idempotency, caps, reconcile
   ├─ src/chain-ledger.ts   ChainPay payment → audit-ledger entry + settlement
   ├─ src/refund-pay.ts     refund transfer + balance check
   ├─ src/earnings.ts       compare log / ledger / verified / on-chain
   ├─ src/ledger.ts, merkle.ts, commit.ts   hash-chained audit ledger, receipts
   ├─ src/disputes.ts, refunds.ts, settlements.ts
   ├─ src/providers.ts, gateway.ts, catalog.ts, services*.ts   marketplace + APIs
   └─ src/auth.ts, ratelimit.ts, ssrf.ts, guard.ts   access control and abuse limits
contracts/   MockUSDC, TaskEscrow (testnet only)    railway-chain/   private chain for Railway
```

Payment lifecycle (ChainPay): request → validate → idempotency check → send tx → `pending` (tx hash known) → receipt → `settled` → ledger entry + settlement → sealed in a block → proof, dispute, refund possible. A timeout leaves it `pending`; reconcile settles it later or fails it after 30 minutes with no receipt.

Ubuntu local (Hardhat 31338) and Railway are separate: payment histories are never forwarded or merged. The same `public/` files run on both; the network shown comes from `/stats`.
