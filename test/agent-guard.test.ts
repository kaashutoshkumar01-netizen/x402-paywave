import test from "node:test";
import assert from "node:assert/strict";
import { validateChallenge, HostBudget, AttemptTracker, policyFromEnv } from "../src/agent-guard.ts";

const good = { scheme: "exact", network: "eip155:84532", asset: "0xAbC", payTo: "0xSeller", amount: "1000", maxTimeoutSeconds: 60 };
const pol = { allowedNetworks: ["eip155:84532"], allowedAssets: ["0xabc"], allowedPayTo: ["0xseller"], maxAmountMicro: 20000, maxTimeoutSeconds: 600 };

test("a challenge inside the policy is accepted", () => assert.deepEqual(validateChallenge(good, pol), { ok: true }));
test("each rule rejects on its own", () => {
  for (const [bad, re] of [
    [{ ...good, scheme: "upto" }, /scheme/], [{ ...good, network: "eip155:1" }, /network/], [{ ...good, asset: "0xevil" }, /token/],
    [{ ...good, payTo: "0xthief" }, /recipient/], [{ ...good, amount: "999999" }, /cap/], [{ ...good, amount: "abc" }, /invalid/],
    [{ ...good, maxTimeoutSeconds: 86400 }, /valid for/],
  ] as const) { const v = validateChallenge(bad as any, pol); assert.equal(v.ok, false); assert.match((v as any).reason, re); }
});
test("empty allow-lists mean 'any' but the amount cap still applies", () => {
  assert.equal(validateChallenge({ ...good, payTo: "0xanyone" }, { maxAmountMicro: 20000 }).ok, true);
  assert.equal(validateChallenge({ ...good, amount: 30000 }, { maxAmountMicro: 20000 }).ok, false);
});
test("policyFromEnv", () => {
  const p = policyFromEnv({ AGENT_ALLOWED_NETWORKS: "eip155:84532, eip155:11155111", AGENT_ALLOWED_PAYTO: "" }, "0.02");
  assert.deepEqual(p.allowedNetworks, ["eip155:84532", "eip155:11155111"]); assert.equal(p.maxAmountMicro, 20000); assert.equal(p.allowedPayTo?.length, 0);
});
test("per-host budget resets each day", () => {
  let day = "d1"; const b = new HostBudget(3000, () => day);
  assert.equal(b.check("a.com", 2000).ok, true); b.record("a.com", 2000);
  assert.equal(b.check("a.com", 2000).ok, false); assert.equal(b.check("b.com", 2000).ok, true);
  day = "d2"; assert.equal(b.check("a.com", 2000).ok, true);
});
test("lost response -> unknown -> no automatic second payment", () => {
  const t = new AttemptTracker();
  assert.equal(t.begin("GET /x").ok, true); t.lost("GET /x");
  assert.equal(t.state("GET /x"), "unknown");
  const again = t.begin("GET /x"); assert.equal(again.ok, false); assert.match((again as any).reason, /may have gone through/);
  assert.deepEqual(t.unknown(), ["GET /x"]);
  t.resolve("GET /x"); assert.equal(t.begin("GET /x").ok, true);
});
test("a completed attempt is not marked lost, and can be repeated deliberately", () => {
  const t = new AttemptTracker(); t.begin("k"); t.complete("k"); t.lost("k");
  assert.equal(t.state("k"), "completed"); assert.equal(t.begin("k").ok, true);
});
