// Check the ledger against the blockchain without trusting the server. Pure checks always run; the real-chain test needs Foundry (anvil + forge).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { Ledger, entryLeaf, blockHash, GENESIS_PREV, type Block } from "../src/ledger.ts";
import { merkleRoot } from "../src/merkle.ts";
import { decodeReceiptLog, fetchChainReceipts, verifyAnchors, verifyEntry, RECEIPT_RECORDED_TOPIC, type ChainReceipt } from "../src/anchor-verify.ts";

const entry = (i: number) => ({ time: "2026-12-12T00:00:00.000Z", route: "/v1/x", priceMicro: 1000, buyer: "0x" + String(i).padStart(40, "0"), commitment: "c".repeat(64), tier: "normal" });
function makeLedger(n: number) { const l = new Ledger(); for (let b = 0; b < n; b++) { for (let k = 0; k < 3; k++) l.add(entry(b * 3 + k)); l.seal(`2026-12-12T00:00:0${b}.000Z`); } return l; }
const rc = (h: number, root: string, i = h): ChainReceipt => ({ index: i, buyer: "0x" + "0".repeat(40), route: `ledger-block-${h}`, amountMicro: 0, commitment: "0x" + root, time: "t" });

test("verifyAnchors: anchored, not anchored, and a rewritten block that no longer matches the chain", () => {
  const l = makeLedger(3);
  const r = verifyAnchors(l.blocks, [rc(0, l.blocks[0].merkleRoot), rc(1, l.blocks[1].merkleRoot)]);
  assert.deepEqual(r.perBlock.map((b) => b.status), ["anchored", "anchored", "not-anchored"]);
  assert.equal(r.ok, true); assert.equal(r.notAnchored, 1);
  // a forged but self-consistent block 1: only the chain remembers the original root
  const forged: Block[] = []; let prev = GENESIS_PREV;
  l.blocks.forEach((b, h) => { const entries = b.entries.map((e, i) => (h === 1 && i === 0 ? { ...e, priceMicro: 5 } : e)); const root = merkleRoot(entries.map(entryLeaf)); const nb = { ...b, entries, merkleRoot: root, prevHash: prev, hash: blockHash(h, prev, root, b.time, entries.length) }; forged.push(nb); prev = nb.hash; });
  const bad = verifyAnchors(forged, [rc(0, l.blocks[0].merkleRoot), rc(1, l.blocks[1].merkleRoot)]);
  assert.equal(bad.chainValid, true, "the forgery is valid on its own");
  assert.equal(bad.perBlock[1].status, "mismatch"); assert.equal(bad.ok, false);
  // a naive edit is caught by the hash chain alone
  const naive = JSON.parse(JSON.stringify(l.blocks)) as Block[]; naive[2].entries[0].priceMicro = 7;
  assert.equal(verifyAnchors(naive, []).firstBroken, 2);
});

test("verifyEntry: proof must reach the root AND the root must be the one on chain", () => {
  const l = makeLedger(2), p = l.proofFor(4)!;
  const ok = verifyAnchors(l.blocks, [rc(1, l.blocks[1].merkleRoot)]);
  assert.match(verifyEntry(p.entry, p.height, p.root, p.proof, ok).message, /^Proven/);
  assert.match(verifyEntry({ ...p.entry, priceMicro: 1 }, p.height, p.root, p.proof, ok).message, /does NOT reach/);
  assert.match(verifyEntry(p.entry, p.height, p.root, p.proof, verifyAnchors(l.blocks, [])).message, /not been written/);
  assert.match(verifyEntry(p.entry, p.height, p.root, p.proof, verifyAnchors(l.blocks, [rc(1, "ab".repeat(32))])).message, /WARNING/);
  assert.equal(verifyEntry(null, null, null, null, ok).found, false);
});

test("decodeReceiptLog ignores other events and garbage", () => {
  assert.equal(decodeReceiptLog({ topics: ["0x" + "11".repeat(32)], data: "0x" }), null);
  assert.equal(decodeReceiptLog({ topics: [RECEIPT_RECORDED_TOPIC, "0x1", "0x2"], data: "0x12" }), null);
});

const F = process.env.PWTEST_FOUNDRY ?? "/tmp/foundry", PROJ = process.env.PWTEST_FPROJ ?? "/tmp/fproj", SOLC = process.env.PWTEST_SOLC ?? "/tmp/solc/solc";
const have = fs.existsSync(`${F}/anvil`) && fs.existsSync(`${PROJ}/src`) && fs.existsSync(SOLC);
test("real chain: the ReceiptLog contract's own events decode, and the verifier finds anchored, missing and mismatched blocks", { skip: !have && "needs Foundry (anvil, forge, cast) and solc" }, async () => {
  const PORT = 48900 + Math.floor(Math.random() * 200), RPC = `http://127.0.0.1:${PORT}`, OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
  const anvil = spawn(`${F}/anvil`, ["--port", String(PORT), "--silent"], { stdio: "ignore" });
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) }); break; } catch { await new Promise((r) => setTimeout(r, 150)); } }
    fs.copyFileSync(new URL("../contracts/ReceiptLog.sol", import.meta.url).pathname, `${PROJ}/src/ReceiptLog.sol`);
    const out = execFileSync(`${F}/forge`, ["create", "src/ReceiptLog.sol:ReceiptLog", "--use", SOLC, "--via-ir", "--evm-version", "cancun", "--rpc-url", RPC, "--unlocked", "--from", OWNER, "--broadcast"], { encoding: "utf8", cwd: PROJ });
    const log = /Deployed to: (0x[0-9a-fA-F]{40})/.exec(out)![1];
    const send = (route: string, root: string) => execFileSync(`${F}/cast`, ["send", log, "recordReceipt(address,string,uint256,bytes32)", "0x0000000000000000000000000000000000000000", route, "0", "0x" + root, "--rpc-url", RPC, "--unlocked", "--from", OWNER], { encoding: "utf8" });
    const l = makeLedger(4);
    send("ledger-block-0", l.blocks[0].merkleRoot);
    send("ledger-block-1", l.blocks[1].merkleRoot);
    send("ledger-block-2", "ab".repeat(32));                  // the chain holds a root that differs from the server's block 2
    send("/v1/data/x", "cd".repeat(32));                      // an ordinary per-call receipt must be ignored
    const receipts = await fetchChainReceipts(RPC, log);
    assert.equal(receipts.length, 4); assert.equal(receipts[0].route, "ledger-block-0"); assert.equal(receipts[0].commitment, "0x" + l.blocks[0].merkleRoot);
    const rep = verifyAnchors(l.blocks, receipts);
    assert.deepEqual(rep.perBlock.map((b) => b.status), ["anchored", "anchored", "mismatch", "not-anchored"]);
    assert.equal(rep.ok, false);
  } finally { anvil.kill(); }
});
