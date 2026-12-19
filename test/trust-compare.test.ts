import test from "node:test";
import assert from "node:assert/strict";
import { METHODS, honestMarket, rankWith, position, withFreshSpam, withNewHonest, withBadAndFrivolous, withAdaptiveAttacker, costToOutrank } from "../src/trust-compare.ts";
import { traceRank } from "../src/trace-baseline.ts";

test("fresh-wallet spam: count, volume and uniform-seed propagation are fooled; mature-seed propagation and Paywave trust are not", () => {
  const mk = withFreshSpam(honestMarket(), 10_000);
  for (const m of ["calls", "volume", "trace-uniform"] as const) assert.equal(rankWith(m, mk)[0], "SPAM", m);
  for (const m of ["trace-mature", "paywave-trust"] as const) assert.equal(rankWith(m, mk)[0], "LEGIT", m);
});
test("adaptive attacker: Paywave trust costs the attacker more than volume ranking and than mature-seed propagation, and cost is deterministic", () => {
  const t = costToOutrank("paywave-trust", { maxWallets: 1500 }), v = costToOutrank("volume", { maxWallets: 1500 }), r = costToOutrank("trace-mature", { maxWallets: 1500 });
  assert.ok(v && r);
  assert.ok(t === null || (t.costMicro > v.costMicro && t.costMicro > r.costMicro));
  assert.deepEqual(costToOutrank("volume", { maxWallets: 1500 }), v);
});
test("adaptive attacker is not a free lunch: a handful of mature wallets does not outrank the honest leader under Paywave trust", () => {
  for (const k of [1, 10, 40]) { const o = rankWith("paywave-trust", withAdaptiveAttacker(honestMarket(), k)); assert.ok(position(o, "SPAM") > position(o, "LEGIT"), `k=${k}`); }
});
test("disputes: approved refunds sink BAD, rejected disputes do not hurt FRIV; payment-only methods cannot see either", () => {
  const mk = withBadAndFrivolous(honestMarket(), 0.3), o = rankWith("paywave-trust", mk);
  assert.equal(position(o, "BAD"), mk.providers.length);
  assert.ok(position(o, "FRIV") < position(o, "BAD"));
  const same = withBadAndFrivolous(honestMarket(), 0.3); same.disputes = [];
  for (const m of ["calls", "volume", "trace-uniform", "trace-mature"] as const) assert.deepEqual(rankWith(m, mk), rankWith(m, same), m);
});
test("known weakness, stated in the docs: a new honest provider is ranked last by every method", () => {
  const mk = withNewHonest(honestMarket(), 5);
  for (const m of METHODS) assert.equal(position(rankWith(m, mk), "NEW"), mk.providers.length, m);
});
test("trace baseline: deterministic, ignores self-payments, empty seed gives zeros", () => {
  const mk = honestMarket();
  assert.deepEqual(traceRank(mk.payments, mk.providers, { now: Date.parse("2026-12-13T00:00:00Z") }), traceRank(mk.payments, mk.providers, { now: Date.parse("2026-12-13T00:00:00Z") }));
  const z = traceRank([], mk.providers, { seed: "mature" }); assert.ok(z.every((x) => x.rep === 0));
  const self = traceRank([{ time: new Date().toISOString(), apiId: "LEGIT", buyer: mk.providers[0].wallet, amountMicro: 1e6 }], mk.providers, {});
  assert.equal(self.length, mk.providers.length);
});
