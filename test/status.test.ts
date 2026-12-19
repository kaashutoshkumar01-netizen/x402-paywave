import test from "node:test";
import assert from "node:assert/strict";
import { overall, timed, RequestStats, AlertNotifier, webhookSender, type Check } from "../src/status.ts";

test("overall: critical down = down, other problems = degraded, off is ignored", () => {
  assert.equal(overall([{ name: "a", state: "ok" }, { name: "b", state: "off" }]), "ok");
  assert.equal(overall([{ name: "a", state: "ok" }, { name: "rpc", state: "down" }]), "degraded");
  assert.equal(overall([{ name: "db", state: "down", critical: true }, { name: "x", state: "ok" }]), "down");
  assert.equal(overall([{ name: "p", state: "degraded", critical: true }]), "degraded");
});
test("timed: ok, false, throw and timeout; error text is never leaked", async () => {
  assert.equal((await timed("a", async () => true)).state, "ok");
  assert.equal((await timed("a", async () => false, { downDetail: "no answer" })).detail, "no answer");
  const t = await timed("a", async () => { throw new Error("connect ECONNREFUSED https://secret.example/key=abc"); });
  assert.equal(t.state, "down"); assert.equal(t.detail, "unreachable"); assert.doesNotMatch(JSON.stringify(t), /secret|abc/);
  const slow = await timed("a", () => new Promise<boolean>((r) => setTimeout(() => r(true), 300)), { timeoutMs: 20 });
  assert.equal(slow.state, "down"); assert.equal(slow.detail, "timed out");
});
test("RequestStats: windows, 5xx rate and percentiles", () => {
  const s = new RequestStats(200);
  for (let i = 1; i <= 100; i++) s.record(i <= 4 ? 500 : i <= 10 ? 404 : i <= 12 ? 402 : 200, i, 1_000_000);
  s.record(200, 5, 1_000_000 - 10 * 60_000); // too old
  const r = s.snapshot(5 * 60_000, 1_000_000);
  assert.equal(r.total, 100); assert.equal(r.server5xx, 4); assert.equal(r.client4xx, 8); assert.equal(r.paymentRequired402, 2);
  assert.equal(r.errorRate, 0.04); assert.equal(r.p50ms, 51); assert.equal(r.p95ms, 96);
  assert.equal(new RequestStats().snapshot().total, 0);
});
test("RequestStats keeps only the newest max rows", () => {
  const s = new RequestStats(10); for (let i = 0; i < 50; i++) s.record(200, i, 1); assert.equal(s.snapshot(1e9, 2).total, 10);
});
test("AlertNotifier: alert after 2 bad checks, one message only, recovery message, off ignored, send failure swallowed", async () => {
  const sent: string[] = [];
  const n = new AlertNotifier(async (t) => { sent.push(t); }, { failAfter: 2 });
  const bad: Check[] = [{ name: "database", state: "down", detail: "timed out" }, { name: "chain", state: "off" }];
  assert.deepEqual(await n.observe(bad, 1), []);                  // first miss: no alert yet
  assert.equal((await n.observe(bad, 2)).length, 1);               // second: alert
  assert.deepEqual(await n.observe(bad, 3), []);                   // no spam
  assert.match(sent[0], /ALERT: database is down \(timed out\)/);
  assert.deepEqual(await n.observe([{ name: "database", state: "ok" }], 4), ["RECOVERED: database is ok again."]);
  assert.deepEqual(await n.observe([{ name: "database", state: "ok" }], 5), []);
  await n.observe(bad, 6); // one miss after recovery must not alert
  assert.equal(sent.length, 2);
  const broken = new AlertNotifier(async () => { throw new Error("webhook down"); }, { failAfter: 1 });
  assert.equal((await broken.observe(bad, 1)).length, 1); // does not throw
});
test("AlertNotifier: a long outage re-reminds after the long cooldown", async () => {
  const sent: string[] = []; const n = new AlertNotifier(async (t) => { sent.push(t); }, { failAfter: 1, cooldownMs: 1000 });
  const bad: Check[] = [{ name: "x", state: "down" }];
  await n.observe(bad, 0); await n.observe(bad, 5000); assert.equal(sent.length, 1);
  await n.observe(bad, 12_000); assert.match(sent[1], /STILL DOWN/);
});
test("webhookSender: https only (http for localhost), posts text, throws on non-2xx", async () => {
  assert.throws(() => webhookSender("http://example.com/hook"), /https/);
  assert.throws(() => webhookSender("nope"), /valid URL/);
  let body: any = null;
  const fake = (async (_u: any, init: any) => { body = JSON.parse(init.body); return { ok: true, status: 200 }; }) as any;
  await webhookSender("http://127.0.0.1:9/hook", fake)("hello");
  assert.deepEqual(body, { text: "hello", content: "hello" });
  await assert.rejects(webhookSender("https://hooks.example.com/x", (async () => ({ ok: false, status: 500 })) as any)("x"), /500/);
});
