# Decentralized nodes: how many, where, and on which blockchain

## 1. What "decentralized" means (the idea to explain)
In a real blockchain **no single machine is trusted**. Every node:
1. receives transactions and keeps its **own mempool** (a waiting room of unconfirmed transactions) after checking each one itself (signature, nonce, balance);
2. a block is built from valid mempool transactions;
3. **consensus** decides whose block counts and makes cheating expensive:
   - **Proof of Work (PoW):** the block hash must start with many zeros; finding it costs real computing work (Bitcoin).
   - **Proof of Stake (PoS):** a validator chosen in proportion to its locked stake proposes, and validators holding more than 2/3 of the stake sign it (Ethereum since 2022).
4. **every node re-verifies the block by itself** (hash, work or signatures, every transaction). Only if all checks pass does a node accept it. A bad block is ignored by the honest majority.

That is why a blockchain needs **many nodes**: one node can be lied to, but a lie has to fool every other node's own checks.

## 2. What Paywave has now
| Piece | What it gives | Where |
|---|---|---|
| Several seller servers on one database | availability, one shared audit ledger | `docs/MULTI-SERVER.md` |
| Witness nodes (any number) | independent copies of the audit ledger; fork alarm | `docs/DECENTRALIZATION.md`, `npm run witness` |
| `verify:anchors` | check ledger roots on an EVM chain without trusting anyone | `npm run verify:anchors` |
| **`minichain` simulation** | a multi-node blockchain you can run and explain: mempool, PoW, PoS, every node verifying | `npm run minichain`, `src/minichain.ts` |

## 3. Which blockchain? The EVM chains this project already uses
Paywave's contracts (ReceiptLog, TaskEscrow) and payments (test USDC, EIP-3009, MetaMask, viem) are **EVM**. Keep them there; changing the chain type would mean rewriting the payment layer.

| | Hardhat node (local, chain 31338) | Base Sepolia (public testnet, Railway) |
|---|---|---|
| Multi-node? | **No.** One process, blocks on demand | Yes: a public network run by many parties (you do not run its validators) |
| Decentralized? | No. It is a simulator for development and demos | More, but Base orders transactions through one sequencer (operated by Coinbase) and is secured by Ethereum's Sepolia test network |
| Role in Paywave | development, tests, the class demo on one PC | the public anchor: roots written here cannot be changed by the Paywave operator |

Practical answer for "where do we add nodes":
- **Do not add nodes to the Hardhat chain.** Several Hardhat nodes are several separate chains, not one network.
- **Add decentralization around the chain:** many **witness nodes** (copies of the ledger), the **block roots anchored on Base Sepolia**, and **`verify:anchors`** so anyone can check without trusting Paywave.
- **To demonstrate how a multi-node blockchain itself works** (mempool, PoW, PoS, every node verifying), use `npm run minichain`.
- A private multi-node EVM network (for example several go-ethereum nodes with proof-of-authority) is possible later, but it is **not built or tested here**.

PoW and PoS in this project are shown **only in the simulation**. Ethereum itself uses PoS; running a real PoS validator needs 32 ETH, so it is not realistic for a class project.

## 4. How many nodes?
| Goal | Nodes | Why |
|---|---|---|
| Show a multi-node chain (simulation) | **4-7** | a voting network needs n >= 3f+1 nodes to survive f faulty ones: 4 survive 1, 7 survive 2, 10 survive 3 |
| Witness nodes (copies of the ledger) | **as many as you like; 3-10 is plenty** | each is a small Node process, only HTTP needed |
| Paywave seller servers | 2-3 (no upper limit) | availability, not trust |
| PoW or PoS on a *public* network | hundreds or thousands | security comes from work or stake spread over many parties |

**Recommended for the PBL:** 2-3 seller servers on one shared database, **5 witness nodes**, block roots anchored on Base Sepolia, and the `minichain` demo for explaining PoW/PoS. A node count only means something when the nodes are run by **different parties on different machines**; five processes on one laptop show the mechanism but are one operator.

## 5. Where do the nodes run?
| Option | Cost | Independence | Notes |
|---|---|---|---|
| Several terminals on your Ubuntu machine | free | low (one machine, one operator) | best for the demo and tests |
| Several VMs: Oracle Cloud always-free, AWS/GCP/Azure free or student credits | free to low | medium (different clouds, one owner) | witnesses need one open HTTP port |
| Team members' / classmates' laptops over **Tailscale** or ZeroTier (a private network, no port forwarding) | free | **high** (different people and machines) | each person runs 1 witness with `WITNESS_SOURCE` pointing at the Paywave server |
| Railway / Render / Fly | free to low | medium | one service per witness |
| Raspberry Pi / spare PCs | free | medium-high | good for a live demo table |

## 6. Step by step
```bash
# 1) The teaching demo (no setup): 5 nodes, mempool, PoW, PoS, fork, a cheater refused
npm run minichain

# 2) Several seller servers (see docs/MULTI-SERVER.md)
export DATABASE_URL=postgres://... SESSION_SECRET=$(openssl rand -hex 32)
PORT=4021 npm run seller      # terminal 1
PORT=4022 npm run seller      # terminal 2

# 3) Five witness nodes (each in its own terminal, or on different machines)
WITNESS_NAME=w1 WITNESS_PORT=4101 WITNESS_SOURCE=http://localhost:4021 WITNESS_PEERS=http://localhost:4102,http://localhost:4103,http://localhost:4104,http://localhost:4105 npm run witness
# ... w2 on 4102 (peers: the other four), w3 on 4103, w4 on 4104, w5 on 4105
curl localhost:4101/witness/status   # "fork": null, network.quorum: true

# 4) Anchor the block roots on the chain, then check without trusting anyone
ANCHOR_BLOCKS=on (and RECEIPT_LOG_ADDRESS, SELLER_ADDRESS on the Hardhat chain)
npm run verify:anchors -- --server http://localhost:4021 --rpc http://127.0.0.1:8548 --contract 0x... --entry 12
```
Demo of the point: stop the leader seller server (another takes over in about 15 seconds); change a block in the database and watch every witness raise a FORK alarm while `verify:anchors` prints MISMATCH.

## 7. The teaching simulation (`npm run minichain`)
Runs 5 nodes in one process. Each node has its own chain and mempool; they exchange only copied messages. The demo shows: a transaction told to one node reaching every mempool; a node mining a PoW block that all others re-verify; a cheater's block (genuine PoW, but overspending) refused by every honest node; a network split and the heavier chain winning; PoS with stake-weighted proposers, rounds when a proposer is silent, and 2/3 attestations (no block when less than 2/3 of the stake can talk, and a validator never signs two blocks at one height); and a Paywave ledger block root stored by all nodes. `test/minichain.test.ts` checks each of these. It is a simulation to explain the ideas, not a production blockchain.

## 8. Tested and not tested
- Tested: `test/minichain.test.ts` (10 tests), `test/witness.test.ts` (20 witnesses over real HTTP), `test/anchor-verify.test.ts` (real local EVM chain with the real ReceiptLog contract), `test/cluster.test.ts` (real PostgreSQL 16, up to 6 server processes).
- Not tested: witnesses on separate machines, the real `seller.ts` with several servers, a live Base Sepolia anchor, and any private multi-node EVM network.
