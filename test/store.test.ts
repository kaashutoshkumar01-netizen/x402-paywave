// Runs the REAL SQL against a real PostgreSQL. Set PWTEST_PG="-h /tmp -p 45432 -U postgres -d paywave" (a database with
// database/schema.sql applied). Without it these tests are skipped. A tiny psql-backed client stands in for `pg`.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { PgStore, type Db } from "../src/store.ts";
import { decide, reconcile, FAIL_AFTER_MS, RECONCILING_AFTER_MS } from "../src/reconcile.ts";
import { checkTransfer, TRANSFER_TOPIC } from "../src/verifytx.ts";

const PG = process.env.PWTEST_PG;
const lit = (v: unknown) => v === null || v === undefined ? "NULL" : typeof v === "number" || typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
function parseCsv(t: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; } else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
const psqlDb: Db = {
  async query(text, params = []) {
    const sql = text.replace(/\$(\d+)/g, (_m, n) => lit(params[Number(n) - 1]));
    const out = execFileSync("psql", [...PG!.split(" "), "-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" });
    const rows = parseCsv(out.trimEnd()); if (!rows.length || !rows[0].length || rows[0][0] === "") return { rows: [] };
    const [head, ...body] = rows;
    return { rows: body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === "" ? null : r[i]]))) };
  },
};

const A = "0x" + "a".repeat(40), SELLER = "0x" + "1".repeat(40), TOKEN = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const pad = (a: string) => "0x" + "0".repeat(24) + a.slice(2);
const goodReceipt = (amt: number) => ({ status: "success", logs: [{ address: TOKEN, topics: [TRANSFER_TOPIC, pad(A), pad(SELLER)], data: "0x" + amt.toString(16).padStart(64, "0") }] });

test("decide(): pure reconciliation rules", () => {
  assert.equal(decide({ txHash: null, ageMs: 1000 }, null).status, "pending");
  assert.equal(decide({ txHash: null, ageMs: RECONCILING_AFTER_MS }, null).status, "reconciling");
  assert.equal(decide({ txHash: null, ageMs: FAIL_AFTER_MS }, null).status, "failed");
  assert.equal(decide({ txHash: "0x1", ageMs: 10 }, null).status, "pending"); // RPC down: leave alone
  const ok = checkTransfer(goodReceipt(2000), { token: TOKEN, to: SELLER, minMicro: 2000 });
  assert.deepEqual(decide({ txHash: "0x1", ageMs: 10 }, ok), { status: "settled", verified: true });
  const wrong = checkTransfer(goodReceipt(1), { token: TOKEN, to: SELLER, minMicro: 2000 });
  assert.equal(decide({ txHash: "0x1", ageMs: 10 }, wrong).status, "failed"); // mined but too little
  const none = checkTransfer(null, { token: TOKEN, to: SELLER, minMicro: 1 });
  assert.equal(decide({ txHash: "0x1", ageMs: 10 }, none).status, "reconciling"); // not mined yet
});

test("PgStore against real PostgreSQL: idempotency, linking, verified-only revenue, reconciliation", { skip: !PG }, async () => {
  psqlDb.query("TRUNCATE transactions, payments, documents RESTART IDENTITY CASCADE");
  const s = new PgStore(psqlDb);
  // documents round-trip (JSON with quotes and commas)
  await s.putDoc("registry", JSON.stringify({ a: "it's, \"quoted\"", n: [1, 2] }));
  assert.deepEqual(JSON.parse((await s.getDoc("registry"))!), { a: "it's, \"quoted\"", n: [1, 2] });
  await s.putDoc("registry", JSON.stringify({ v: 2 }));
  assert.deepEqual(JSON.parse((await s.getDoc("registry"))!), { v: 2 });
  assert.equal(await s.getDoc("missing"), null);

  const base = { apiId: null, route: "/v1/data/stats", buyer: A, providerWallet: SELLER, amountMicro: 3000, token: TOKEN, network: "eip155:84532", tier: "normal" };
  const p1 = await s.recordPayment({ ...base, idemKey: "k1" });
  assert.equal(p1.duplicate, false);
  const again = await s.recordPayment({ ...base, idemKey: "k1" }); // replayed request
  assert.deepEqual(again, { id: p1.id, duplicate: true });
  const p2 = await s.recordPayment({ ...base, idemKey: "k2", amountMicro: 5000 });
  assert.notEqual(p2.id, p1.id);
  assert.equal(await s.revenueMicro(), 0); // nothing verified yet: revenue is 0 even though 2 payments are logged

  // facilitator reports two transactions: they link to the oldest pending payments in order
  const tx1 = "0x" + "11".repeat(32), tx2 = "0x" + "22".repeat(32);
  assert.equal(await s.attachTransaction(tx1, "eip155:84532", A.toUpperCase().replace("0X", "0x"), "/v1/data/stats"), p1.id); // case-insensitive buyer
  assert.equal(await s.attachTransaction(tx2, "eip155:137", A, "/v1/data/stats", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"), p2.id); // paid on Polygon
  assert.deepEqual((await s.pending()).filter((p) => p.id === p2.id).map((p) => [p.network, p.token]), [["eip155:137", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"]]);
  assert.equal(await s.attachTransaction("0x" + "33".repeat(32), "eip155:84532", A, "/v1/data/stats"), null); // nothing left to link
  assert.equal(await s.attachTransaction(tx1, "eip155:84532", A, "/v1/data/stats"), null); // same hash twice is ignored

  // reconcile: tx1 is real and correct, tx2 moved too little
  const receipts: Record<string, any> = { [tx1]: goodReceipt(3000), [tx2]: goodReceipt(10) };
  const res = await reconcile(s, async (p) => checkTransfer(receipts[p.txHash!], { token: p.token, to: p.providerWallet, minMicro: p.amountMicro }));
  assert.deepEqual(res, { settled: 1, failed: 1, waiting: 0 });
  assert.equal(await s.revenueMicro(), 3000); // only the verified, settled payment counts
  assert.deepEqual(await s.counts(), { settled: 1, failed: 1 });
  assert.equal((await s.pending()).length, 0);
  const recent = await s.recentPayments(10); // payments.json replacement
  assert.equal(recent.length, 2); assert.equal(recent[0].priceMicro, 3000); assert.equal(recent[1].priceMicro, 5000); assert.match(recent[0].time, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/); assert.equal(Date.parse(recent[0].time) > Date.now() - 60000, true);
});
