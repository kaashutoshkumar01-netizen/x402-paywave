// Compares five ranking methods on the same synthetic market and attacks (src/trust-compare.ts).
//   node scripts/trust-compare.ts            print tables
//   node scripts/trust-compare.ts --md docs/TRUST-COMPARISON.md    also write a Markdown file
// Methods: calls, volume, trace-uniform and trace-mature (a TraceRank-STYLE propagation baseline written by us, two seed rules), paywave-trust.
import fs from "node:fs";
import { METHODS, honestMarket, rankWith, position, withFreshSpam, withNewHonest, withBadAndFrivolous, costToOutrank } from "../src/trust-compare.ts";

const out: string[] = []; const say = (...s: string[]) => { for (const x of s) { out.push(x); console.log(x); } };
const usd = (m: number) => "$" + (m / 1e6).toFixed(2);

say("# Trust ranking comparison (synthetic data)", "");
say("Same market, same attacks, five ranking rules. `trace-*` is OUR re-implementation of the TraceRank idea (propagated, seeded reputation), not the authors' code.", "");

say("## 1. Spam: 10,000 fresh wallets pay SPAM once (rank of SPAM and LEGIT, 1 = best)", "");
say("| Method | SPAM rank | LEGIT rank | Order |", "|---|---|---|---|");
const spam = withFreshSpam(honestMarket(), 10_000);
for (const m of METHODS) { const o = rankWith(m, spam); say(`| ${m} | ${position(o, "SPAM")} | ${position(o, "LEGIT")} | ${o.join(" > ")} |`); }

say("", "## 2. Adaptive attacker: cheapest spend that puts SPAM above LEGIT", "");
say("Attacker waits 20 days, then each wallet pays SPAM $0.04 and pays one independent honest provider $0.04 (spread over O1, O2, O3). Search up to 3,000 wallets ($240).", "", "| Method | Wallets needed | Real spend |", "|---|---|---|");
for (const m of METHODS) { const c = costToOutrank(m); say(`| ${m} | ${c ? c.wallets : "> 3000"} | ${c ? usd(c.costMicro) : "not reached (> $240)"} |`); }

say("", "## 3. Cold start: an honest new provider with 5 genuine, aged buyers (rank among 5 providers)", "");
say("| Method | NEW rank |", "|---|---|");
const nw = withNewHonest(honestMarket(), 5);
for (const m of METHODS) say(`| ${m} | ${position(rankWith(m, nw), "NEW")} of ${nw.providers.length} |`);

say("", "## 4. Disputes: BAD gave wrong answers (15 of 50 buyers got an approved refund); FRIV is good but 15 disputes against it were rejected", "");
say("| Method | BAD rank | FRIV rank | LEGIT rank |", "|---|---|---|---|");
const bad = withBadAndFrivolous(honestMarket(), 0.3);
for (const m of METHODS) { const o = rankWith(m, bad); say(`| ${m} | ${position(o, "BAD")} | ${position(o, "FRIV")} | ${position(o, "LEGIT")} |`); }

say("", "## Reading the tables honestly", "");
say("- Synthetic market and a stated attacker model; it shows how each RULE behaves, not how real users behave.");
say("- `trace-mature` uses the same age and spend rule to pick seed wallets as Paywave's own score, so it is a fair-but-generous baseline. Other seed rules would give other numbers.");
say("- Cold start is an unsolved weakness for every method here, Paywave's included: a new honest provider is ranked last. The marketplace should show new providers in their own section instead of relying on rank.");
say("- A cheaper attack on a baseline does not mean the baseline is bad: the attacker model here (many mature-looking wallets paying independent providers) is the one Paywave's score was designed against.");
say("- Disputes are an input only Paywave's score uses. The baselines see payments only, by design of those methods.");
say("- Nothing here shows Paywave's score is better in general. Where a baseline is as good or better, the table says so.");
const i = process.argv.indexOf("--md"); if (i >= 0 && process.argv[i + 1]) { fs.writeFileSync(process.argv[i + 1], out.join("\n") + "\n"); console.error("written to " + process.argv[i + 1]); }
