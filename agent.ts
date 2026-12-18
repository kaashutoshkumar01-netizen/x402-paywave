import "dotenv/config";
import fs from "node:fs";
import { createPayer } from "./src/payclient.ts";
import { SpendingGuard } from "./src/guard.ts";
import { formatUsd, parseUsd } from "./src/pricing.ts";

// A small autonomous agent with its own wallet (stretch goal #18).
// It has a list of questions, each with a value (what the answer is worth to it).
// For every question it checks the live price, applies hard spending limits, and
// buys the answer only if value >= price. Every decision is written to agent-log.json.
// The decision rule is plain code on purpose: easy to explain and to test.
// (An LLM could replace chooseNext() later; the spending guard would still protect the wallet.)

const key = process.env.AGENT_PRIVATE_KEY ?? process.env.BUYER_PRIVATE_KEY;
if (!key || !key.startsWith("0x")) throw new Error("Set AGENT_PRIVATE_KEY (or BUYER_PRIVATE_KEY) in .env");

const base = process.env.SELLER_URL ?? "http://localhost:4021";
const guard = new SpendingGuard(
  parseUsd(process.env.MAX_PER_CALL_USD ?? "0.02"),
  parseUsd(process.env.DAILY_BUDGET_USD ?? "0.05")
);

type Goal = { question: string; route: string; qs: string; valueUsd: string };
const goals: Goal[] = [
  { question: "Is this email address valid?", route: "/v1/data/validate", qs: "type=email&value=ada@example.com", valueUsd: "0.003" },
  { question: "What is 100 USD in INR?", route: "/v1/finance/convert", qs: "amount=100&from=USD&to=INR", valueUsd: "0.004" },
  { question: "How far is Bengaluru from Delhi?", route: "/v1/maps/distance", qs: "lat1=12.9716&lng1=77.5946&lat2=28.6139&lng2=77.209", valueUsd: "0.006" },
  { question: "Summarise these numbers", route: "/v1/data/stats", qs: "values=4,8,15,16,23,42", valueUsd: "0.012" },
];

const { signer, fetchWithPayment: pay } = createPayer(key as `0x${string}`, guard, process.env.MAX_PER_CALL_USD ?? "0.02");

if (!signer) throw new Error("Agent payer wallet could not be initialized.");
const log: unknown[] = [];
console.log(`Agent wallet: ${signer.address}`);

const prices = (await (await fetch(`${base}/price`)).json()) as { tier: string; prices: { path: string; micro: number }[] };

// Best value-for-money first.
const ranked = goals
  .map((g) => ({ g, value: parseUsd(g.valueUsd), price: prices.prices.find((p) => p.path === g.route)?.micro ?? Infinity }))
  .sort((a, b) => b.value / b.price - a.value / a.price);

for (const { g, value, price } of ranked) {
  let action = "skipped";
  let why = "";
  if (price > value) why = `price ${formatUsd(price)} is above my value ${formatUsd(value)}`;
  else {
    const d = guard.check(price);
    if (!d.ok) why = d.reason;
    else {
      const res = await pay(`${base}${g.route}?${g.qs}`);
      if (res.ok) {
        guard.record(price);
        action = "bought";
        why = `value ${formatUsd(value)} >= price ${formatUsd(price)}`;
      } else why = `payment failed with status ${res.status}`;
    }
  }
  console.log(`${action.toUpperCase().padEnd(8)} ${g.route.padEnd(18)} ${why}`);
  log.push({ time: new Date().toISOString(), question: g.question, route: g.route, tier: prices.tier, priceMicro: price, valueMicro: value, action, why });
}

console.log(`Spent ${formatUsd(guard.spent)}, remaining ${formatUsd(guard.remaining)}`);
fs.writeFileSync("agent-log.json", JSON.stringify(log, null, 2));
