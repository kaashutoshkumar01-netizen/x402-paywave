# Task escrow (outcome-based payment)

`contracts/TaskEscrow.sol` holds a buyer's USDC for one task until delivery is confirmed. **25 Foundry tests pass** (`contracts/test/TaskEscrow.t.sol`). It is **not deployed to a public testnet**. It **is wired into the task routes**: pass `escrowId=0x...` to `/v1/tasks/run` and the seller checks the escrow on-chain first, runs the task, then (only if fully completed) confirms delivery with the receipt digest. `POST /tasks/escrow/confirm` retries a failed confirmation from the signed receipt. Tested end to end on a real local chain (anvil + the real contract), not on Base Sepolia. x402 still pays the small tier fee immediately; the escrow holds the task payment separately. Set `ESCROW_ADDRESS` and a dedicated `ESCROW_VERIFIER_PRIVATE_KEY`; the seller refuses to start with escrow on a mainnet network. Deploy to Base Sepolia first (`cd contracts && npm install && npm run deploy-escrow`).

## Flow
1. Buyer `open(taskId, provider, token, amount, deadline)`: USDC moves into the contract (buyer approves first).
2. Paywave runs the task and signs the delivery receipt. The verifier wallet calls `confirmDelivery(taskId, receiptDigest)`. `receiptDigest` is `src/delivery.ts` `receiptDigest(receipt)`, so anyone can recompute the hash from the receipt and check it on-chain.
3. A challenge window starts (default 1 day). The buyer may `dispute`. If not, anyone calls `release` and the provider is paid.
4. A dispute is decided by the verifier with `resolve(taskId, toProvider)`: any split, 0 = full refund.

## Nothing can be stuck
| Situation | Way out |
|---|---|
| Provider never delivers | buyer `refund` after the deadline |
| Provider gives up | provider `providerRefund` |
| Verifier never decides a dispute | buyer `refund` after 14 days |
| Deadline passed but verifier tries to confirm | refused (`TooLate`) |

## Honest limits
- The verifier key decides disputes: a visible centralisation. A production version would use a multi-sig or an arbitration protocol.
- The receipt is signed ed25519 off-chain and the chain stores only its hash, so the contract trusts the verifier's word that delivery happened. The hash lets the buyer prove what was claimed.
- No fee, no ERC-20 fee-on-transfer support, USDC-style tokens only.
- Partial or halted tasks do not confirm delivery: the escrow stays Open and the buyer refunds after the deadline.
- Not audited. Testnet only.

## Run the tests
```
mkdir -p /tmp/fproj/src /tmp/fproj/test && cp contracts/TaskEscrow.sol /tmp/fproj/src/
sed 's#"../TaskEscrow.sol"#"../src/TaskEscrow.sol"#' contracts/test/TaskEscrow.t.sol > /tmp/fproj/test/TaskEscrow.t.sol
cd /tmp/fproj && forge test --via-ir --evm-version cancun
```
