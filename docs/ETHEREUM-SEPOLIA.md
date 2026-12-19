# Ethereum Sepolia (chain id 11155111)

Paywave can take its x402 payments on **Ethereum Sepolia** with test USDC. Test tokens only. A mainnet id is refused by the facilitator
and by Pay Now.

## The one thing that is different from Base Sepolia
The public `https://x402.org/facilitator` supports Base Sepolia, not Ethereum Sepolia (docs.x402.org, Networks & Token Support).
So for Ethereum Sepolia you run **your own facilitator**: `npm run facilitator` (`facilitator.mjs`). It verifies the buyer's EIP-3009
signature and calls `transferWithAuthorization` on the token, paying the gas from its own wallet. Paywave defaults to
`http://127.0.0.1:4022` when `NETWORK=eip155:11155111`.

## Setup
1. Make four throw-away wallets (seller, buyer, facilitator gas, escrow verifier). Never reuse a wallet that holds real money.
2. Sepolia ETH for the facilitator wallet (and the buyer, if it sends transactions): any Sepolia faucet.
3. Test USDC for the buyer: https://faucet.circle.com (choose Ethereum Sepolia). Token: `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` (6 decimals).
4. `.env` (see `.env.example`):
```
NETWORK=eip155:11155111
RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
SELLER_ADDRESS=0x<seller wallet>
FACILITATOR_URL=http://127.0.0.1:4022
FACILITATOR_CHAIN_ID=11155111
FACILITATOR_PRIVATE_KEY=0x<gas wallet, not the seller key>
```
5. `npm run facilitator` (prints chain, token, EIP-712 domain, warns if the gas wallet has 0 ETH), then `npm run seller`.
6. Optional: deploy ReceiptLog and TaskEscrow with `npm run foundry:deploy-sepolia` (docs/FOUNDRY.md).
7. Pay Now on Sepolia: `CHAIN_PAY_CHAIN_ID=11155111`, `CHAIN_PAY_RPC`, `CHAIN_PAY_TOKEN` as for any chain (docs/CHAIN-PAY if present).

The seller reads the token's EIP-712 name/version from the chain at start-up (Circle's USDC: "USDC", "2") and sends the price as
`{amount, asset, extra}`, because the x402 SDK has no default token for this chain. Explorer links go to sepolia.etherscan.io.

## Rehearse it offline first
`npm run foundry:sepolia-rehearsal` starts a local anvil **with chain id 11155111** and puts the token at the Circle address, then prints
the `.env` lines (RPC_URL points at anvil). This tests every step except the real network. It is not the real Sepolia.

## Tested / not tested
Tested: network config and guards (unit tests); facilitator settings, mainnet refusal; anvil rehearsal with a real EIP-3009 settlement,
replay refusal and wrong-chain refusal; forge deploy on chain id 11155111.
**Not tested** (no npm registry or outbound network in the build sandbox): starting the real `seller.ts` or `facilitator.mjs` (viem and
@x402 packages were not installed), a payment on the real Ethereum Sepolia, Circle's real contract behaviour, Etherscan links in a browser,
the browser paywall on Sepolia. Run `npm run facilitator` and one payment on your machine to confirm.

## On-chain receipts and Pay Now on public test networks (Base Sepolia and Ethereum Sepolia)
- Receipts (ReceiptLog) now work on Base Sepolia and Ethereum Sepolia too. Deploy the contract with a dedicated throw-away key
  (`npm run foundry:deploy-sepolia`, or `contracts/` `npm run deploy` for Base Sepolia) and set `RECEIPT_LOG_ADDRESS` and
  `RECEIPT_LOG_PRIVATE_KEY` (the same key that owns the contract; it needs a little test ETH, one receipt = one transaction).
  The chain follows `NETWORK`. Mainnet ids are refused, and the key may not be the seller key. On the private chain 31338 nothing changes
  (`SELLER_ADDRESS`, unlocked account). A receipt that fails to send only logs a warning; the payment stays successful.
  With `ANCHOR_BLOCKS=on` the ledger block roots are anchored on that chain too (`npm run verify:anchors` reads them back).
- Pay Now on localhost (Ubuntu) now shows on chain 31338, 84532 or 11155111, whichever `CHAIN_PAY_CHAIN_ID` in that machine's `.env` says.
  A public test network needs `CHAIN_PAY_MODE=key` (or MetaMask); the Ubuntu and Railway `.env` files stay independent, so their payment histories do not mix.
- Tested: the config rules (`test/receipts-config.test.ts`, pure). Not tested: sending a receipt on a real Base Sepolia / Ethereum Sepolia
  (no network and no viem in the sandbox) and the local Pay Now widget in a browser.
