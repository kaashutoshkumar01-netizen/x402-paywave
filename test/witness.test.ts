// Many independent witness nodes keep their own verified copy of a ledger. Real HTTP between the nodes, a real hash-chained ledger.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Ledger, entryLeaf, blockHash, GENESIS_PREV, type Block } from "../src/ledger.ts";
import { merkleRoot } from "../src/merkle.ts";
import { Witness, comparePeer, summarize, startWitness, type WitnessHandle } from "../src/witness.ts";

const entry = (i: number) => ({ time: "2026-12-12T00:00:00.000Z", route: "/v1/x", priceMicro: 1000, buyer: "0x" + String(i).padStart(40, "0"), commitment: "c".repeat(64), tier: "normal" });
function makeLedger(blocks: number): Ledger {
  const l = new Ledger();
  for (let b = 0; b < blocks; b++) { for (let k = 0; k < 3; k++) l.add(entry(b * 3 + k)); l.seal(`2026-12-12T00:00:${String(b).padStart(2, "0")}.000Z`); }
  return l;
}
// A "primary" server we can change on purpose.
async function primaryServer(initial: Ledger) {
  let current = initial;
  const server = http.createServer((req, res) => { if (req.url === "/ledger") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ blocks: current.blocks, pending: [], valid: true })); } else { res.writeHead(404); res.end(); } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, set: (l: Ledger) => { current = l; }, close: () => { server.close(); server.closeAllConnections?.(); } };
}
// Rewrite history the clever way: change an old entry AND recompute every hash, so the result is a perfectly valid chain (a self-check alone cannot catch this).
function rewrite(l: Ledger, atBlock: number): Ledger {
  const out = new Ledger(); const blocks: Block[] = [];
  let prev = GENESIS_PREV;
  l.blocks.forEach((b, h) => {
    const entries = b.entries.map((e) => (h === atBlock && e === b.entries[0] ? { ...e, priceMicro: 999999 } : e));
    const root = merkleRoot(entries.map(entryLeaf));
    const nb: Block = { ...b, entries, merkleRoot: root, prevHash: prev, hash: blockHash(h, prev, root, b.time, entries.length) };
    blocks.push(nb); prev = nb.hash;
  });
  out.blocks = blocks; return out;
}

test("Witness core: appends, refuses a broken chain, raises a fork alarm for rewritten or removed history", () => {
  const l = makeLedger(4), w = new Witness("w1");
  assert.equal(w.accept(l.blocks.slice(0, 2), "t").state, "synced");
  assert.equal(w.accept(l.blocks, "t").added, 2);
  assert.equal(w.accept(l.blocks, "t").state, "unchanged");
  const naive = JSON.parse(JSON.stringify(l.blocks)) as Block[]; naive[1].entries[0].priceMicro = 1; // edited without recomputing hashes
  assert.equal(w.accept(naive, "t").state, "invalid-source");
  assert.equal(w.fork, null, "a broken chain is refused, it is not a fork");
  const forged = rewrite(l, 1);
  assert.equal(forged.firstBroken(), -1, "the forged chain is perfectly valid on its own");
  const r = w.accept(forged.blocks, "t");
  assert.equal(r.state, "fork"); assert.equal(w.fork!.height, 1); assert.equal(w.fork!.kind, "changed");
  assert.equal(w.blocks.length, 4); assert.equal(w.blocks[1].hash, l.blocks[1].hash, "the witness keeps its old, honest copy");
  const w2 = new Witness("w2"); w2.accept(l.blocks, "t");
  assert.equal(w2.accept(l.blocks.slice(0, 2), "t").state, "fork"); assert.equal(w2.fork!.kind, "removed");
});

test("comparePeer and summarize: delay is not disagreement; quorum needs more than half of all nodes", () => {
  const h = (i: number) => "h" + i;
  assert.equal(comparePeer(3, h, 3, "h2"), "agree");
  assert.equal(comparePeer(3, h, 5, "h2"), "ahead");
  assert.equal(comparePeer(3, h, 1, "h0"), "behind");
  assert.equal(comparePeer(3, h, 3, "zz"), "forked");
  const v = (s: any) => ({ url: "u", state: s, blocks: 1 });
  assert.deepEqual(summarize([v("agree"), v("agree"), v("forked"), v("unreachable")], false), { total: 5, consistent: 3, forked: 1, unreachable: 1, quorum: true });
  assert.equal(summarize([v("forked"), v("forked"), v("agree")], false).quorum, false);
  assert.equal(summarize([v("agree"), v("agree")], true).consistent, 2); // a node that holds a fork alarm does not count itself
});

test("10 witness nodes over HTTP: all copy the ledger, all agree; then the operator rewrites history and EVERY witness catches it", async () => {
  const N = 10;
  const honest = makeLedger(6), prim = await primaryServer(honest);
  const ws: WitnessHandle[] = [];
  try {
    for (let i = 0; i < N; i++) ws.push(await startWitness({ name: `w${i}`, port: 0, host: "127.0.0.1", source: prim.url, intervalSeconds: 3600 }));
    const urls = ws.map((w) => `http://127.0.0.1:${w.port}`);
    // give every witness every other witness as a peer, by starting a second round of checks
    const withPeers: WitnessHandle[] = [];
    for (let i = 0; i < N; i++) withPeers.push(await startWitness({ name: `p${i}`, port: 0, host: "127.0.0.1", source: prim.url, peers: urls.filter((_, k) => k !== i), intervalSeconds: 3600 }));
    ws.push(...withPeers);
    await Promise.all(withPeers.map((w) => w.tick()));
    for (const w of withPeers) {
      const s = w.status() as any;
      assert.equal(s.blocks, 6); assert.equal(s.fork, null);
      assert.equal(s.network.total, N); assert.equal(s.network.consistent, N); assert.equal(s.network.quorum, true);
    }
    // the primary grows: witnesses that sync are "ahead" of those that have not yet, which is a delay, not a fight
    const grown = makeLedger(7); prim.set(grown);
    await withPeers[0].tick();
    const s0 = withPeers[0].status() as any;
    assert.equal(s0.blocks, 7); assert.equal(s0.network.forked, 0); assert.equal(s0.network.quorum, true);
    await Promise.all(withPeers.map((w) => w.tick())); await Promise.all(withPeers.map((w) => w.tick()));
    for (const w of withPeers) assert.equal((w.status() as any).blocks, 7);

    // the operator rewrites block 2 with a perfectly valid forged chain
    prim.set(rewrite(grown, 2));
    await Promise.all(withPeers.map((w) => w.tick()));
    for (const w of withPeers) {
      const s = w.status() as any;
      assert.equal(s.fork.height, 2, "every witness raised the alarm at block 2");
      assert.equal(s.blocks, 7); assert.equal(w.witness.blocks[2].hash, grown.blocks[2].hash, "and kept the honest copy");
      assert.equal(s.lastSync.state, "fork");
    }
    // a brand-new witness that only ever sees the forged chain trusts it, but the 10 old witnesses contradict it
    const fresh = await startWitness({ name: "fresh", port: 0, host: "127.0.0.1", source: prim.url, peers: urls.slice(0, N), intervalSeconds: 3600 }); ws.push(fresh);
    const fs_ = fresh.status() as any;
    assert.equal(fs_.network.forked, N, "all existing witnesses disagree with the forged chain");
    assert.equal(fs_.network.quorum, false, "the forged chain has no quorum");
  } finally { await Promise.all(ws.map((w) => w.stop())); prim.close(); }
});

test("a witness copies from another witness (no need to trust the original server) and survives a restart", async () => {
  const fsx = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const dir = fsx.mkdtempSync(path.join(os.tmpdir(), "wit-")), file = path.join(dir, "w.json");
  const prim = await primaryServer(makeLedger(3));
  const a = await startWitness({ name: "a", port: 0, host: "127.0.0.1", source: prim.url, file, intervalSeconds: 3600 });
  const b = await startWitness({ name: "b", port: 0, host: "127.0.0.1", source: `http://127.0.0.1:${a.port}`, intervalSeconds: 3600 });
  assert.equal((b.status() as any).blocks, 3);
  await a.stop(); await b.stop(); prim.close();
  const again = new Witness("a", file); assert.equal(again.blocks.length, 3); // loaded from disk, and re-checked
  fsx.writeFileSync(file, JSON.stringify({ blocks: [{ ...again.blocks[0], count: 99 }] }));
  assert.throws(() => new Witness("a", file), /fails its own check/);
});
