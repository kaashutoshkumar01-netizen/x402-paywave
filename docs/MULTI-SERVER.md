# Running many Paywave servers (multi-server)

Any number of Paywave seller servers can run side by side behind a load balancer. There is no limit of two: the lock and leader logic is written for N servers and is tested with 6 server processes and an 8-way leader election (see `test/cluster.test.ts`).

## What you need
1. One shared **PostgreSQL** database: set the same `DATABASE_URL` on every server. (Cluster mode is switched on automatically when a database is set. `CLUSTER=off` turns it off.)
2. The same **`SESSION_SECRET`** on every server (sign-in tokens are signed, not stored, so any server accepts them).
3. The same wallet, contract and signing settings (`.env`) on every server. Keep keys in your host's secret store.
4. Recommended: **`REDIS_URL`**, so rate limits and caps are counted across all servers instead of per server.
5. A load balancer with a health check on `/health`. `GET /cluster` shows which server you reached and whether it is the leader.

## How it works (`src/cluster.ts`)
| Problem with several servers | What Paywave does |
|---|---|
| Two servers add to the ledger at once and break the hash chain | The ledger is a shared document. Every change is: lock, read the newest copy, change it, save, unlock. Entry ids and blocks stay in one order. |
| The provider registry (accounts, APIs, usage) overwritten by another server | Same shared document. Requests that change it (`/auth/*`, `/provider/*`, `/admin/*`, `/disputes*`) run inside the lock. |
| The settlement log differs per server | Shared document too. |
| Two Pay Now payments at the same time on two servers (daily cap, duplicate check, wallet nonce) | Pay Now runs under one cluster-wide lock, so the cap and the duplicate check are exact and the test wallet's nonce never collides. |
| Background jobs run on every server (sealing blocks, reconcile of pending payments, provider health checks, block anchoring) | One **leader** runs them. The leader holds a lease row renewed every 5 s. If it crashes, another server takes over when the lease expires (15 s). |
| Payment replay | Unchanged: the token contract rejects a reused EIP-3009 nonce on chain, and payments carry a unique idempotency key in PostgreSQL. |
| A server crashes while holding a lock | The lock has a time limit (`CLUSTER_LOCK_TTL_MS`, default 15 s); the others continue. |

Time always comes from the database clock, so servers with different clocks cannot break a lock.

## Chain transactions with a cluster
Only the leader sends chain transactions for the audit ledger. With `ANCHOR_BLOCKS=on` the leader writes each sealed block's Merkle root to the ReceiptLog contract exactly once and in order (finished heights are kept in the database). Per-call on-chain receipts are not sent in cluster mode (the block root covers every payment and each payment can be proven with a Merkle proof), so servers never fight over the seller wallet's nonce.

## Known limits (read before you rely on it)
- Reads can be about one second old on a server that did not handle the write. Sign-in right after sign-up on a different server may need a retry within that second.
- Dynamic price (demand multiplier) and the live terminal (SSE) are per server: each shows the calls that server handled.
- A request that holds the registry lock (for example a provider "verify my API" call that waits for an outside website) blocks other registry changes for its duration, up to 15 s.
- Disputes and refunds are stored per record in PostgreSQL and changed one request at a time; they are not behind the cluster lock apart from the registry audit entry.
- PostgreSQL itself is one database. For high availability use a managed database with a standby. This is multi-server, not a multi-database system.
- Not tested here: the real `seller.ts` start-up with two servers, Railway replicas, and a live Base Sepolia payment through two servers. The lock, leader, shared ledger and shared settlement code were tested on a real PostgreSQL 16 with separate processes.

## Try it locally
```bash
export DATABASE_URL=postgres://user:pass@localhost:5432/paywave SESSION_SECRET=$(openssl rand -hex 32)
PORT=4021 npm run seller      # terminal 1
PORT=4022 npm run seller      # terminal 2 (and 4023, 4024 ... as many as you like)
curl localhost:4021/cluster   # {"enabled":true,"node":"...","leader":true,...}
curl localhost:4022/cluster   # "leader":false
```
Stop the leader (Ctrl+C): within about 15 s another server reports `"leader":true`.
