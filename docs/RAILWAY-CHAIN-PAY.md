# Railway Pay Now on a real chain (test tokens only)

Pay Now on the Railway dashboard sends a real token transaction and shows its hash. Two payment methods, one card, one history:

| Method | Who signs | Needs |
|---|---|---|
| MetaMask (default) | the user, in MetaMask | `CHAIN_PAY_METAMASK=on`, receiver wallet, a chain MetaMask can reach |
| Automatic wallet | the server's TEST wallet | private chain: nothing secret. Base Sepolia: a throwaway key as a Railway secret |

Rules (enforced in `src/chain-pay.ts`, tested on a real anvil chain):
- Paid = receipt success AND (automatic: receiver balance rose by the amount) / (MetaMask: the Transfer log of the test token to the platform wallet). Failed or reverted = NOT paid, never in Recent Payments.
- One idempotency key (automatic) or one tx hash (MetaMask) counts once. Double clicks and retries cannot pay twice.
- $0.001 to $0.02 per payment, $0.10 per day for both methods together (`CHAIN_PAY_DAILY_CAP_MICRO`).
- Settled payments are stored in the `chain-payments-v1` document (PostgreSQL) and added to the payment log, so Recent Payments, paid calls and earnings include them.
- Mainnet chain ids are refused. Ubuntu localhost (31338) and its Pay Now are untouched.

## Option A: private chain on Railway (free, no faucet)
1. New Railway service from the folder `railway-chain/` (Dockerfile). Give it NO public domain. Name it `chain`.
2. Its deploy logs print `CHAIN_PAY_TOKEN=0x...`. Chain id 31339 (not 31338).
3. Seller service variables:
```
CHAIN_PAY=on
CHAIN_PAY_MODE=unlocked
CHAIN_PAY_RPC=http://chain.railway.internal:8545
CHAIN_PAY_CHAIN_ID=31339
CHAIN_PAY_TOKEN=<from the chain logs>
CHAIN_PAY_SENDER=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```
This chain is worthless and restarts empty; the token is redeployed with the same address and the sender is refunded with test funds at start. Automatic wallet only (MetaMask cannot reach an internal RPC).

## Option B: Base Sepolia testnet
1. Make a NEW throwaway wallet. Fund it with Base Sepolia ETH (gas) and Base Sepolia test USDC from a faucet. Never use a wallet with real money.
2. Seller service variables (the key is a Railway secret, never in git, never in a VITE_ variable):
```
CHAIN_PAY=on
CHAIN_PAY_MODE=key
CHAIN_PAY_PRIVATE_KEY=<throwaway test key>
CHAIN_PAY_RPC=https://sepolia.base.org
CHAIN_PAY_CHAIN_ID=84532
CHAIN_PAY_TOKEN=0x036CbD53842c5426634e7929541eC2318f3dCF7e
CHAIN_PAY_METAMASK=on
CHAIN_PAY_RECEIVER=<platform wallet address, can be SELLER_ADDRESS>
CHAIN_PAY_PUBLIC_RPC=https://sepolia.base.org
```
The key must not equal SELLER_ADDRESS. The user's MetaMask needs a little Base Sepolia ETH and test USDC too.
One seller serves one chain. For Option A and B at the same time, run two seller services.

## Not tested (be honest in the viva)
The unit tests and the browser test (both methods, with a fake MetaMask) ran against a real local anvil node. NOT run: `seller.ts` itself with the real express and viem packages, the `railway-chain` Docker image, Base Sepolia, a real MetaMask. Use one instance (the daily limit lock is in-process).

## Provider page
`public/provider.html` now has the missing `authMsg` line, so Create / Log in show their result (account created, rate limit, wrong password).
