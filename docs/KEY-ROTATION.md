# Key rotation

Rotate when: a key may have leaked (pasted in a chat, committed, shown on a screen), a teammate leaves, or every few months. Test networks only.

## What can be rotated, and how
| Secret | How | Effect |
|---|---|---|
| `SESSION_SECRET` | `npm run keys:rotate`, set the same value on every server, redeploy | Everybody is logged out. Nothing else breaks |
| `METRICS_TOKEN` | same | Update scripts that call `/metrics`, `/feedback/export`, `/export/payments` |
| `DELIVERY_SIGNING_KEY` (ed25519) | same | New receipts use the new key. **Keep the old public key**: old receipts verify only with it. `/tasks/pubkey` shows the new one |
| AI keys (`GROQ_API_KEY`, `GEMINI_API_KEY`) | Create a new key in the provider's console, set it, delete the old key there | Assistant uses the new key |
| `DATABASE_URL` password | Change it in Railway/PostgreSQL, update the variable everywhere, redeploy | Short outage while servers restart |
| `ALERT_WEBHOOK_URL` | Make a new webhook in Slack/Discord, delete the old one | Alerts go to the new place |
| Facilitator gas wallet (`FACILITATOR_PRIVATE_KEY`) | `node scripts/rotate-keys.mjs --wallet`, send it a little test ETH, set it, restart `facilitator.mjs`, drain the old wallet | No contract depends on it |

## What cannot simply be rotated (it is an address on a chain)
- **ReceiptLog owner / receipt key** (`RECEIPT_LOG_PRIVATE_KEY`): the contract remembers its deployer. Deploy a new ReceiptLog with the new key (`npm run foundry:deploy-sepolia`), set the new `RECEIPT_LOG_ADDRESS`. Old receipts stay readable on the old contract.
- **TaskEscrow verifier** (`ESCROW_VERIFIER_PRIVATE_KEY`): the verifier address is immutable. Deploy a new TaskEscrow; let open tasks on the old one finish (release or refund) first.
- **payTo / seller wallet**: change `SELLER_ADDRESS`; only new payments go to it.

## If a key leaked
1. Stop using it first (rotate), then investigate. 2. Remove it from the place it leaked (delete the message, rewrite the repo history if it was committed, treat it as public forever). 3. Run `npm run secrets:scan` on the repo and on every zip before sharing. 4. Note the date and what was rotated in your report.

## Safe handling
Keys only in `.env` or Railway Variables. Never in `VITE_` variables, chat, screenshots or zips. Use `node scripts/rotate-keys.mjs --out .env.new` (mode 600) and delete the file after copying.
