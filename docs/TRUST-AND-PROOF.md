# Trust and proof (Zip 6)

Four features that close real gaps in pay-per-request APIs. Each one says what it does, what it does NOT do, and how it was tested.

## 1. Provider trust that fake wallets cannot buy cheaply (`src/provider-trust.ts`, `/trust`, `/trust.html`)
**Problem.** On an open marketplace anyone can create thousands of wallets and pay a few cents to inflate a provider's "number of calls". Ranking by calls or volume then rewards the attacker.
**What Paywave does.** A payment counts as strong evidence only if its wallet is old, has spent real money, and has paid more than one *independent* provider. New wallets share one small, capped pool. Self-payments and reciprocal payments are ignored; rings of providers sharing the same buyers are detected and their wallets get low weight. An approved refund counts strongly against a provider; a *rejected* dispute never does (so a bad buyer cannot punish a provider). The score is the lower bound of a Beta posterior, so little evidence means a low score. New providers get a small capped exploration bonus so they can be discovered. There is **no** reputation spreading between providers.
**Honest limits.** It makes manipulation cost real money and time (about 14 days of wallet age and a few cents of real spend per "proven" wallet, with payments to at least one independent provider). It does not make manipulation impossible. A patient, well-funded attacker can still build proven wallets. Scores come only from Paywave's own payment log, disputes and health checks. Related published work exists (payment-graph reputation such as TraceRank and Anduin, counterparty-diversity scores such as CRI), so this is **not** claimed to be novel.
**Tested.** `npm run trust:sim`: with 10,000 spam wallets, ranking by call count or volume puts the spammer first; the trust score puts the honest provider first (trust 98 vs. 51 for the spammer). 9 attack-scenario unit tests.

## 2. Signed delivery binding (`src/binding.ts`, header `X-Paywave-Binding`)
**Problem.** x402 settles a payment for a URL, but nothing lets the buyer prove later that the answer they got is the one they paid for.
**What Paywave does.** After a paid call the seller signs (ed25519, the dedicated delivery key) one statement: payer, method + path + sorted query, SHA-256 of the exact response, the ledger commitment, amount, network, and a hash of the buyer's signed payment. `buyer.ts` checks it and saves it in `my-receipts.json`. Checks: Signature, Same request, Same response, Same payer, Amount, Same payment, Ledger link, Fresh.
**Honest limits.** It is signed evidence for a dispute and makes silent substitution detectable. It cannot force a dishonest seller to deliver, and it is not an on-chain proof. It does not prove an answer is *correct*.
**Tested.** 7 unit tests (substitution, tampered body, other payer, replay, wrong key, expiry, header round trip). The seller-side header is only syntax-checked here.

## 3. Independent on-chain settlement audit (`src/onchain-audit.ts`, `/settlements/verification`, `/status.json` check "settlements")
**Problem.** The facilitator says "settled". A wrong or compromised facilitator could report a transfer that did not happen, or went elsewhere.
**What Paywave does.** The leader re-reads each reported settlement through plain JSON-RPC and checks success, token contract, recipient (the seller wallet, or the provider's wallet for `/gw/<id>`) and amount against Paywave's own payment log. States: verified, mismatch, reverted, not_found (yet), error (RPC down, nothing changes). Verified rows are final. A mismatch or revert turns the "settlements" status check to *degraded*. Turn off with `ONCHAIN_AUDIT=off`.
**Honest limits.** It trusts the chain RPC you configure. It audits settlements the facilitator reported; it does not search for payments the facilitator never reported.
**Tested.** 6 unit tests plus a real EIP-3009 settlement on a local anvil chain (verified, wrong amount, wrong recipient, wrong token, missing). Not tested on a public testnet here.

## 4. Safe autonomous buyer (`src/agent-guard.ts`, `buyer.ts`, `src/payclient.ts`)
**Problem.** A 402 response is just text from a server. An AI agent that pays by itself must not sign whatever it asks for, and must not pay twice when an answer gets lost.
**What Paywave does.** Before signing, the challenge is checked against your policy (`AGENT_ALLOWED_NETWORKS`, `AGENT_ALLOWED_ASSETS`, `AGENT_ALLOWED_PAYTO`, per-call cap, maximum authorization lifetime, scheme). If a payment was signed but no answer arrived, the attempt becomes **unknown**, is written to `my-attempts.json`, and is **never repeated automatically**. A per-host daily budget class (`HostBudget`) is available for agents that talk to many hosts.
**Honest limits.** An empty allow-list means "any". `HostBudget` is a tested building block; `buyer.ts` does not use it (it talks to one seller). The hook reads the SDK's challenge object shape; if a future SDK changes it, the SDK spend controls still apply.
**Tested.** 7 unit tests. `buyer.ts` against a live seller was not run here.
