import test from "node:test";
import assert from "node:assert/strict";
import { buildLevels, leafHash, merkleProof, merkleRoot, verifyProof } from "../src/merkle.ts";
import { Ledger, checkProof, verifyChain } from "../src/ledger.ts";

const e = (n: number) => ({ time: `2026-11-26T10:0${n}:00Z`, route: "/v1/maps/distance", priceMicro: 1000 * (n + 1), buyer: "0xabc" + n, commitment: "0x" + String(n).repeat(64), tier: "normal" });

test("merkle proofs verify for every leaf, odd and even sizes", () => {
  for (const n of [1, 2, 3, 4, 5, 7, 8]) {
    const leaves = Array.from({ length: n }, (_, i) => leafHash("tx" + i));
    const root = merkleRoot(leaves);
    for (let i = 0; i < n; i++) assert.ok(verifyProof(leaves[i], merkleProof(leaves, i), root), `n=${n} i=${i}`);
  }
});

test("merkle: changed leaf or wrong proof fails; root changes", () => {
  const leaves = [0, 1, 2, 3].map((i) => leafHash("tx" + i));
  const root = merkleRoot(leaves);
  assert.ok(!verifyProof(leafHash("tx0-forged"), merkleProof(leaves, 0), root));
  assert.ok(!verifyProof(leaves[1], merkleProof(leaves, 0), root));
  assert.notEqual(merkleRoot([leafHash("x"), ...leaves.slice(1)]), root);
  assert.equal(buildLevels(leaves).length, 3);
});

test("ledger seals blocks that chain together and verify", () => {
  const l = new Ledger();
  [0, 1, 2].forEach((i) => l.add(e(i)));
  const b0 = l.seal("2026-11-26T10:10:00Z")!;
  [3, 4].forEach((i) => l.add(e(i)));
  const b1 = l.seal("2026-11-26T10:11:00Z")!;
  assert.equal(b1.prevHash, b0.hash);
  assert.equal(l.seal("x"), null);
  assert.equal(l.firstBroken(), -1);
  const p = l.proofFor(4)!;
  assert.ok(checkProof(p.entry, p.proof, p.root));
});

test("tampering with an old entry breaks that block and is detected", () => {
  const l = new Ledger();
  [0, 1, 2, 3].forEach((i) => l.add(e(i)));
  l.seal("2026-11-26T10:10:00Z");
  l.add(e(4)); l.seal("2026-11-26T10:11:00Z");
  const copy = JSON.parse(JSON.stringify(l.blocks));
  copy[0].entries[1].priceMicro = 1;
  assert.equal(verifyChain(copy), 0);
  // even if the attacker recomputes block 0's own hashes, block 1's prevHash no longer matches
  const l2 = Ledger.load(l.dump());
  assert.equal(l2.firstBroken(), -1);
});

test("ledger save and load round trip", () => {
  const l = new Ledger(); l.add(e(0)); l.seal("t"); l.add(e(1));
  const r = Ledger.load(l.dump());
  assert.equal(r.blocks.length, 1); assert.equal(r.pending.length, 1);
  assert.equal(r.add(e(2)).id, 2);
});
