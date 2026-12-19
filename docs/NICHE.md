# Niche: pay-per-request APIs for student developers and their AI agents (India)

Paywave is general infrastructure. The project is aimed at one audience so that pricing, demos and testing have a clear "for whom".

## Who
Engineering students and early developers who build small projects and AI agents, have no credit card or do not want a subscription, and need a few API calls (data, conversion, text tools) rather than a monthly plan.

## What they get (and which part of the code does it)
| Need | Paywave feature |
|---|---|
| Pay a few paise per call, no card | x402 pay-per-request with test USDC (`seller.ts`, `/price`); page `students.html` shows prices in USD and approximate INR |
| Agent must not overspend | Per-call and daily caps (`MAX_PER_CALL_USD`, `DAILY_BUDGET_USD`), allow-lists for network, token and recipient (`AGENT_ALLOWED_*`), no automatic second payment after a lost answer (`src/agent-guard.ts`) |
| Know what was bought | Signed delivery binding (`X-Paywave-Binding`) saved in `my-receipts.json` |
| Wrong answer | Dispute flow with provider response and admin decision (`/disputes`); refunds are decided by a person |
| Which provider to use | `/trust.html`: score built from aged, real-money buyers, refunds and health; new providers are labelled "new" |
| Offer your own API and earn | Provider registry and gateway (`provider.html`, `/gw/<id>`) |

## What this is not
Test network and test money only. Rupee amounts are approximate and use a rate you can edit. It is not a payment product for real money, and nothing here has been audited.

## Pilot in this niche
See `docs/PILOT-PLAN.md` for a 7-day classmates test with roles and a report generator (`npm run pilot:report`).

## Claims we can support, and claims we cannot
- Can support (with `npm run trust:compare` and `npm test`): the trust score resists fresh-wallet spam and costs a mature-wallet attacker more than volume ranking in our simulation; disputes lower a bad provider's rank; payment-only rankings do not see disputes.
- Cannot support yet: anything about real users until the pilot is run, anything about large scale, and that the score beats published methods in general (see `docs/TRUST-COMPARISON.md`, including the cold-start weakness).
