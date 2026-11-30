import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { renderMetrics, alerts, type Snapshot } from "../src/metrics.ts";
import { sendMail } from "../src/mailer.ts";
import { resolveNetwork } from "../src/networks.ts";

const snap: Snapshot = { paidCalls: 7, verifiedRevenueMicro: 12000, paymentsByStatus: { settled: 5, pending: 1 }, publishedApis: 9, providers: 2, apisUnhealthy: 0, oldestPendingMs: 1000, ledgerBlocks: 3, ledgerValid: true, uptimeSec: 60 };
test("metrics are valid Prometheus text", () => {
  const m = renderMetrics(snap);
  assert.match(m, /^# HELP paywave_paid_calls/m); assert.match(m, /^paywave_paid_calls 7$/m);
  assert.match(m, /paywave_payments\{status="settled"\} 5/); assert.match(m, /paywave_ledger_valid 1/);
  assert.ok(!renderMetrics({ ...snap, verifiedRevenueMicro: null }).includes("verified_revenue"));
});
test("alerts: healthy is quiet, problems are loud", () => {
  assert.deepEqual(alerts(snap), []);
  const a = alerts({ ...snap, ledgerValid: false, paymentsByStatus: { failed: 2 }, oldestPendingMs: 11 * 60_000, apisUnhealthy: 1 });
  assert.equal(a.filter((x) => x.level === "critical").length, 2); assert.equal(a.length, 4);
});
test("mailer posts JSON to the relay and reports failures", async () => {
  let got: any = null;
  const srv = http.createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { got = { auth: req.headers.authorization, body: JSON.parse(b) }; res.writeHead(req.url === "/bad" ? 500 : 200).end("ok"); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as any).port;
  try {
    assert.deepEqual(await sendMail({ webhookUrl: `http://127.0.0.1:${port}/m`, token: "t" }, "a@b.co", "Hi", "link"), { ok: true });
    assert.equal(got.auth, "Bearer t"); assert.equal(got.body.to, "a@b.co");
    assert.equal((await sendMail({ webhookUrl: `http://127.0.0.1:${port}/bad` }, "a@b.co", "s", "t")).ok, false);
  } finally { srv.close(); }
  assert.equal((await sendMail({}, "a@b.co", "s", "t")).ok, false);
  assert.match((await sendMail({ webhookUrl: "http://evil.example.com/x" }, "a@b.co", "s", "t")).error!, /https/);
});
test("CDP mode needs no FACILITATOR_URL on mainnet but still needs confirmation", () => {
  assert.throws(() => resolveNetwork({ NETWORK: "eip155:8453", FACILITATOR_AUTH: "cdp" }), /CONFIRM_MAINNET/);
  assert.equal(resolveNetwork({ NETWORK: "eip155:8453", FACILITATOR_AUTH: "cdp", CONFIRM_MAINNET: "yes" }).facilitatorUrl, "cdp");
});
