# HTTP API (free routes unless marked)

| Route | Purpose |
|---|---|
| `GET /stats` | Totals, prices, network (`chainId`, `networkLocal`, `rpcUrl`, `usdcAddress`) and the `earnings` check (log vs ledger vs verified vs on-chain) |
| `GET /chain-pay/config` | Whether ChainPay is on, network, limits ($0.001 to $0.02, $0.10/day), MetaMask/Auto settings |
| `POST /chain-pay` | Automatic-wallet test payment. Body `{to, amountUsd}`, header `Idempotency-Key`. 201 paid, 202 pending, 502 not paid |
| `POST /chain-pay/verify` | MetaMask: body `{txHash}`. The server checks the transfer on chain and records it once |
| `GET /chain-pay` | Recent payments with status, tx hash, block, explorer link, ledger entry |
| `GET /chain-pay/:id` | One payment |
| `GET /chain-pay/:id/verify` | "Verify on chain": asks the chain again; returns `{verified, reason, block}` |
| `GET /settlements` | Settled payments (ChainPay ones included) |
| `GET /receipts` | On-chain receipt log (when ReceiptLog is configured) |
| `POST /disputes`, `POST /refunds/request` | Signed by the paying wallet over `paywave-dispute:<id>:<commitment>` / `paywave-refund:<id>:<commitment>` |
| Paid routes (`/v1/...`, `/gw/<apiId>`) | x402: 402 with price, pay, retry; response carries `X-Receipt-Commitment` |

Errors are JSON `{error}` with a plain sentence. Status codes: 400 bad input, 404 not found, 422 transfer rejected, 429 rate limit, 502 upstream/chain problem.
