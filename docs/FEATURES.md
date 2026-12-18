# Paywave: what works, what does not (honest list)

Rule used for this list: a feature is "Works" only if a test in `test/` exercises it, or it was run against a real local chain (anvil). Things that need services this project could not reach during development are marked "Not verified here".

| Area | Status | Evidence |
|---|---|---|
| x402 pay-per-request (402 → pay → 200) on 13 APIs | Works (Hardhat 31338) | `test/services.test.ts`, `test/gateway.test.ts`, `test/chains.test.ts` |
| Merkle audit ledger + sealed blocks + proofs | Works | `test/ledger.test.ts` |
| Receipt commitment `SHA-256(nonce bytes + body)` and browser verifier | Works | `test/commit.test.ts`, `test/paywave-lib.test.ts` |
| ChainPay (server wallet and MetaMask) test-USDC transfers with tx hash | Works on a real local chain | `test/chain-pay.test.ts` (anvil) |
| ChainPay payments appear in audit ledger and `/settlements` (so disputes and refunds work) | Works | `test/chain-pay.test.ts` (ledger integration, backfill, duplicate) |
| Late-confirming / failed / network-error payments | Works (pending is kept, never marked failed while money may have moved) | `test/chain-pay.test.ts` |
| Refund as a real USDC transfer, balance change checked | Works on anvil | `test/chain-pay.test.ts` (refund) |
| Disputes and refund-request rules | Works | `test/disputes.test.ts`, `test/refunds.test.ts` |
| Earnings reconcile (log vs ledger vs verified vs on-chain) | Works | `test/earnings.test.ts` |
| Wallet panel follows server network (Hardhat 31338 locally, Base Sepolia on Railway) | Works (mock wallet in a real browser) | `test/paywave-lib.test.ts` + Playwright run |
| Providers, marketplace, catalog, SSRF guard, rate limits | Works | `test/providers.test.ts`, `test/ssrf.test.ts`, `test/ratelimit.test.ts` |
| Dark and light themes, 5-item navigation | Works | checked in a browser at desktop and phone width |
| Receipts & Proof page: status, tx hash, block, ledger entry, "Verify on chain" | Works (checked in browser with a stub server; module test with fake chain) | `test/chain-pay.test.ts` (verify on chain) |
| AI Assistant: basic mode without a key; with a free Groq/Gemini key (or Anthropic) chat on any topic, drawn pictures (checked SVG), optional photo images | Works with a fake AI service; real API call not tested here | `test/assistant.test.ts` |
| AI video generation | Not available (stated on the page) | - |
| Base Sepolia / Railway payments with a real facilitator | Not verified here (no network) | needs your run |
| `http://localhost:4021/gw/...` paywall with MetaMask | Not verified here | needs your run |
| `seller.ts` end-to-end start-up | Not run here (express/viem not installable in the build sandbox); syntax-checked | run `npm i && npm run seller` |
| TaskEscrow contract | Testnet only, unaudited | `test/escrow-chain.test.ts` |
| Solana buyer / wallet | Optional extra, not part of the main demo | `test/solana-wallet.test.ts` |

## Removed because nothing used them
`src/hospital-workflow.ts` and `src/protocol-adapters.ts` (and their tests): they were not imported by the server or any page.

## Kept on purpose, but optional
`classifier/` (image model service, used only by the media-analyze API) and `dapp/` (separate wallet app) are not needed for the main demo. They were not deleted because tests and the media API still refer to them; you can drop them for a smaller project.
