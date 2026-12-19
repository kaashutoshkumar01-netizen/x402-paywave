// Running several Paywave servers against one PostgreSQL database.
// Three small tools, all built on plain SQL (no extra packages, no Postgres session tricks, so they work through any pool):
//   1. withLock(name, fn)   - a lock shared by every server. Only one server at a time runs the read-modify-write on a shared document.
//   2. leader election      - one server (the leader) runs background jobs (sealing blocks, reconcile loops); the others stay quiet.
//   3. SyncedDoc            - an in-memory document (ledger, registry) that is re-read before every change and saved under the lock,
//                             so two servers can never overwrite each other's entries.
// Time always comes from the database clock (now()), so servers with different clocks cannot break a lock.
import { randomBytes } from "node:crypto";
import os from "node:os";
import type { Db } from "./store.ts";

export const CLUSTER_SCHEMA = "CREATE TABLE IF NOT EXISTS cluster_locks (name text PRIMARY KEY, holder text NOT NULL, expires_at timestamptz NOT NULL)";

export class LockTimeout extends Error {
  constructor(name: string) { super(`Could not get the cluster lock "${name}" in time`); this.name = "LockTimeout"; }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type ClusterOptions = { nodeId?: string; lockTtlMs?: number; lockWaitMs?: number; leaseMs?: number };

export class Cluster {
  readonly nodeId: string;
  private db: Db;
  private lockTtlMs: number;
  private lockWaitMs: number;
  private leaseMs: number;
  private local = new Map<string, Promise<unknown>>(); // one local queue per lock name: requests on this server do not spin on the database
  private leading = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(db: Db, opts: ClusterOptions = {}) {
    this.db = db;
    this.nodeId = opts.nodeId ?? `${os.hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;
    this.lockTtlMs = opts.lockTtlMs ?? 15_000;
    this.lockWaitMs = opts.lockWaitMs ?? 10_000;
    this.leaseMs = opts.leaseMs ?? 15_000;
  }

  async init(): Promise<void> { await this.db.query(CLUSTER_SCHEMA); }

  // Run fn while holding the lock `name` on every server. If fn takes longer than the lock TTL another server may take over, so keep fn short.
  // opts: ttlMs = how long the lock stays valid if this server dies (default 15 s); waitMs = how long to wait for it (default 10 s).
  async withLock<T>(name: string, fn: () => Promise<T> | T, opts: { ttlMs?: number; waitMs?: number } = {}): Promise<T> {
    const prev = this.local.get(name) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(() => this.lockedRun(name, fn, opts.ttlMs ?? this.lockTtlMs, opts.waitMs ?? this.lockWaitMs));
    this.local.set(name, run.catch(() => {}));
    return run;
  }

  private async lockedRun<T>(name: string, fn: () => Promise<T> | T, ttlMs: number, waitMs: number): Promise<T> {
    const token = `${this.nodeId}:${randomBytes(6).toString("hex")}`; // unique per acquisition, so two requests on one server never share a hold
    const deadline = Date.now() + waitMs;
    for (let wait = 15; ; wait = Math.min(wait * 1.5, 120)) {
      if (await this.acquire(name, token, ttlMs)) break;
      if (Date.now() > deadline) throw new LockTimeout(name);
      await sleep(wait + Math.random() * 20);
    }
    try { return await fn(); }
    finally { await this.db.query("DELETE FROM cluster_locks WHERE name = $1 AND holder = $2", [name, token]).catch(() => {}); }
  }

  // Atomic: the row is taken only if it is free, expired, or already ours. One statement, so two servers cannot both win.
  private async acquire(name: string, holder: string, ttlMs: number): Promise<boolean> {
    const r = await this.db.query(
      `INSERT INTO cluster_locks(name, holder, expires_at) VALUES ($1, $2, now() + ($3::int * interval '1 millisecond'))
       ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
       WHERE cluster_locks.expires_at < now() OR cluster_locks.holder = EXCLUDED.holder
       RETURNING holder`, [name, holder, Math.round(ttlMs)]);
    return r.rows.length > 0;
  }

  // ---- leader election: the same lease row, renewed every few seconds by the leader ----
  async heartbeat(name = "leader"): Promise<boolean> {
    try { this.leading = await this.acquire(`lease:${name}`, this.nodeId, this.leaseMs); } catch { this.leading = false; } // database down -> nobody leads
    return this.leading;
  }
  get isLeader(): boolean { return this.leading; }
  startLeaderLoop(everyMs = Math.max(1000, Math.round(this.leaseMs / 3)), name = "leader"): void {
    if (this.timer) return;
    void this.heartbeat(name);
    this.timer = setInterval(() => { void this.heartbeat(name); }, everyMs);
    this.timer.unref?.();
  }
  async stop(name = "leader"): Promise<void> {
    if (this.timer) clearInterval(this.timer); this.timer = null;
    if (this.leading) await this.db.query("DELETE FROM cluster_locks WHERE name = $1 AND holder = $2", [`lease:${name}`, this.nodeId]).catch(() => {});
    this.leading = false;
  }
}

// A document kept in memory and in the database. Reads may be a little stale; changes are always made on the newest version.
export type DocStore = { getDoc(key: string): Promise<string | null>; putDoc(key: string, json: string): Promise<void> };

export class SyncedDoc<T> {
  private lastRaw: string | null = null;
  private busy: Promise<unknown> = Promise.resolve();
  private cluster: Cluster; private store: DocStore; private key: string; private live: T;
  private adopt: (live: T, raw: string) => void; private dump: (live: T) => string; private afterSave?: (raw: string) => void;
  constructor(cluster: Cluster, store: DocStore, key: string, live: T, adopt: (live: T, raw: string) => void, dump: (live: T) => string, afterSave?: (raw: string) => void) {
    this.cluster = cluster; this.store = store; this.key = key; this.live = live; this.adopt = adopt; this.dump = dump; this.afterSave = afterSave;
  }

  // Bring the in-memory copy up to date with the database (a no-op when nothing changed).
  refresh(): Promise<void> {
    const p = this.busy.catch(() => {}).then(async () => {
      const raw = await this.store.getDoc(this.key);
      if (raw !== null && raw !== this.lastRaw) { this.adopt(this.live, raw); this.lastRaw = raw; }
    });
    this.busy = p;
    return p;
  }

  // lock -> read newest -> change -> save -> unlock. If fn throws, nothing is saved and the memory copy is restored.
  mutate<R>(fn: (live: T) => R | Promise<R>): Promise<R> {
    const p = this.busy.catch(() => {}).then(() => this.cluster.withLock(`doc:${this.key}`, async () => {
      const before = await this.store.getDoc(this.key);
      if (before !== null) { this.adopt(this.live, before); this.lastRaw = before; }
      try {
        const result = await fn(this.live);
        const raw = this.dump(this.live);
        await this.store.putDoc(this.key, raw);
        this.lastRaw = raw;
        try { this.afterSave?.(raw); } catch { /* a local backup file failing must not undo a saved change */ }
        return result;
      } catch (e) {
        if (before !== null) { this.adopt(this.live, before); this.lastRaw = before; }
        throw e;
      }
    }));
    this.busy = p;
    return p;
  }

  // For code that changes the document in several places (e.g. a whole request handler that calls save() itself):
  // lock -> bring memory up to date -> run fn -> wait for every save() to reach the database -> unlock.
  hold(fn: (save: () => void) => Promise<void> | void): Promise<void> {
    const p = this.busy.catch(() => {}).then(() => this.cluster.withLock(`doc:${this.key}`, async () => {
      const before = await this.store.getDoc(this.key);
      if (before !== null) { this.adopt(this.live, before); this.lastRaw = before; }
      const saves: Promise<void>[] = [];
      const save = () => {
        const raw = this.dump(this.live); this.lastRaw = raw;
        saves.push(this.store.putDoc(this.key, raw));
        try { this.afterSave?.(raw); } catch { /* local backup file only */ }
      };
      try { await fn(save); }
      finally { const r = await Promise.allSettled(saves); const bad = r.find((x) => x.status === "rejected") as PromiseRejectedResult | undefined; if (bad) throw bad.reason; }
    }));
    this.busy = p;
    return p;
  }
}
