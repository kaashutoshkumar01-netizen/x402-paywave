import test from "node:test";
import assert from "node:assert/strict";
import { Auditor, auditOne, recipientFor, type AuditDeps } from "../src/onchain-audit.ts";
import { TRANSFER_TOPIC, type Receipt } from "../src/verifytx.ts";
import { fetchReceipt } from "../src/rpc-receipt.ts";

const TOKEN = "0x036CbD53842c5426634e7929541eC2318f3dCF7e", SELLER = "0x" + "a1".repeat(20), PROV = "0x" + "b2".repeat(20), PAYER = "0x" + "c3".repeat(20);
const pad = (a: string) => "0x" + "0".repeat(24) + a.slice(2);
const hex = (n: number) => "0x" + n.toString(16).padStart(64, "0");
const rcpt = (to: string, micro: number, status = "success", token = TOKEN): Receipt => ({ status, logs: [{ address: token, topics: [TRANSFER_TOPIC, pad(PAYER), pad(to)], data: hex(micro) }] });
const S = (tx: string, route = "/v1/data/stats") => ({ time: "t", transaction: tx, payer: PAYER, network: "eip155:84532", route });
const deps = (m: Record<string, Receipt | null | "boom">, over: Partial<AuditDeps> = {}): AuditDeps => ({
  receiptFor: async (tx) => { const v = m[tx]; if (v === "boom") throw new Error("down"); return v ?? null; },
  token: TOKEN, sellerWallet: SELLER, providerWallet: (id) => (id === "weather" ? PROV : null), expectedMicro: () => 1000, ...over,
});

test("matching transfer is verified", async () => {
  const r = await auditOne(S("0x1"), deps({ "0x1": rcpt(SELLER, 1000) }));
  assert.equal(r.state, "verified"); assert.equal(r.paidMicro, 1000);
});
test("gateway route expects the PROVIDER wallet, not the seller", async () => {
  assert.equal(recipientFor("/gw/weather", deps({})), PROV);
  assert.equal(recipientFor("https://x.io/gw/weather?q=1", deps({})), PROV);
  assert.equal((await auditOne(S("0x2", "/gw/weather"), deps({ "0x2": rcpt(PROV, 1000) }))).state, "verified");
  const wrong = await auditOne(S("0x3", "/gw/weather"), deps({ "0x3": rcpt(SELLER, 1000) }));
  assert.equal(wrong.state, "mismatch"); assert.match(wrong.detail, /recipient/i);
});
test("underpayment, wrong token, reverted, missing, RPC failure", async () => {
  assert.equal((await auditOne(S("0x4"), deps({ "0x4": rcpt(SELLER, 999) }))).state, "mismatch");
  assert.equal((await auditOne(S("0x5"), deps({ "0x5": rcpt(SELLER, 1000, "success", "0x" + "dd".repeat(20)) }))).state, "mismatch");
  assert.equal((await auditOne(S("0x6"), deps({ "0x6": rcpt(SELLER, 1000, "reverted") }))).state, "reverted");
  assert.equal((await auditOne(S("0x7"), deps({}))).state, "not_found");
  assert.equal((await auditOne(S("0x8"), deps({ "0x8": "boom" }))).state, "error");
});
test("auditor: verified is final, others re-checked, health only degrades on contradictions", async () => {
  const a = new Auditor(); const m: Record<string, any> = { "0xa": rcpt(SELLER, 1000) };
  const d = deps(m, { receiptFor: async (tx) => { calls++; return m[tx] ?? null; } }); let calls = 0;
  await a.run([S("0xa"), S("0xb")], d); assert.equal(calls, 2);
  assert.equal(a.health().state, "ok"); assert.match(a.health().detail, /1\/2.*1 not mined/);
  m["0xb"] = rcpt(SELLER, 1000); await a.run([S("0xa"), S("0xb")], d); assert.equal(calls, 3); // 0xa skipped
  assert.equal(a.summary().verified, 2);
  m["0xc"] = rcpt(SELLER, 5); await a.run([S("0xc")], d);
  assert.equal(a.health().state, "degraded");
  assert.equal(new Auditor().health().state, "off");
});
test("maxPerRun limits chain calls", async () => {
  const a = new Auditor(); let n = 0;
  await a.run(Array.from({ length: 10 }, (_, i) => S("0x" + i)), deps({}, { receiptFor: async () => { n++; return null; } }), { maxPerRun: 3 });
  assert.equal(n, 3);
});
test("fetchReceipt maps JSON-RPC receipts", async () => {
  const ok = await fetchReceipt(async () => ({ status: "0x1", logs: [{ address: TOKEN, topics: [TRANSFER_TOPIC], data: "0x0" }] }), "0x1");
  assert.equal(ok?.status, "success");
  assert.equal((await fetchReceipt(async () => ({ status: "0x0", logs: [] }), "0x1"))?.status, "reverted");
  assert.equal(await fetchReceipt(async () => null, "0x1"), null);
});
