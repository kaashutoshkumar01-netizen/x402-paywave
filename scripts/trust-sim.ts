// Attack simulation for the trust score (src/provider-trust.ts). Prints how naive rankings and the trust score behave under attack.
//   node scripts/trust-sim.ts
import { computeTrust, rank, naiveRank, type PaymentRec, type ProviderRec } from "../src/provider-trust.ts";
const NOW = Date.parse("2026-12-13T00:00:00Z"), DAY = 86_400_000;
const iso = (d: number) => new Date(NOW - d * DAY).toISOString();
const addr = (p: string, i: number) => "0x" + (p + i.toString(16)).padStart(40, "0");
const provs: ProviderRec[] = ["LEGIT", "SPAM", "O1", "O2", "O3"].map((id, i) => ({ id, wallet: addr("a", i), healthOk: true }));
const pay: PaymentRec[] = [];
for (let i = 0; i < 50; i++) { const b = addr("1", i); for (let j = 0; j < 20; j++) pay.push({ time: iso(20 - j), apiId: "LEGIT", buyer: b, amountMicro: 5000 }); for (const o of ["O1", "O2", "O3"]) for (let j = 0; j < 6; j++) pay.push({ time: iso(19 - j * 3), apiId: o, buyer: b, amountMicro: 5000 }); }
for (const o of ["O1", "O2", "O3"]) for (let i = 0; i < 60; i++) for (let j = 0; j < 3; j++) pay.push({ time: iso(15 - j * 4), apiId: o, buyer: addr("2" + o.slice(1), i), amountMicro: 5000 });
const N = Number(process.argv[2] ?? 10_000);
for (let i = 0; i < N; i++) pay.push({ time: iso(0), apiId: "SPAM", buyer: addr("5", i), amountMicro: 1000 });
const s = computeTrust(pay, [], provs, { now: NOW });
const row = (id: string) => { const x = s.find((y) => y.apiId === id)!; return `${id.padEnd(6)} calls ${String(pay.filter((p) => p.apiId === id).length).padStart(6)}  trust ${String(x.trust).padStart(3)}  level ${x.level.padEnd(11)} proven ${x.provenBuyers}  unproven ${x.unprovenBuyers}`; };
console.log(`Spam attack: ${N} fresh wallets pay SPAM once; LEGIT has 50 real buyers.\n`);
console.log("Naive ranking by call count :", naiveRank(pay, "count").join(" > "));
console.log("Naive ranking by volume     :", naiveRank(pay, "volume").join(" > "));
console.log("Trust-score ranking         :", rank(s).map((x) => x.apiId).join(" > "), "\n");
for (const id of ["LEGIT", "SPAM", "O1"]) console.log(row(id));
console.log("\nCost model: the cheapest wallet that counts as 'proven' needs 14 days of age, about $0.04 of real spend and payments to at least one");
console.log("independent provider. So the score makes manipulation cost real money and time; it does not make it impossible.");
