// Witness nodes: any number of independent nodes that each keep their OWN verified copy of a Paywave ledger.
// A witness never writes to the ledger. It pulls the chain from a source (a Paywave server, or another witness), checks it, and keeps it append-only:
//   * a chain that fails its own hash/Merkle check is refused;
//   * a chain that differs from what the witness already holds (a rewritten or removed block) is NOT accepted. The witness keeps its old copy and raises a FORK alarm;
//   * witnesses compare their heads with each other, so one operator cannot rewrite history without every other copy contradicting it;
//   * if RPC + the ReceiptLog address are given, block roots are also checked against the blockchain.
// More witnesses = more independent copies = harder to cheat. Pure core (Witness, comparePeer, summarize) plus a small node:http server.
import fs from "node:fs";
import http from "node:http";
import { verifyChain, type Block } from "./ledger.ts";
import { fetchChainReceipts, verifyAnchors, type AnchorReport } from "./anchor-verify.ts";

export type Fork = { height: number; kind: "changed" | "removed"; mine: string; theirs: string; at: string };
export type SyncResult = { state: "synced" | "unchanged" | "fork" | "invalid-source"; added: number; message: string };

export class Witness {
  readonly name: string;
  blocks: Block[] = [];
  fork: Fork | null = null;
  private file: string | null;
  constructor(name: string, file: string | null = null) {
    this.name = name; this.file = file;
    if (file && fs.existsSync(file)) {
      const d = JSON.parse(fs.readFileSync(file, "utf8")) as { blocks: Block[]; fork?: Fork | null };
      if (verifyChain(d.blocks) !== -1) throw new Error(`The saved copy in ${file} fails its own check. Move it away to start a new copy.`);
      this.blocks = d.blocks; this.fork = d.fork ?? null;
    }
  }
  get headHash(): string | null { return this.blocks.length ? this.blocks[this.blocks.length - 1].hash : null; }
  hashAt(i: number): string | null { return this.blocks[i]?.hash ?? null; }

  // Offer a chain (from the source). Never changes what is already held; only appends.
  accept(remote: Block[], nowIso: string): SyncResult {
    const bad = verifyChain(remote);
    if (bad !== -1) return { state: "invalid-source", added: 0, message: `The source chain fails its own check at block ${bad}. Refused.` };
    const common = Math.min(this.blocks.length, remote.length);
    for (let i = 0; i < common; i++) {
      if (this.blocks[i].hash !== remote[i].hash) return this.raise({ height: i, kind: "changed", mine: this.blocks[i].hash, theirs: remote[i].hash, at: nowIso }, `FORK: block ${i} is different from the copy this witness already holds.`);
    }
    if (remote.length < this.blocks.length) return this.raise({ height: remote.length, kind: "removed", mine: this.blocks[remote.length].hash, theirs: "(missing)", at: nowIso }, `FORK: the source no longer has block ${remote.length}, which this witness holds.`);
    const added = remote.length - this.blocks.length;
    if (added === 0) return { state: "unchanged", added: 0, message: "Up to date." };
    this.blocks = this.blocks.concat(remote.slice(this.blocks.length));
    this.save();
    return { state: "synced", added, message: `Added ${added} block(s). Now ${this.blocks.length}.` };
  }
  private raise(f: Fork, message: string): SyncResult {
    if (!this.fork) { this.fork = f; this.save(); } // the first alarm is kept; it is cleared only by an operator (resetFork)
    return { state: "fork", added: 0, message };
  }
  resetFork(): void { this.fork = null; this.save(); }
  private save() {
    if (!this.file) return;
    const tmp = this.file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify({ blocks: this.blocks, fork: this.fork })); fs.renameSync(tmp, this.file);
  }
}

// ---- comparing witnesses ----
export type PeerState = "agree" | "behind" | "ahead" | "forked" | "unreachable";
export type PeerView = { url: string; state: PeerState; blocks: number | null };

// Same hash at the same height means the whole history before it is the same (each block's hash covers the previous one).
export function comparePeer(myBlocks: number, myHashAt: (i: number) => string | null, peerBlocks: number, peerHashAt: string | null): PeerState {
  const common = Math.min(myBlocks, peerBlocks);
  if (common === 0) return myBlocks === peerBlocks ? "agree" : myBlocks > peerBlocks ? "behind" : "ahead";
  if (myHashAt(common - 1) !== peerHashAt) return "forked";
  return myBlocks === peerBlocks ? "agree" : peerBlocks < myBlocks ? "behind" : "ahead";
}

export type Network = { total: number; consistent: number; forked: number; unreachable: number; quorum: boolean };
// "consistent" = this node plus the peers whose history matches ours (behind/ahead is only a delay, not a disagreement). Quorum = more than half of ALL configured nodes.
export function summarize(peers: PeerView[], iHoldFork: boolean): Network {
  const total = peers.length + 1;
  const forked = peers.filter((p) => p.state === "forked").length;
  const unreachable = peers.filter((p) => p.state === "unreachable").length;
  const consistent = (iHoldFork ? 0 : 1) + peers.filter((p) => p.state === "agree" || p.state === "behind" || p.state === "ahead").length;
  return { total, consistent, forked, unreachable, quorum: consistent * 2 > total };
}

// ---- small fetch helpers with a time and size limit ----
async function getJson(url: string, timeoutMs: number, maxBytes = 25_000_000): Promise<any> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = await r.text();
    if (text.length > maxBytes) throw new Error("response too large");
    return JSON.parse(text);
  } finally { clearTimeout(t); }
}

export type WitnessConfig = {
  name: string; port: number; host?: string; file?: string | null;
  source?: string | null;            // a Paywave server (GET /ledger) or another witness (GET /witness/ledger) to copy from
  peers?: string[];                  // other witnesses to compare with
  rpc?: string | null; receiptLog?: string | null; // optional: check block roots on chain
  intervalSeconds?: number; timeoutMs?: number;
};

export type WitnessHandle = { witness: Witness; server: http.Server; tick: () => Promise<void>; status: () => Record<string, unknown>; stop: () => Promise<void>; port: number };

export async function startWitness(cfg: WitnessConfig): Promise<WitnessHandle> {
  const witness = new Witness(cfg.name, cfg.file ?? null);
  const timeout = cfg.timeoutMs ?? 8000;
  const peers = (cfg.peers ?? []).map((p) => p.replace(/\/+$/, ""));
  let lastSync: { at: string; state: string; message: string } | null = null;
  let peerViews: PeerView[] = peers.map((url) => ({ url, state: "unreachable" as PeerState, blocks: null }));
  let anchors: (Pick<AnchorReport, "anchored" | "notAnchored" | "mismatched" | "ok"> & { checkedAt: string }) | null = null;
  let anchorError: string | null = null;

  async function tick() {
    const now = new Date().toISOString();
    if (cfg.source) {
      const src = cfg.source.replace(/\/+$/, "");
      try {
        const j = await getJson(src + "/ledger", timeout);
        const r = witness.accept(Array.isArray(j?.blocks) ? j.blocks : [], now);
        lastSync = { at: now, state: r.state, message: r.message };
      } catch (e) { lastSync = { at: now, state: "unreachable", message: "Could not read the source: " + (e as Error).message }; }
    }
    peerViews = await Promise.all(peers.map(async (url): Promise<PeerView> => {
      try {
        const st = await getJson(url + "/witness/status", timeout, 1_000_000);
        const n = Number(st.blocks);
        if (!Number.isSafeInteger(n) || n < 0) return { url, state: "unreachable", blocks: null };
        const common = Math.min(witness.blocks.length, n);
        let theirs: string | null = null;
        if (common > 0) theirs = String((await getJson(`${url}/witness/hash/${common - 1}`, timeout, 10_000)).hash ?? "");
        return { url, state: comparePeer(witness.blocks.length, (i) => witness.hashAt(i), n, theirs), blocks: n };
      } catch { return { url, state: "unreachable", blocks: null }; }
    }));
    if (cfg.rpc && cfg.receiptLog) {
      try {
        const rep = verifyAnchors(witness.blocks, await fetchChainReceipts(cfg.rpc, cfg.receiptLog, { timeoutMs: timeout }));
        anchors = { anchored: rep.anchored, notAnchored: rep.notAnchored, mismatched: rep.mismatched, ok: rep.ok, checkedAt: now }; anchorError = null;
      } catch (e) { anchorError = (e as Error).message; }
    }
  }

  const status = () => ({
    name: witness.name, blocks: witness.blocks.length, headHash: witness.headHash, fork: witness.fork,
    source: cfg.source ?? null, lastSync, peers: peerViews, network: summarize(peerViews, !!witness.fork),
    anchors, anchorError,
  });

  const server = http.createServer((req, res) => {
    const send = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" }); res.end(JSON.stringify(body)); };
    if (req.method !== "GET") return send(405, { error: "GET only" });
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/health") return send(200, { ok: true });
    if (url.pathname === "/witness/status") return send(200, status());
    if (url.pathname === "/witness/ledger" || url.pathname === "/ledger") return send(200, { blocks: witness.blocks, pending: [], valid: true, witness: witness.name });
    const m = /^\/witness\/hash\/(\d{1,9})$/.exec(url.pathname);
    if (m) { const h = witness.hashAt(Number(m[1])); return h ? send(200, { height: Number(m[1]), hash: h }) : send(404, { error: "no such block" }); }
    send(404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(cfg.port, cfg.host ?? "0.0.0.0", resolve));
  const port = (server.address() as { port: number }).port;

  await tick().catch(() => {});
  const timer = setInterval(() => { tick().catch(() => {}); }, Math.max(1, cfg.intervalSeconds ?? 10) * 1000);
  timer.unref();
  return { witness, server, tick, status, port, stop: () => new Promise<void>((r) => { clearInterval(timer); server.close(() => r()); server.closeAllConnections?.(); }) };
}
