// Several servers, one PostgreSQL. Runs the REAL SQL on a real PostgreSQL 16 (see test/psql-db.ts); skipped without PWTEST_PG.
import test from "node:test";
import assert from "node:assert/strict";
import { Cluster, SyncedDoc, LockTimeout } from "../src/cluster.ts";
import { Ledger, verifyChain } from "../src/ledger.ts";
import { PgStore } from "../src/store.ts";
import { PG, psqlDb } from "./psql-db.ts";

const skip = PG ? false : "set PWTEST_PG to run the cluster tests on a real PostgreSQL";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nodes = async (n: number, opts = {}) => { const out: Cluster[] = []; for (let i = 0; i < n; i++) { const c = new Cluster(psqlDb, { nodeId: `node-${i}`, ...opts }); await c.init(); out.push(c); } return out; };

test("lock: two servers never run the critical section at the same time", { skip }, async () => {
  const [a, b] = await nodes(2);
  let inside = 0, overlap = 0, done = 0;
  const job = (c: Cluster) => c.withLock("t-mutex", async () => { inside++; if (inside > 1) overlap++; await sleep(5); inside--; done++; });
  await Promise.all([...Array(6).keys()].flatMap(() => [job(a), job(b)]));
  assert.equal(overlap, 0); assert.equal(done, 12);
});

test("lock: a server that crashed while holding a lock does not block the others forever", { skip }, async () => {
  const [a, b] = await nodes(2, { lockWaitMs: 3000 });
  assert.equal(await (a as any).acquire("t-crash", "dead-holder", 200), true); // taken and never released
  assert.equal(await (b as any).acquire("t-crash", "someone-else", 200), false); // still held
  await b.withLock("t-crash", () => "ok"); // waits for the 200 ms expiry, then runs
});

test("lock: waiting too long gives a clear LockTimeout, not a hang", { skip }, async () => {
  const [a] = await nodes(1, { lockWaitMs: 150 });
  assert.equal(await (a as any).acquire("t-held", "other", 5000), true);
  await assert.rejects(() => a.withLock("t-held", () => 1), LockTimeout);
  await psqlDb.query("DELETE FROM cluster_locks WHERE name = $1", ["t-held"]);
});

test("leader: exactly one server leads, and another takes over after it stops", { skip }, async () => {
  await psqlDb.query("DELETE FROM cluster_locks WHERE name = $1", ["lease:t-lead"]);
  const [a, b, c] = await nodes(3, { leaseMs: 400 });
  const got = await Promise.all([a, b, c].map((n) => n.heartbeat("t-lead")));
  assert.equal(got.filter(Boolean).length, 1);
  const leader = [a, b, c].find((n) => n.isLeader)!;
  assert.equal(await leader.heartbeat("t-lead"), true); // the leader keeps the lease by renewing
  await leader.stop("t-lead");
  const rest = [a, b, c].filter((n) => n !== leader);
  const next = await Promise.all(rest.map((n) => n.heartbeat("t-lead")));
  assert.equal(next.filter(Boolean).length, 1); // released lease: one of the others wins at once
  // a leader that just disappears (crash) loses the lease when it expires
  const winner = rest.find((n) => n.isLeader)!, other = rest.find((n) => n !== winner)!;
  assert.equal(await other.heartbeat("t-lead"), false);
  await sleep(500);
  assert.equal(await other.heartbeat("t-lead"), true);
  await psqlDb.query("DELETE FROM cluster_locks WHERE name = $1", ["lease:t-lead"]);
});

const ledgerDoc = (c: Cluster, key: string) => {
  const live = new Ledger();
  return { live, doc: new SyncedDoc(c, new PgStore(psqlDb), key, live, (l, raw) => l.adopt(raw), (l) => l.dump()) };
};
const entry = (i: number) => ({ time: new Date().toISOString(), route: "/v1/x", priceMicro: 1000, buyer: "0x" + String(i).padStart(40, "0"), commitment: "c".repeat(64), tier: "normal" });

test("shared ledger: two servers add entries at the same time, ids stay unique and the hash chain stays valid", { skip }, async () => {
  const KEY = "t-ledger"; await psqlDb.query("DELETE FROM documents WHERE key = $1", [KEY]);
  const [a, b] = await nodes(2);
  const A = ledgerDoc(a, KEY), B = ledgerDoc(b, KEY);
  const add = (d: ReturnType<typeof ledgerDoc>, i: number) => d.doc.mutate((l) => { const e = l.add(entry(i)); if (l.pending.length >= 5) l.seal(new Date().toISOString()); return e.id; });
  const ids = await Promise.all([...Array(10).keys()].flatMap((i) => [add(A, i), add(B, 100 + i)]));
  assert.equal(new Set(ids).size, 20, "every entry got its own id");
  await A.doc.refresh(); await B.doc.refresh();
  for (const l of [A.live, B.live]) {
    assert.equal(l.firstBroken(), -1);
    assert.equal(l.blocks.reduce((n, x) => n + x.count, 0) + l.pending.length, 20);
    assert.equal(l.blocks.length, 4);
  }
  assert.equal(A.live.dump(), B.live.dump(), "both servers see the same ledger");
  assert.equal(verifyChain(A.live.blocks), -1);
});

test("shared ledger: a server that was behind sees the other server's entries before it adds its own", { skip }, async () => {
  const KEY = "t-ledger2"; await psqlDb.query("DELETE FROM documents WHERE key = $1", [KEY]);
  const [a, b] = await nodes(2);
  const A = ledgerDoc(a, KEY), B = ledgerDoc(b, KEY);
  await A.doc.mutate((l) => { l.add(entry(1)); l.add(entry(2)); });
  const id = await B.doc.mutate((l) => l.add(entry(3)).id); // B has never refreshed, but must continue after A's entries
  assert.equal(id, 2);
  assert.equal(B.live.pending.length, 3);
});

test("shared ledger: if the change fails nothing is saved and memory goes back to the saved copy", { skip }, async () => {
  const KEY = "t-ledger3"; await psqlDb.query("DELETE FROM documents WHERE key = $1", [KEY]);
  const [a] = await nodes(1);
  const A = ledgerDoc(a, KEY);
  await A.doc.mutate((l) => { l.add(entry(1)); });
  await assert.rejects(() => A.doc.mutate((l) => { l.add(entry(2)); throw new Error("boom"); }), /boom/);
  assert.equal(A.live.pending.length, 1);
  assert.equal(JSON.parse((await new PgStore(psqlDb).getDoc(KEY))!).pending.length, 1);
});

test("two separate server PROCESSES add to the same ledger at once: no lost or duplicate entries, chain valid", { skip }, async () => {
  const { spawn } = await import("node:child_process");
  const KEY = "t-ledger-procs"; await psqlDb.query("DELETE FROM documents WHERE key = $1", [KEY]);
  const run = (name: string) => new Promise<number[]>((resolve, reject) => {
    const p = spawn(process.execPath, [new URL("./fixtures/cluster-worker.ts", import.meta.url).pathname, KEY, name, "12"], { env: process.env });
    let out = "", err = ""; p.stdout.on("data", (d) => out += d); p.stderr.on("data", (d) => err += d);
    p.on("close", (code) => code === 0 ? resolve(JSON.parse(out.trim().split("\n").pop()!)) : reject(new Error(err)));
  });
  const [x, y] = await Promise.all([run("server-A"), run("server-B")]);
  assert.equal(new Set([...x, ...y]).size, 24, "24 different entry ids from 2 processes");
  const l = Ledger.load((await new PgStore(psqlDb).getDoc(KEY))!);
  assert.equal(l.firstBroken(), -1);
  assert.equal(l.blocks.reduce((n, b) => n + b.count, 0) + l.pending.length, 24);
  assert.deepEqual([...new Set([...l.blocks.flatMap((b) => b.entries), ...l.pending].map((e) => e.tier))].sort(), ["server-A", "server-B"]);
});

test("SIX server processes (no limit of two): 6 x 10 entries added at once, all unique, chain valid, every server takes part", { skip }, async () => {
  const { spawn } = await import("node:child_process");
  const KEY = "t-ledger-six"; await psqlDb.query("DELETE FROM documents WHERE key = $1", [KEY]);
  const run = (name: string) => new Promise<number[]>((resolve, reject) => {
    const p = spawn(process.execPath, [new URL("./fixtures/cluster-worker.ts", import.meta.url).pathname, KEY, name, "10"], { env: process.env });
    let out = "", err = ""; p.stdout.on("data", (d) => out += d); p.stderr.on("data", (d) => err += d);
    p.on("close", (code) => code === 0 ? resolve(JSON.parse(out.trim().split("\n").pop()!)) : reject(new Error(err)));
  });
  const all = (await Promise.all(["s1", "s2", "s3", "s4", "s5", "s6"].map(run))).flat();
  assert.equal(new Set(all).size, 60);
  const l = Ledger.load((await new PgStore(psqlDb).getDoc(KEY))!);
  assert.equal(l.firstBroken(), -1);
  assert.equal(l.blocks.reduce((n, b) => n + b.count, 0) + l.pending.length, 60);
  assert.equal([...new Set([...l.blocks.flatMap((b) => b.entries), ...l.pending].map((e) => e.tier))].length, 6);
});

test("leader election with 8 servers: exactly one leads at any time", { skip }, async () => {
  await psqlDb.query("DELETE FROM cluster_locks WHERE name = $1", ["lease:t-lead8"]);
  const ns = await nodes(8, { leaseMs: 5000 });
  const got = await Promise.all(ns.map((n) => n.heartbeat("t-lead8")));
  assert.equal(got.filter(Boolean).length, 1);
  await psqlDb.query("DELETE FROM cluster_locks WHERE name = $1", ["lease:t-lead8"]);
});
