import test from "node:test";
import assert from "node:assert/strict";
import { SpendingGuard } from "../src/guard.ts";

test("blocks a price above the per-call cap", () => {
  const g = new SpendingGuard(10_000, 100_000);
  assert.equal(g.check(10_000).ok, true);
  assert.equal(g.check(10_001).ok, false);
});

test("blocks when the daily budget would be exceeded", () => {
  const g = new SpendingGuard(10_000, 25_000);
  g.record(10_000);
  g.record(10_000);
  assert.equal(g.check(10_000).ok, false);
  assert.equal(g.check(5_000).ok, true);
  assert.equal(g.remaining, 5_000);
});

test("budget resets on a new day", () => {
  let day = "2026-10-29T10:00:00Z";
  const g = new SpendingGuard(10_000, 10_000, () => new Date(day));
  g.record(10_000);
  assert.equal(g.check(1_000).ok, false);
  day = "2026-10-30T00:01:00Z";
  assert.equal(g.check(1_000).ok, true);
  assert.equal(g.spent, 0);
});
