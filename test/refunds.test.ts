import test from "node:test";
import assert from "node:assert/strict";
import { RefundBook, refundMessage } from "../src/refunds.ts";
import { fundingPlan, mulberry32, pickRoute, runLimited, summarize } from "../src/classdemo.ts";

const entry = { id: 3, buyer: "0x1111111111111111111111111111111111111111", priceMicro: 2000 };

test("refund request rules", () => {
  const b = new RefundBook();
  const r = b.request(entry, "wrong data", "t");
  assert.ok(r.ok && r.refund.amountMicro === 2000 && r.refund.status === "pending");
  assert.equal(b.request(entry, "again please", "t").ok, false); // no duplicate
  assert.equal(b.request({ ...entry, id: 4, buyer: "0x" + "0".repeat(40) }, "reason", "t").ok, false); // unknown payer
  assert.equal(b.request({ ...entry, id: 5, priceMicro: 0 }, "reason", "t").ok, false);
  assert.equal(b.request({ ...entry, id: 6 }, "x", "t").ok, false); // reason too short
});

test("refund lifecycle: pay once, reject allows a new request", () => {
  const b = new RefundBook();
  b.request(entry, "bad reply", "t");
  assert.ok(b.markRefunded(0, "0xabc"));
  assert.equal(b.markRefunded(0, "0xdef"), false); // cannot refund twice
  assert.equal(b.reject(0, "no"), false);
  const c = new RefundBook();
  c.request(entry, "bad reply", "t"); c.reject(0, "not valid");
  assert.ok(c.request(entry, "second try", "t").ok);
  assert.equal(RefundBook.load(c.dump()).items.length, 2);
});

test("refund message binds the commitment", () => {
  assert.notEqual(refundMessage(1, "0xaa"), refundMessage(1, "0xbb"));
  assert.notEqual(refundMessage(1, "0xaa"), refundMessage(2, "0xaa"));
});

test("class demo funding plan", () => {
  assert.equal(fundingPlan(10, 50_000, 1_000_000).ok, true);
  assert.equal(fundingPlan(10, 50_000, 100_000).ok, false);
  assert.equal(fundingPlan(0, 50_000, 1e9).ok, false);
  assert.equal(fundingPlan(5, 10, 1e9).ok, false);
});

test("seeded route picker is repeatable", () => {
  const routes = ["/a", "/b", "/c"];
  const a = [1, 2, 3, 4].map(() => 0).map(((r) => () => pickRoute(routes, r))(mulberry32(7)));
  const b = [1, 2, 3, 4].map(() => 0).map(((r) => () => pickRoute(routes, r))(mulberry32(7)));
  assert.deepEqual(a, b);
});

test("summarize and runLimited", async () => {
  const s = summarize([{ wallet: "a", route: "/x", ok: true, paidMicro: 1000 }, { wallet: "b", route: "/x", ok: false, error: "e" }, { wallet: "a", route: "/y", ok: true, paidMicro: 2000 }]);
  assert.deepEqual(s, { calls: 3, paid: 2, failed: 1, spentMicro: 3000, wallets: 2 });
  let running = 0, peak = 0;
  const tasks = Array.from({ length: 10 }, (_, i) => async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 5)); running--; return i; });
  const out = await runLimited(tasks, 3);
  assert.deepEqual(out, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(peak <= 3);
});
