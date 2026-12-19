# Decentralization: many independent witness nodes

Paywave is one operator's service, so it cannot honestly be called "fully decentralized". What it can do is make cheating **detectable by many independent parties**. That is what witness nodes and the on-chain anchor are for.

## Three layers
1. **Hash-chained ledger** (always on). Every paid call is an entry in a block; blocks are chained by hashes and each has a Merkle root. A naive edit breaks the chain.
2. **Witness nodes** (`npm run witness`, any number). A witness keeps its own copy of the ledger on its own machine, run by anyone (teacher, classmates, other companies). It only appends. If the source later shows a different history (even a fully re-hashed, perfectly valid forged chain), every witness that already holds the original refuses it, raises a **FORK alarm** and keeps the honest copy. Witnesses also compare heads with each other and report a quorum (more than half of all configured nodes agree).
3. **On-chain anchor** (`ANCHOR_BLOCKS=on` plus the ReceiptLog contract). Each block's Merkle root is written to the blockchain, where the operator cannot change it. `npm run verify:anchors` rebuilds everything from the server's ledger and the chain, with no trust in the server or in any witness.

## Run witnesses
```bash
# a witness that copies from the Paywave server
WITNESS_NAME=alice WITNESS_PORT=4101 WITNESS_SOURCE=http://localhost:4021 \
WITNESS_PEERS=http://localhost:4102,http://localhost:4103 npm run witness
# more witnesses: bob on 4102 and carol on 4103 (a witness can also copy from another witness)
WITNESS_NAME=bob   WITNESS_PORT=4102 WITNESS_SOURCE=http://localhost:4101 WITNESS_PEERS=http://localhost:4101,http://localhost:4103 npm run witness
```
Open `http://localhost:4101/witness/status`: number of blocks, head hash, `fork` (null when all is well), each peer's state (`agree`, `behind`, `ahead`, `forked`, `unreachable`) and `network.quorum`. Add `LOCAL_RPC` and `RECEIPT_LOG_ADDRESS` to also see how many blocks are anchored on chain, or mismatched.

## Check on chain, trusting nobody
```bash
npm run verify:anchors -- --server http://localhost:4021 --rpc http://127.0.0.1:8548 --contract 0xReceiptLogAddress --entry 12
```
It prints each block as `ANCHORED`, `NOT ANCHORED` or `MISMATCH`, and for one entry checks both its Merkle proof and its block's root against the chain. Exit code 1 on any mismatch.

## What is and is not decentralized
| Part | Status |
|---|---|
| Who can verify the history | Anyone, with `verify:anchors` or a witness. |
| Number of independent copies | As many witnesses as people run. |
| Who can rewrite history unnoticed | Nobody, once a block is anchored or witnessed. Before that (the newest unsealed entries and unwitnessed blocks) the operator can. |
| Who settles payments | The facilitator the owner configures. Not decentralized. |
| Who runs the API marketplace and accounts | One operator (a cluster of servers, see MULTI-SERVER.md). |
| Who decides disputes and refunds | The admin. Not decentralized. |
| Block production | One operator. Witnesses do not vote on new blocks; they verify and keep copies. |

A real next step would be on-chain provider registry, several independent facilitators, and an on-chain dispute contract after an external audit. Those are not built.

## Tested
`test/witness.test.ts`: 20 witness nodes over real HTTP; all copy and agree; a valid re-hashed forgery of block 2 is caught by every witness; the new witness that only sees the forgery has no quorum; restart keeps the copy. `test/anchor-verify.test.ts`: on a real local blockchain (Foundry anvil) with the real ReceiptLog contract, blocks are found anchored, not anchored, and mismatched. Not tested: witnesses on separate machines or over the internet, and a live public testnet.

See also [DECENTRALIZED-NODES.md](DECENTRALIZED-NODES.md): how many nodes, where to run them, which blockchain, and the PoW/PoS simulation.
