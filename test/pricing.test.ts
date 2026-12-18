import test from "node:test";
import assert from "node:assert/strict";
import { breakEvenMicro, countRecent, formatUsd, monthlyFeeMicro, netAfterFee, parseUsd, priceFor, tierFor, TierCache } from "../src/pricing.ts";

test("tiers by demand", () => {
  assert.equal(tierFor(0).name, "normal");
  assert.equal(tierFor(9).name, "normal");
  assert.equal(tierFor(10).name, "busy");
  assert.equal(tierFor(29).name, "busy");
  assert.equal(tierFor(30).name, "surge");
});

test("price scales with tier, in whole micro-USD", () => {
  assert.equal(priceFor(1000, tierFor(0)), 1000);
  assert.equal(priceFor(1000, tierFor(10)), 1500);
  assert.equal(priceFor(1000, tierFor(30)), 2000);
  assert.equal(priceFor(5000, tierFor(10)), 7500);
});

test("formatting round-trips", () => {
  assert.equal(formatUsd(1500), "$0.001500");
  assert.equal(parseUsd("$0.001500"), 1500);
  assert.equal(parseUsd("0.02"), 20000);
});

test("only calls inside the window count", () => {
  const now = 1_000_000;
  assert.equal(countRecent([now - 1000, now - 59_000, now - 61_000], now), 2);
});

test("facilitator fee economics", () => {
  assert.equal(netAfterFee(1000, 1000), 0);
  assert.equal(netAfterFee(5000, 1000), 4000);
  assert.equal(monthlyFeeMicro(900), 0);
  assert.equal(monthlyFeeMicro(1500), 500_000);
  assert.equal(breakEvenMicro(), 1001);
});

test("TierCache holds the tier for its ttl", () => {
  const c = new TierCache(5000);
  let calls = 0;
  const f = () => { calls++; return tierFor(calls * 10); };
  const a = c.get(10_000, f);
  const b = c.get(12_000, f);
  assert.equal(calls, 1);
  assert.equal(a, b);
  c.get(16_000, f);
  assert.equal(calls, 2);
});
