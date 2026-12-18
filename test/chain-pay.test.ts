import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { ChainPay, ChainPayError, makeRpcChain, checkChainAllowed, type ChainPayment } from "../src/chain-pay.ts";

const ANVIL = [process.env.ANVIL_BIN, "/tmp/foundry/anvil", "anvil"].find((p) => p && (p === "anvil" || fs.existsSync(p)))!;
const SENDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", RECV = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", RECV2 = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const mem = () => { let d: { payments: ChainPayment[] } = { payments: [] }; return { load: async () => d, save: async (x: any) => { d = x; } }; };
const rpcAt = (url: string) => async (method: string, params: unknown[] = []) => { const j: any = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); if (j.error) throw new Error(j.error.message); return j.result; };

async function startChain(port: number) {
  let p: ChildProcess | null = null;
  try { p = spawn(ANVIL, ["--port", String(port), "--chain-id", "31339", "--silent"], { stdio: "ignore" }); p.on("error", () => { p = null; }); } catch { return null; }
  const rpc = rpcAt(`http://127.0.0.1:${port}`);
  for (let i = 0; i < 40; i++) { try { await rpc("eth_chainId"); return { p: p!, rpc }; } catch { await new Promise((s) => setTimeout(s, 150)); } }
  p?.kill(); return null;
}

test("chain guards: mainnets refused; unlocked mode only on a private chain", () => {
  assert.throws(() => checkChainAllowed(8453, "key"), /MAINNET/);
  assert.throws(() => checkChainAllowed(84532, "unlocked"), /private chain only/);
  checkChainAllowed(84532, "key"); checkChainAllowed(31339, "unlocked");
});

test("ChainPay on a real anvil chain: settles, duplicate key, failure, daily cap", async (t) => {
  const c = await startChain(8651);
  if (!c) return t.skip("anvil not available");
  try {
    const { deployMockUsdc } = await import("../railway-chain/deploy.mjs" as string);
    const [deployer] = await c.rpc("eth_accounts");
    const token = await deployMockUsdc(c.rpc, deployer, SENDER, 50_000n); // sender holds $0.05 only
    const send = (to: string, data: string) => c.rpc("eth_sendTransaction", [{ from: SENDER, to, data, gas: "0x30000" }]);
    const chain = makeRpcChain({ rpc: c.rpc, chainId: 31339, token, sender: SENDER, send, pollMs: 50 });
    const settled: ChainPayment[] = [];
    const cp = new ChainPay(chain, mem(), (p) => { settled.push(p); }, { minMicro: 1000, maxMicro: 20000, dailyCapMicro: 40000 });

    // 1 real payment: hash, receipt and receiver balance
    const r1 = await cp.pay({ key: "key-aaaaaaaa", to: RECV, amountMicro: 2000 });
    assert.equal(r1.payment.status, "settled"); assert.match(r1.payment.txHash!, /^0x[0-9a-f]{64}$/); assert.ok(r1.payment.block! >= 1);
    assert.equal(await chain.balanceOf(RECV), 2000n); assert.equal(await chain.balanceOf(SENDER), 48000n);
    assert.equal(settled.length, 1);

    // 2 same key again: no second transfer, no second record
    const r2 = await cp.pay({ key: "key-aaaaaaaa", to: RECV, amountMicro: 2000 });
    assert.equal(r2.duplicate, true); assert.equal(r2.payment.id, r1.payment.id);
    assert.equal(await chain.balanceOf(RECV), 2000n); assert.equal(settled.length, 1);

    // 3 validation
    await assert.rejects(cp.pay({ key: "key-bbbbbbbb", to: "0x123", amountMicro: 2000 }), (e: any) => e instanceof ChainPayError && e.status === 400);
    await assert.rejects(cp.pay({ key: "key-bbbbbbbb", to: RECV, amountMicro: 50_000 }), /between/);
    await assert.rejects(cp.pay({ key: "key-bbbbbbbb", to: SENDER, amountMicro: 2000 }), /differ/);

    // 4 daily cap ($0.04): 2000 used, +20000 ok, +20000 refused (would reach 42000)
    assert.equal((await cp.pay({ key: "key-cccccccc", to: RECV2, amountMicro: 20000 })).payment.status, "settled");
    await assert.rejects(cp.pay({ key: "key-dddddddd", to: RECV2, amountMicro: 20000 }), (e: any) => e.status === 429);
    assert.equal(await chain.balanceOf(RECV2), 20000n);

    // 5 failed transaction (sender has only $0.028 left, transfer reverts): failed, no paid status, not counted, no record in settled
    const cp2 = new ChainPay(chain, mem(), (p) => { settled.push(p); }, { minMicro: 1000, maxMicro: 100000, dailyCapMicro: 10_000_000 });
    const bad = await cp2.pay({ key: "key-eeeeeeee", to: RECV, amountMicro: 90000 });
    assert.equal(bad.payment.status, "failed"); assert.equal(settled.length, 2);
    assert.equal(await chain.balanceOf(RECV), 2000n);
    const stats = (await cp2.recent()).filter((p) => p.status === "settled").length; assert.equal(stats, 0);
  } finally { c.p.kill(); }
});

test("MetaMask mode: a wallet-sent transfer is verified on chain and recorded once; wrong receiver / revert / replay refused", async (t) => {
  const c = await startChain(8654);
  if (!c) return t.skip("anvil not available");
  try {
    const { deployMockUsdc } = await import("../railway-chain/deploy.mjs" as string);
    const [deployer] = await c.rpc("eth_accounts");
    const token = await deployMockUsdc(c.rpc, deployer, SENDER, 100_000n);
    const send = (to: string, data: string) => c.rpc("eth_sendTransaction", [{ from: SENDER, to, data, gas: "0x30000" }]);
    const chain = makeRpcChain({ rpc: c.rpc, chainId: 31339, token, sender: "0x0000000000000000000000000000000000000001", send, pollMs: 50 });
    const mined: ChainPayment[] = []; const cp = new ChainPay(chain, mem(), (p) => { mined.push(p); });
    const pad = (a: string) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
    const tx = (to: string, v: bigint) => send(token, "0xa9059cbb" + pad(to) + v.toString(16).padStart(64, "0")).then(async (h: string) => { await chain.waitReceipt(h); return h; });
    const h1 = await tx(RECV, 3000n);
    const a = await cp.recordTransfer({ txHash: h1, expectedTo: RECV });
    assert.equal(a.payment.status, "settled"); assert.equal(a.payment.amountMicro, 3000); assert.equal(a.payment.sender, SENDER.toLowerCase()); assert.equal(mined.length, 1);
    assert.equal((await cp.recordTransfer({ txHash: h1, expectedTo: RECV })).duplicate, true); assert.equal(mined.length, 1);
    await assert.rejects(cp.recordTransfer({ txHash: await tx(RECV2, 3000n), expectedTo: RECV }), /expected receiver/);
    await assert.rejects(cp.recordTransfer({ txHash: await tx(RECV, 50_000n), expectedTo: RECV }), /allowed test range/);
    const rev = await send(token, "0xa9059cbb" + pad(RECV) + (10n ** 12n).toString(16).padStart(64, "0")); await chain.waitReceipt(rev);
    await assert.rejects(cp.recordTransfer({ txHash: rev, expectedTo: RECV }), /reverted/);
    await assert.rejects(cp.recordTransfer({ txHash: "0x" + "9".repeat(64), expectedTo: RECV }), /not found/);
    assert.equal(mined.length, 1);
  } finally { c.p.kill(); }
});

test("reconcile: pending without a hash fails, with a hash is checked on chain (no double pay)", async () => {
  const st = mem(); const d = await st.load();
  const base = {
    method: "auto" as const, sender: SENDER, to: RECV, amountMicro: 1000, chainId: 1, error: null, createdAt: new Date().toISOString(), settledAt: null, block: null };
  d.payments.push({ ...base, id: "a", key: "k1", status: "pending", txHash: null }, { ...base, id: "b", key: "k2", status: "pending", txHash: "0x" + "1".repeat(64), balanceBefore: "0" });
  let sent = 0;
  const fake: any = { chainId: 1, sender: SENDER, balanceOf: async () => 1000n, transfer: async () => { sent++; return "0x"; }, waitReceipt: async () => ({ ok: true, block: 7 }) };
  const cp = new ChainPay(fake, st); assert.equal(await cp.reconcile(), 2);
  const after = (await st.load()).payments; assert.equal(after[0].status, "failed"); assert.equal(after[1].status, "settled"); assert.equal(sent, 0);
});

// ---------- v3: ledger integration, refunds, late confirmation ----------
import { Ledger } from "../src/ledger.ts";
import { SettlementLog } from "../src/settlements.ts";
import { recordChainPayment, backfillChainPayments, chainReceipt, findByCommitment } from "../src/chain-ledger.ts";
import { verifyCommitment } from "../src/commit.ts";
import { executeRefund } from "../src/refund-pay.ts";
import { ReceiptTimeout } from "../src/chain-pay.ts";

const sample = (n: number) => ({ txHash: "0x" + String(n).repeat(64), chainId: 31338, sender: SENDER, to: RECV, amountMicro: 2000, block: 10 + n, method: "metamask", settledAt: "2026-12-10T10:00:00.000Z", createdAt: "2026-12-10T10:00:00.000Z" });

test("ledger: a confirmed ChainPay payment gets an entry, a proof, a settlement; the same tx is never added twice", () => {
  const ledger = new Ledger(), st = new SettlementLog();
  const a = recordChainPayment(ledger, st, sample(1), "2026-12-10T10:00:01Z");
  assert.equal(a.duplicate, false); assert.equal(a.entry.route, "/chain-pay"); assert.equal(a.entry.buyer, SENDER); assert.equal(a.entry.priceMicro, 2000);
  assert.equal(st.size, 1); assert.equal(st.recent(1)[0].transaction, sample(1).txHash); assert.equal(st.recent(1)[0].network, "eip155:31338");
  // the receipt re-verifies with the same SHA-256 rule the Verify tool uses
  assert.ok(verifyCommitment(a.receipt.commitment, a.receipt.nonce, a.receipt.body));
  assert.ok(!verifyCommitment(a.receipt.commitment, a.receipt.nonce, a.receipt.body + " "));
  const b = recordChainPayment(ledger, st, sample(1), "2026-12-10T10:05:00Z");
  assert.equal(b.duplicate, true); assert.equal(b.entry.id, a.entry.id); assert.equal(ledger.pending.length, 1); assert.equal(st.size, 1);
  // sealed into a block: dispute and refund look the entry up by id (ledger.proofFor) and need the payer to match
  ledger.seal("2026-12-10T10:01:00Z");
  const found = ledger.proofFor(a.entry.id); assert.ok(found); assert.equal(found!.entry.buyer, SENDER);
  assert.equal(ledger.firstBroken(), -1);
  assert.equal(findByCommitment(ledger, chainReceipt(sample(1)).commitment)!.id, a.entry.id); // still found after sealing: no duplicate
  assert.equal(recordChainPayment(ledger, st, sample(1), "x").duplicate, true);
});

test("ledger backfill: only settled payments, only once", () => {
  const ledger = new Ledger(), st = new SettlementLog();
  const list = [{ ...sample(1), status: "settled" }, { ...sample(2), status: "failed" }, { ...sample(3), status: "pending" }, { ...sample(4), status: "settled" }];
  assert.equal(backfillChainPayments(ledger, st, list, "2026-12-10T10:00:00Z"), 2);
  assert.equal(backfillChainPayments(ledger, st, list, "2026-12-10T10:00:00Z"), 0);
  assert.equal(ledger.pending.length, 2);
});

test("late confirmation: a receipt timeout stays PENDING, reconcile settles it once, no second transfer", async () => {
  let transfers = 0, mined = false, bal = 0n; const settled: ChainPayment[] = [];
  const chain: any = { chainId: 31338, sender: SENDER, token: "0x" + "a".repeat(40), balanceOf: async () => bal,
    transfer: async () => { transfers++; return "0x" + "b".repeat(64); },
    waitReceipt: async () => { if (!mined) throw new ReceiptTimeout(); return { ok: true, block: 5 }; } };
  const cp = new ChainPay(chain, mem(), (p) => { settled.push(p); }, { minMicro: 1000, maxMicro: 20000, dailyCapMicro: 100000 });
  const r = await cp.pay({ key: "late-key-1", to: RECV, amountMicro: 2000 });
  assert.equal(r.payment.status, "pending"); assert.equal(settled.length, 0);                        // not paid, not failed
  assert.equal((await cp.pay({ key: "late-key-1", to: RECV, amountMicro: 2000 })).duplicate, true);   // a retry does not send again
  mined = true; bal = 2000n;
  assert.equal(await cp.reconcile(), 1);
  const after = await cp.get(r.payment.id); assert.equal(after!.status, "settled"); assert.equal(settled.length, 1); assert.equal(transfers, 1);
});

test("network error before sending is a clean failure; RPC error while reconciling stays pending", async () => {
  const chain: any = { chainId: 31338, sender: SENDER, token: "0x" + "a".repeat(40), balanceOf: async () => { throw new Error("ECONNREFUSED"); }, transfer: async () => "0x", waitReceipt: async () => ({ ok: true, block: 1 }) };
  const cp = new ChainPay(chain, mem());
  const r = await cp.pay({ key: "neterr-key-1", to: RECV, amountMicro: 2000 });
  assert.equal(r.payment.status, "failed"); assert.match(r.payment.error!, /ECONNREFUSED/);
  const st = mem(); const d = await st.load();
  d.payments.push({ id: "p", key: "k", to: RECV, sender: SENDER, amountMicro: 2000, chainId: 31338, method: "auto", status: "pending", txHash: "0x" + "c".repeat(64), block: null, error: null, createdAt: new Date().toISOString(), settledAt: null, balanceBefore: "0" });
  const down: any = { ...chain, balanceOf: async () => 0n, waitReceipt: async () => { throw new Error("RPC down"); } };
  await new ChainPay(down, st).reconcile(); assert.equal((await st.load()).payments[0].status, "pending");
});

test("refund on a real anvil chain: seller pays the payer back, balances move, revert and low funds refused", async (t) => {
  const c = await startChain(8655);
  if (!c) return t.skip("anvil not available");
  try {
    const { deployMockUsdc } = await import("../railway-chain/deploy.mjs");
    const acc: string[] = await c.rpc("eth_accounts"); const SELLER = acc[2], PAYER = acc[3];
    const token = await deployMockUsdc(c.rpc, acc[0], SELLER, 5000n);
    const chain = makeRpcChain({ rpc: c.rpc, chainId: 31339, token, sender: SELLER, send: (to, data) => c.rpc("eth_sendTransaction", [{ from: SELLER, to, data, gas: "0x30000" }]), pollMs: 50 });
    const out = await executeRefund(chain, { payer: PAYER, amountMicro: 2000 });
    assert.match(out.tx, /^0x[0-9a-f]{64}$/); assert.ok(out.block >= 1);
    assert.equal(await chain.balanceOf(PAYER), 2000n); assert.equal(await chain.balanceOf(SELLER), 3000n);
    await assert.rejects(executeRefund(chain, { payer: PAYER, amountMicro: 9000 }), /seller wallet has/);   // not enough funds: nothing sent
    await assert.rejects(executeRefund(chain, { payer: "0x12", amountMicro: 1 }), /valid address/);
    assert.equal(await chain.balanceOf(PAYER), 2000n);
  } finally { c.p.kill(); }
});

test("verify on chain: confirms the exact transfer; says why when pending, failed, missing, reverted, wrong amount", async () => {
  const st = mem(); const d = await st.load();
  const base = { method: "auto" as const, sender: SENDER, to: RECV, amountMicro: 2000, chainId: 1, error: null, createdAt: new Date().toISOString(), settledAt: null, block: 5 };
  const H = (n: string) => "0x" + n.repeat(64);
  d.payments.push({ ...base, id: "ok", key: "1", status: "settled", txHash: H("1") }, { ...base, id: "wrong", key: "2", status: "settled", txHash: H("2") },
    { ...base, id: "gone", key: "3", status: "settled", txHash: H("3") }, { ...base, id: "rev", key: "4", status: "settled", txHash: H("4") },
    { ...base, id: "pen", key: "5", status: "pending", txHash: H("5") }, { ...base, id: "bad", key: "6", status: "failed", txHash: null, error: "insufficient funds" });
  const tr = (v: bigint) => [{ from: SENDER, to: RECV, value: v }];
  const table: Record<string, any> = { [H("1")]: { ok: true, block: 5, transfers: tr(2000n) }, [H("2")]: { ok: true, block: 5, transfers: tr(1n) }, [H("4")]: { ok: false, block: 5, transfers: [] } };
  const chain: any = { chainId: 1, sender: SENDER, inspect: async (h: string) => table[h] ?? null };
  const cp = new ChainPay(chain, st);
  assert.deepEqual(await cp.verifyOnChain("ok"), { verified: true, reason: "Confirmed: the chain shows this exact transfer.", block: 5 });
  assert.match((await cp.verifyOnChain("wrong")).reason, /does not contain/);
  assert.match((await cp.verifyOnChain("gone")).reason, /no record/);
  assert.match((await cp.verifyOnChain("rev")).reason, /reverted/);
  assert.match((await cp.verifyOnChain("pen")).reason, /pending/i);
  assert.match((await cp.verifyOnChain("bad")).reason, /Not paid: insufficient funds/);
  await assert.rejects(() => cp.verifyOnChain("nope"), /not found/);
  const down = new ChainPay({ ...chain, inspect: async () => { throw new Error("rpc down"); } }, st);
  await assert.rejects(() => down.verifyOnChain("ok"), /Could not reach the chain/);
});
