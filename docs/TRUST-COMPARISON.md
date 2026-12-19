# Trust ranking comparison (synthetic data)

Same market, same attacks, five ranking rules. `trace-*` is OUR re-implementation of the TraceRank idea (propagated, seeded reputation), not the authors' code.

## 1. Spam: 10,000 fresh wallets pay SPAM once (rank of SPAM and LEGIT, 1 = best)

| Method | SPAM rank | LEGIT rank | Order |
|---|---|---|---|
| calls | 1 | 2 | SPAM > LEGIT > O1 > O2 > O3 |
| volume | 1 | 2 | SPAM > LEGIT > O1 > O2 > O3 |
| trace-uniform | 1 | 5 | SPAM > O1 > O2 > O3 > LEGIT |
| trace-mature | 5 | 1 | LEGIT > O1 > O2 > O3 > SPAM |
| paywave-trust | 5 | 1 | LEGIT > O1 > O2 > O3 > SPAM |

## 2. Adaptive attacker: cheapest spend that puts SPAM above LEGIT

Attacker waits 20 days, then each wallet pays SPAM $0.04 and pays one independent honest provider $0.04 (spread over O1, O2, O3). Search up to 3,000 wallets ($240).

| Method | Wallets needed | Real spend |
|---|---|---|
| calls | 1001 | $80.08 |
| volume | 126 | $10.08 |
| trace-uniform | 53 | $4.24 |
| trace-mature | 53 | $4.24 |
| paywave-trust | 864 | $69.12 |

## 3. Cold start: an honest new provider with 5 genuine, aged buyers (rank among 5 providers)

| Method | NEW rank |
|---|---|
| calls | 5 of 5 |
| volume | 5 of 5 |
| trace-uniform | 5 of 5 |
| trace-mature | 5 of 5 |
| paywave-trust | 5 of 5 |

## 4. Disputes: BAD gave wrong answers (15 of 50 buyers got an approved refund); FRIV is good but 15 disputes against it were rejected

| Method | BAD rank | FRIV rank | LEGIT rank |
|---|---|---|---|
| calls | 2 | 3 | 1 |
| volume | 2 | 3 | 1 |
| trace-uniform | 4 | 5 | 6 |
| trace-mature | 1 | 2 | 3 |
| paywave-trust | 6 | 1 | 2 |

## Reading the tables honestly

- Synthetic market and a stated attacker model; it shows how each RULE behaves, not how real users behave.
- `trace-mature` uses the same age and spend rule to pick seed wallets as Paywave's own score, so it is a fair-but-generous baseline. Other seed rules would give other numbers.
- Cold start is an unsolved weakness for every method here, Paywave's included: a new honest provider is ranked last. The marketplace should show new providers in their own section instead of relying on rank.
- A cheaper attack on a baseline does not mean the baseline is bad: the attacker model here (many mature-looking wallets paying independent providers) is the one Paywave's score was designed against.
- Disputes are an input only Paywave's score uses. The baselines see payments only, by design of those methods.
- Nothing here shows Paywave's score is better in general. Where a baseline is as good or better, the table says so.
