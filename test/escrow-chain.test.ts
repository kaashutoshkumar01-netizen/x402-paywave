// Real-chain test: anvil + the real TaskEscrow bytecode. Skipped unless Foundry is available (set PWTEST_FOUNDRY=/path/to/foundry/bin, default /tmp/foundry).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { makeEscrowChain, checkEscrowForTask, decodeTask, type Rpc } from "../src/escrow.ts";
import { makeSigner, receiptDigest } from "../src/delivery.ts";
import { makeTaskServices } from "../src/services-tasks.ts";
import { makePlanner } from "../src/llm-planner.ts";
import { EvidenceTracker } from "../src/trust.ts";
import { BASE_SERVICES } from "../src/catalog.ts";

const F = process.env.PWTEST_FOUNDRY ?? "/tmp/foundry", PROJ = process.env.PWTEST_FPROJ ?? "/tmp/fproj", SOLC = process.env.PWTEST_SOLC ?? "/tmp/solc/solc";
const have = fs.existsSync(`${F}/anvil`) && fs.existsSync(`${PROJ}/src/TaskEscrow.sol`) && fs.existsSync(SOLC);
const PORT = 48600 + Math.floor(Math.random() * 300), URL = `http://127.0.0.1:${PORT}`;
const VERIFIER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", BUYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", PROVIDER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const run = (bin: string, args: string[]) => execFileSync(`${F}/${bin}`, args, { encoding: "utf8", cwd: PROJ });
const rpc: Rpc = async (method, params) => { const r = await fetch(URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); const j: any = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; };
const sendFrom = (from: string) => (to: string, data: string) => rpc("eth_sendTransaction", [{ from, to, data }]) as Promise<string>;
const deploy = (c: string, args: string[] = []) => /Deployed to: (0x[0-9a-fA-F]{40})/.exec(run("forge", ["create", c, "--use", SOLC, "--via-ir", "--evm-version", "cancun", "--rpc-url", URL, "--unlocked", "--from", VERIFIER, "--broadcast", ...(args.length ? ["--constructor-args", ...args] : [])]))![1];

test("escrow on a real chain: open, task runs, delivery confirmed with the receipt digest, release after the window", { skip: !have && "needs Foundry (anvil, forge, solc)" }, async () => {
  const anvil = spawn(`${F}/anvil`, ["--port", String(PORT), "--silent"], { stdio: "ignore" });
  try {
    for (let i = 0; i < 40; i++) { try { await rpc("eth_chainId", []); break; } catch { await new Promise((r) => setTimeout(r, 150)); } }
    const escrow = deploy("src/TaskEscrow.sol:TaskEscrow", [VERIFIER, "86400"]);
    const usdc = deploy("test/TaskEscrow.t.sol:MockUSDC");
    const ID = "0x" + "ab".repeat(32);
    const cast = (...a: string[]) => run("cast", [...a, "--rpc-url", URL, "--unlocked", "--from", BUYER]);
    cast("send", usdc, "mint(address,uint256)", BUYER, "1000000"); cast("send", usdc, "approve(address,uint256)", escrow, "1000000");
    const deadline = Math.floor(Date.now() / 1000) + 3600;
    cast("send", escrow, "open(bytes32,address,address,uint256,uint64)", ID, PROVIDER, usdc, "50000", String(deadline));

    const chain = makeEscrowChain(escrow, rpc, sendFrom(VERIFIER));
    const t = await chain.getTask(ID);
    assert.equal(t.status, 1); assert.equal(t.amount, 50000n); assert.equal(t.provider, PROVIDER.toLowerCase()); assert.equal(t.token, usdc.toLowerCase()); assert.equal(t.deadline, deadline);
    assert.equal((await chain.getTask("0x" + "cd".repeat(32))).status, 0);
    const want = { provider: PROVIDER, token: usdc, minAmount: 1n, nowSec: Math.floor(Date.now() / 1000) };
    assert.equal(checkEscrowForTask(t, want), null);
    assert.match(checkEscrowForTask(t, { ...want, provider: BUYER })!, /provider/);
    assert.match(checkEscrowForTask(t, { ...want, minAmount: 60000n })!, /below/);
    assert.match(checkEscrowForTask(t, { ...want, nowSec: deadline })!, /deadline/);
    assert.match(checkEscrowForTask(decodeTask("0x" + "00".repeat(32 * 9)), want)!, /not found/);

    // The real task service, with a real escrow behind it.
    const signer = makeSigner({}), now = () => Date.now();
    const [runSvc] = makeTaskServices(BASE_SERVICES, signer, new EvidenceTracker(), makePlanner(BASE_SERVICES), () => ({ chain, provider: PROVIDER, token: usdc, now }));
    await assert.rejects(async () => runSvc.handler({ intent: "convert 5 USD to INR", escrowId: "0x" + "cd".repeat(32) }), /escrow refused: escrow not found/);
    const out: any = await runSvc.handler({ intent: "distance between Bengaluru and Delhi", escrowId: ID });
    assert.equal(out.status, "completed"); assert.equal(out.receipt.body.escrowId, ID);
    assert.equal(out.escrow.digest, receiptDigest(out.receipt)); assert.match(out.escrow.confirmTx, /^0x[0-9a-f]{64}$/);

    // The confirmation was sent as an unlocked transaction; give the node a moment to include it (this made the test flaky under load).
    let after = await chain.getTask(ID);
    for (let i = 0; i < 30 && after.status !== 2; i++) { await new Promise((r) => setTimeout(r, 100)); after = await chain.getTask(ID); }
    assert.equal(after.status, 2);                                   // Delivered
    assert.equal(after.receiptHash, receiptDigest(out.receipt));     // the chain stores exactly the receipt digest
    await assert.rejects(async () => runSvc.handler({ intent: "convert 5 USD to INR", escrowId: ID }), /escrow refused: escrow is Delivered/);

    await rpc("evm_increaseTime", [86401]); await rpc("evm_mine", []);
    run("cast", ["send", escrow, "release(bytes32)", ID, "--rpc-url", URL, "--unlocked", "--from", BUYER]);
    assert.equal((await chain.getTask(ID)).status, 4);               // Released
    assert.equal(run("cast", ["call", usdc, "balanceOf(address)(uint256)", PROVIDER, "--rpc-url", URL]).trim().split(" ")[0], "50000");
  } finally { anvil.kill(); }
});

test("a task that does not complete leaves the escrow Open (no confirmation)", async () => {
  const calls: string[] = [];
  const chain = { getTask: async () => ({ buyer: "0x1", provider: "0xaa", token: "0xbb", amount: 5n, deadline: Math.floor(Date.now() / 1000) + 3600, deliveredAt: 0, disputedAt: 0, status: 1, receiptHash: "0x" }), confirmDelivery: async (id: string) => { calls.push(id); return "0xtx"; } };
  const boom = BASE_SERVICES.map((s) => (s.path === "/v1/maps/distance" ? { ...s, handler: () => { throw new Error("down"); } } : s));
  const [runSvc] = makeTaskServices(boom, makeSigner({}), new EvidenceTracker(), makePlanner(boom), () => ({ chain, provider: "0xaa", token: "0xbb" }));
  const out: any = await runSvc.handler({ intent: "distance between Bengaluru and Delhi", escrowId: "0x" + "11".repeat(32) });
  assert.equal(out.status, "partial"); assert.equal(calls.length, 0); assert.match(out.escrow.note, /NOT confirmed/);
  const noEsc = makeTaskServices(BASE_SERVICES, makeSigner({}), new EvidenceTracker(), makePlanner(BASE_SERVICES))[0];
  await assert.rejects(async () => noEsc.handler({ intent: "convert 5 USD to INR", escrowId: "0x" + "11".repeat(32) }), /no escrow configured/);
  assert.match(noEsc.validate({ intent: "convert 5 USD to INR", escrowId: "nope" })!, /32 bytes/);
});
