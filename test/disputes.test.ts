import test from "node:test";
import assert from "node:assert/strict";
import { DisputeBook, disputeMessage, DISPUTE_WINDOW_DAYS } from "../src/disputes.ts";

const entry = { id: 7, buyer: "0x" + "a".repeat(40), priceMicro: 2000, route: "/gw/api_1", time: "2026-11-20T10:00:00Z" };
const NOW = "2026-11-27T10:00:00Z";
test("open: validation, window and duplicates", () => {
  const b = new DisputeBook();
  assert.equal(b.open({ ...entry, buyer: "0x" + "0".repeat(40) }, "api_1", "no data came back", NOW).ok, false);
  assert.equal(b.open({ ...entry, priceMicro: 0 }, "api_1", "no data came back", NOW).ok, false);
  assert.equal(b.open(entry, "api_1", "short", NOW).ok, false);
  assert.equal(b.open({ ...entry, time: "2026-09-01T00:00:00Z" }, "api_1", "no data came back", NOW).ok, false); // too old
  const ok = b.open(entry, "api_1", "the API returned an empty answer", NOW);
  assert.equal(ok.ok, true);
  assert.equal(b.open(entry, "api_1", "the API returned an empty answer", NOW).ok, false); // duplicate
  assert.ok(DISPUTE_WINDOW_DAYS > 0);
});
test("provider responds once, admin decides once, rejected disputes can be reopened", () => {
  const b = new DisputeBook(); b.open(entry, "api_1", "the API returned an empty answer", NOW);
  assert.equal(b.respond(0, "x", NOW).ok, false); assert.equal(b.respond(9, "valid response", NOW).ok, false);
  assert.equal((b.respond(0, "We checked: the answer was valid JSON", NOW) as any).value.status, "provider_responded");
  assert.equal(b.respond(0, "second answer here", NOW).ok, false);
  assert.equal((b.decide(0, true, "admin1", "Refund approved", NOW) as any).value.status, "refund_approved");
  assert.equal(b.decide(0, false, "admin1", "", NOW).ok, false); // already decided
  const b2 = new DisputeBook(); b2.open(entry, "api_1", "the API returned an empty answer", NOW); b2.decide(0, false, "a", "no evidence", NOW);
  assert.equal(b2.open(entry, "api_1", "I have new evidence to show", NOW).ok, true);
});
test("admin can decide without a provider response; provider scoping; public view hides the payer", () => {
  const b = new DisputeBook(); b.open(entry, "api_1", "the API returned an empty answer", NOW); b.open({ ...entry, id: 8 }, null, "the built-in service failed me", NOW);
  assert.equal(b.decide(0, true, "admin", "ok", NOW).ok, true);
  assert.equal(b.forApis(new Set(["api_1"])).length, 1); assert.equal(b.forApis(new Set()).length, 0);
  const pub = DisputeBook.publicView(b.items[0]); assert.ok(!pub.payer.includes("a".repeat(10))); assert.equal(pub.amountUsd, 0.002);
  assert.equal(DisputeBook.load(b.dump()).items.length, 2);
  assert.equal(disputeMessage(7, "0xabc"), "paywave-dispute:7:0xabc");
});
