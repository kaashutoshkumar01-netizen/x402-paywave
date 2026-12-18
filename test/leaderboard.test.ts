import test from "node:test";
import assert from "node:assert/strict";
import { leaderboard, perMinute } from "../src/leaderboard.ts";
import { EventHub } from "../src/events.ts";
import { friendlyError } from "../src/errors.ts";

const row = (buyer: string, priceMicro: number, time: string) => ({ buyer, priceMicro, route: "/v1/data/validate", time });

test("leaderboard ranks by spend and merges case", () => {
  const top = leaderboard([row("0xAA", 1000, "2026-01-01T00:00:00Z"), row("0xaa", 2000, "2026-01-01T00:01:00Z"), row("0xbb", 5000, "2026-01-01T00:02:00Z")]);
  assert.equal(top[0].buyer, "0xbb");
  assert.equal(top[1].calls, 2);
  assert.equal(top[1].spentMicro, 3000);
});

test("perMinute buckets recent calls oldest first", () => {
  const now = Date.parse("2026-01-01T00:10:30Z");
  const b = perMinute([row("x", 1, "2026-01-01T00:10:10Z"), row("x", 1, "2026-01-01T00:09:20Z"), row("x", 1, "2025-12-31T00:00:00Z")], now, 5);
  assert.deepEqual(b, [0, 0, 0, 1, 1]);
});

test("EventHub broadcasts and drops broken clients", () => {
  const got: string[] = [];
  const hub = new EventHub();
  hub.add({ write: (c) => got.push(c) });
  hub.add({ write: () => { throw new Error("closed"); } });
  hub.broadcast("payment", { a: 1 });
  assert.equal(hub.size, 1);
  assert.match(got[0], /^event: payment\ndata: \{"a":1\}\n\n$/);
});

test("friendlyError maps known failures", () => {
  assert.match(friendlyError(new Error("reverted with NotOwner")), /seller wallet/);
  assert.match(friendlyError({ shortMessage: "User rejected the request" }), /cancelled/);
});
