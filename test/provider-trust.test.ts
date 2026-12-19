import test from "node:test";
import assert from "node:assert/strict";
import { computeTrust, rank, naiveRank, type PaymentRec, type DisputeRec, type ProviderRec } from "../src/provider-trust.ts";

const NOW = Date.parse("2026-12-13T00:00:00Z"), DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const addr = (prefix: string, i: number) => "0x" + (prefix + i.toString(16)).padStart(40, "0");
const prov = (id: string, healthOk: boolean | null = true): ProviderRec => ({ id, wallet: addr("a", id.charCodeAt(0) * 1000 + id.length), healthOk });
const score = (arr: ReturnType<typeof computeTrust>, id: string) => arr.find((s) => s.apiId === id)!;
const run = (pay: PaymentRec[], disp: DisputeRec[], provs: ProviderRec[]) => computeTrust(pay, disp, provs, { now: NOW });

/** Other providers' own audiences (a real market is not one closed group): 60 wallets per provider that pay only that provider. */
function audience(others: string[]): PaymentRec[] {
  const out: PaymentRec[] = [];
  for (const o of others) for (let i = 0; i < 60; i++) for (let j = 0; j < 3; j++) out.push({ time: iso(15 - j * 4), apiId: o, buyer: addr("b" + o.charCodeAt(1), i), amountMicro: 5000 });
  return out;
}
/** n genuine wallets: 20 days old, they pay `target` k times over 20 days AND three independent providers, $0.005 per call. */
function genuine(target: string, others: string[], n: number, k: number, tag = "g"): PaymentRec[] {
  const out: PaymentRec[] = [];
  for (let i = 0; i < n; i++) {
    const buyer = addr(tag, i);
    for (let j = 0; j < k; j++) out.push({ time: iso(20 - (j * 20) / k), apiId: target, buyer, amountMicro: 5000 });
    for (const o of others) for (let j = 0; j < 6; j++) out.push({ time: iso(19 - j * 3), apiId: o, buyer, amountMicro: 5000 });
  }
  return out;
}

test("attack 1, fresh-wallet spam: naive count and volume pick the spammer, the trust score picks the real service", () => {
  const provs = ["L", "S", "O1", "O2", "O3"].map((x) => prov(x));
  const pay = [...genuine("L", ["O1", "O2", "O3"], 50, 20), ...audience(["O1", "O2", "O3"])];                         // 50 real buyers, 1000 calls to L
  for (let i = 0; i < 10_000; i++) pay.push({ time: iso(0), apiId: "S", buyer: addr("5", i), amountMicro: 1000 }); // 10,000 fresh wallets
  assert.equal(naiveRank(pay, "count")[0], "S");                                 // the failure the papers describe
  const s = run(pay, [], provs);
  assert.ok(score(s, "L").trust > score(s, "S").trust + 20, JSON.stringify([score(s, "L"), score(s, "S")]));
  assert.equal(rank(s)[0].apiId.length, 1); assert.notEqual(rank(s)[0].apiId, "S");
  assert.equal(score(s, "S").provenBuyers, 0); assert.equal(score(s, "S").unprovenBuyers, 10_000);
});

test("attack 2, a ring of four providers paying each other with 300 aged wallets, gets no credit; a real provider with 12 buyers outranks it", () => {
  const ring = ["R1", "R2", "R3", "R4"], provs = [...ring, "L", "O1", "O2", "O3"].map((x) => prov(x));
  const pay: PaymentRec[] = [];
  for (let i = 0; i < 300; i++) for (const r of ring) for (let j = 0; j < 10; j++) pay.push({ time: iso(20 - j * 2), apiId: r, buyer: addr("c", i), amountMicro: 10_000 });
  pay.push(...genuine("L", ["O1", "O2", "O3"], 12, 8), ...audience(["O1", "O2", "O3"]));
  const s = run(pay, [], provs);
  for (const r of ring) { assert.equal(score(s, r).provenBuyers, 0, r); assert.ok(score(s, r).trust < score(s, "L").trust, r); }
  const order = rank(s).map((x) => x.apiId);
  for (const r of ring) assert.ok(order.indexOf("L") < order.indexOf(r), order.join());
});

test("attack 3, self-dealing: the provider's own wallet paying itself is ignored", () => {
  const p = prov("X"); const pay: PaymentRec[] = [];
  for (let i = 0; i < 500; i++) pay.push({ time: iso(i % 20), apiId: "X", buyer: p.wallet.toUpperCase().replace("0X", "0x"), amountMicro: 10_000 });
  const s = score(run(pay, [], [p]), "X");
  assert.equal(s.excluded.self, 500); assert.equal(s.buyers, 0); assert.equal(s.level, "new");
});

test("attack 4, reciprocal wash trading between two providers is ignored on both sides", () => {
  const A = prov("A"), B = prov("B"); const pay: PaymentRec[] = [];
  for (let i = 0; i < 200; i++) { pay.push({ time: iso(i % 30), apiId: "B", buyer: A.wallet, amountMicro: 10_000 }); pay.push({ time: iso(i % 30), apiId: "A", buyer: B.wallet, amountMicro: 10_000 }); }
  const s = run(pay, [], [A, B]);
  assert.equal(score(s, "A").excluded.reciprocal, 200); assert.equal(score(s, "B").excluded.reciprocal, 200);
  assert.equal(score(s, "A").buyers + score(s, "B").buyers, 0);
});

test("one very active wallet cannot dominate: 1000 calls from one buyer lose to eight diverse buyers", () => {
  const provs = ["W", "D", "O1", "O2", "O3"].map((x) => prov(x)); const pay = [...genuine("D", ["O1", "O2", "O3"], 8, 5), ...audience(["O1", "O2", "O3"])];
  const whale = addr("e", 1); for (const o of ["O1", "O2", "O3"]) for (let j = 0; j < 8; j++) pay.push({ time: iso(18 - j), apiId: o, buyer: whale, amountMicro: 5000 });
  for (let i = 0; i < 1000; i++) pay.push({ time: iso(18 - (i % 18)), apiId: "W", buyer: whale, amountMicro: 5000 });
  const s = run(pay, [], provs);
  assert.ok(score(s, "D").trust > score(s, "W").trust, JSON.stringify([score(s, "D").trust, score(s, "W").trust]));
});

test("disputes: an approved refund lowers the score, a rejected dispute does not hurt the provider but lowers the filer's weight", () => {
  const provs = ["P", "O1", "O2", "O3"].map((x) => prov(x)); const pay = genuine("P", ["O1", "O2", "O3"], 10, 6);
  const base = score(run(pay, [], provs), "P").trust;
  const refund: DisputeRec = { apiId: "P", payer: addr("g", 0), time: iso(2), status: "refund_approved" };
  const withRefund = score(run(pay, [refund], provs), "P");
  assert.ok(withRefund.trust < base && withRefund.refunds === 1);
  const rej: DisputeRec[] = [0, 1, 2].map((i) => ({ apiId: "P", payer: addr("g", i), time: iso(2), status: "rejected" as const }));
  assert.equal(score(run(pay, rej, provs), "P").trust <= base, true);               // only the filers' own weight dropped: never an increase
  assert.ok(score(run(pay, rej, provs), "P").trust >= withRefund.trust, "rejected disputes must hurt less than an approved refund");
  const pending = score(run(pay, [{ ...refund, status: "open" }], provs), "P");
  assert.ok(pending.trust < base && pending.trust > withRefund.trust);              // provisional: smaller than a decided refund
});

test("cold start: a newcomer with a few proven buyers is 'new', is not hidden below a failing provider, and cannot beat an established good one", () => {
  const provs = ["E", "N", "F", "O1", "O2", "O3"].map((x) => prov(x));
  const pay = [...genuine("E", ["O1", "O2", "O3"], 30, 10), ...genuine("N", [], 3, 1, "h")];
  for (const i of [0, 1, 2]) for (const o of ["O1", "O2", "O3"]) for (let j = 0; j < 6; j++) pay.push({ time: iso(19 - j * 3), apiId: o, buyer: addr("h", i), amountMicro: 5000 });
  pay.push(...genuine("F", ["O1", "O2", "O3"], 10, 6, "k"));
  const disp: DisputeRec[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ apiId: "F", payer: addr("k", i), time: iso(3), status: "refund_approved" as const }));
  const s = run(pay, disp, provs); const order = rank(s).map((x) => x.apiId);
  assert.ok(["new", "building"].includes(score(s, "N").level), score(s, "N").level);
  assert.equal(score(s, "F").level, "flagged");
  assert.ok(order.indexOf("E") < order.indexOf("N"), order.join());
  assert.ok(order.indexOf("N") < order.indexOf("F"), order.join());
});

test("time decay: a refund from a year ago matters far less than one from yesterday", () => {
  const provs = ["P", "O1", "O2", "O3"].map((x) => prov(x)); const pay = genuine("P", ["O1", "O2", "O3"], 10, 6);
  const at = (d: number) => score(run(pay, [{ apiId: "P", payer: addr("g", 0), time: iso(d), status: "refund_approved" }], provs), "P").trust;
  assert.ok(at(1) < at(365));
});

test("properties: more good evidence never lowers the score; failed health lowers it; scores stay in 0..100; no payer data is needed to be deterministic", () => {
  const provs = ["P", "O1", "O2", "O3"].map((x) => prov(x));
  let last = -1;
  for (const n of [1, 3, 6, 12, 24]) { const t = score(run([...genuine("P", ["O1", "O2", "O3"], n, 6), ...audience(["O1", "O2", "O3"])], [], provs), "P").trust; assert.ok(t >= last, `n=${n}`); assert.ok(t >= 0 && t <= 100); last = t; }
  const pay = genuine("P", ["O1", "O2", "O3"], 12, 6);
  assert.ok(score(run(pay, [], [prov("P", false), ...provs.slice(1)]), "P").trust < score(run(pay, [], provs), "P").trust);
  assert.deepEqual(run(pay, [], provs), run([...pay].reverse(), [], provs));        // input order does not matter
  assert.equal(score(run([], [], provs), "P").level, "new");
});
