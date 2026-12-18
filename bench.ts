import "dotenv/config";
import fs from "node:fs";
import { createPayer } from "./src/payclient.ts";
import { SpendingGuard } from "./src/guard.ts";

// Measures REAL numbers for the report: latency of a free call vs a paid call,
// and what a card would charge on the same payment. Usage: npx tsx bench.ts [calls]
const key = process.env.BUYER_PRIVATE_KEY as `0x${string}`;
if (!key?.startsWith("0x")) throw new Error("Set BUYER_PRIVATE_KEY in .env");
const base = process.env.SELLER_URL ?? "http://localhost:4021";
const N = Number(process.argv[2] ?? 5);

const { fetchWithPayment: pay } = createPayer(key, new SpendingGuard(20_000, 1_000_000), "0.02");

async function time(fn: () => Promise<Response>): Promise<number> {
  const t = performance.now();
  await (await fn()).text();
  return performance.now() - t;
}
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

const free: number[] = [];
const paid: number[] = [];
for (let i = 0; i < N; i++) free.push(await time(() => fetch(`${base}/health`)));
for (let i = 0; i < N; i++) paid.push(await time(() => pay(`${base}/v1/data/validate?type=email&value=a@b.co`)));

const price = 0.001;
const cardFee = 0.3 + 0.029 * price; // illustrative: 2.9% + $0.30, a commonly published card rate; check your processor
const out = `# Benchmark (${new Date().toISOString()})
Calls per test: ${N}

| Call | Average ms | Median ms |
|---|---|---|
| Free (/health) | ${avg(free).toFixed(0)} | ${median(free).toFixed(0)} |
| Paid (/v1/data/validate) | ${avg(paid).toFixed(0)} | ${median(paid).toFixed(0)} |

Card comparison for one $${price} payment (illustrative rate 2.9% + $0.30): fee $${cardFee.toFixed(4)}, which is ${(cardFee / price).toFixed(0)}x the payment itself.
`;
fs.writeFileSync("bench-results.md", out);
console.log(out);
