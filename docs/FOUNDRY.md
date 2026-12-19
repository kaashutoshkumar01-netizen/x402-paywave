# Foundry in Paywave (anvil + forge)

Foundry gives Paywave a fast local EVM chain (`anvil`), a test runner (`forge test`) and a deploy tool (`forge script`).
Everything here is **testnet / local only**. `TaskEscrow` is unaudited.

## Install
```bash
curl -L https://foundry.paradigm.xyz | bash
foundryup
anvil --version && forge --version && cast --version
```

## 1. Contract tests
```bash
npm run foundry:test          # = cd contracts && forge test   (ReceiptLog 2 tests, TaskEscrow 25 tests)
```
`contracts/foundry.toml` pins solc 0.8.28, `via_ir = true`, `evm_version = "cancun"` (TaskEscrow needs via-IR).

## 2. One command: anvil + deploy + .env lines
```bash
npm run foundry:up                               # private chain id 31338, port 8548, MockUSDC, ReceiptLog, TaskEscrow
npm run foundry:sepolia-rehearsal                # anvil with chain id 11155111 (see docs/ETHEREUM-SEPOLIA.md)
node scripts/foundry-up.mjs --env-file .env.foundry   # also write the lines to a git-ignored file (mode 600)
```
What it does: starts anvil, creates **random throw-away wallets** (deployer, seller, buyer, facilitator, verifier), funds them with
anvil test ETH, runs `contracts/script/Deploy.s.sol` through `forge script --broadcast`, reads the deployed addresses and prints the
`.env` lines. Keys are printed once and are not stored unless you pass `--env-file`. Keep the terminal open: Ctrl-C stops anvil.

Then, in more terminals: `npm run facilitator`, then `npm run seller` (copy the printed lines into `.env` first).

## 3. The deploy script
`contracts/script/Deploy.s.sol` is driven by environment variables (see its header): `DEPLOY_MOCK_USDC`, `MOCK_HOLDER`, `MOCK_SUPPLY`,
`DEPLOY_RECEIPT_LOG`, `DEPLOY_ESCROW`, `ESCROW_VERIFIER` (a dedicated address, required), `ESCROW_WINDOW`. It **refuses mainnet chain ids**.
Deploying to Ethereum Sepolia (no mock token, the real Circle test USDC is used):
```bash
export SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
export DEPLOYER_PRIVATE_KEY=0x...        # throw-away wallet with Sepolia ETH. Never a wallet that holds real funds.
export ESCROW_VERIFIER=0x...             # address of ESCROW_VERIFIER_PRIVATE_KEY (a dedicated key)
npm run foundry:deploy-sepolia           # add --verify --etherscan-api-key $KEY to verify on Etherscan
```

## 4. What was tested here, and what was not
Tested (real anvil 1.x / forge 1.5.1): 27 forge tests; `forge script` deploy on chain ids 31338 and 11155111; EIP-3009 `transferWithAuthorization`
signed with `cast`, settled, replay refused, wrong-chain signature refused (`test/foundry-sepolia.test.ts`).
Not tested: `forge script` against the real Ethereum Sepolia, Etherscan verification, Windows. In the test sandbox solc was supplied offline
(`FORGE_EXTRA="--use <solc> --offline"`); on your machine forge downloads solc 0.8.28 itself.
