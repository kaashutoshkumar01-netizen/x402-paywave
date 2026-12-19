// A small, teachable multi-node blockchain: every node keeps its OWN chain and mempool and checks EVERYTHING itself.
//   mempool -> a block is built from valid transactions -> consensus makes the block's hash "count" (Proof of Work OR Proof of Stake)
//   -> every node re-checks the block on its own -> only if all checks pass does a node accept it.
// Nodes share nothing but messages (JSON copies), so one node cannot make another accept something invalid.
// This is a SIMULATION in one process for learning and for the demo; it is not a replacement for a real network (see docs/DECENTRALIZED-NODES.md: a public EVM testnet).
import { createHash, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import { leafHash, merkleRoot } from "./merkle.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const SPKI = Buffer.from("302a300506032b6570032100", "hex"); // ed25519 public key wrapper

// ---------- accounts and transactions ----------
export type Wallet = { address: string; priv: KeyObject };
export function newWallet(): Wallet {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { address: (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12).toString("hex"), priv: privateKey };
}
const pubOf = (address: string) => createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(address, "hex")]), format: "der", type: "spki" });

// kind "transfer": move balance. kind "anchor": record a hash (for example a Paywave ledger block root) forever; no balance moves.
export type Tx = { id: string; from: string; to: string; amount: number; nonce: number; kind: "transfer" | "anchor"; data: string; sig: string };
const txBody = (t: Omit<Tx, "id" | "sig">) => JSON.stringify([t.from, t.to, t.amount, t.nonce, t.kind, t.data]);
export function signTx(w: Wallet, t: { to: string; amount: number; nonce: number; kind?: "transfer" | "anchor"; data?: string }): Tx {
  const body = { from: w.address, to: t.to, amount: t.amount, nonce: t.nonce, kind: t.kind ?? "transfer", data: t.data ?? "" };
  const id = sha(txBody(body));
  return { ...body, id, sig: edSign(null, Buffer.from(id, "hex"), w.priv).toString("hex") };
}
function txSignatureOk(t: Tx): boolean {
  try { return t.id === sha(txBody(t)) && edVerify(null, Buffer.from(t.id, "hex"), pubOf(t.from), Buffer.from(t.sig, "hex")); } catch { return false; }
}

// ---------- state: what a node computes for itself by replaying the chain ----------
export type State = { balances: Map<string, number>; nonces: Map<string, number>; anchors: { height: number; data: string; by: string }[]; seen: Set<string> };
const cloneState = (s: State): State => ({ balances: new Map(s.balances), nonces: new Map(s.nonces), anchors: [...s.anchors], seen: new Set(s.seen) });

// Returns an error message, or null when the transaction is valid on top of this state. Applies it when `apply` is true.
function checkTx(t: Tx, s: State, apply: boolean, height: number): string | null {
  if (!txSignatureOk(t)) return "bad signature or id";
  if (!Number.isSafeInteger(t.amount) || t.amount < 0) return "bad amount";
  if (t.kind === "transfer" && t.amount === 0) return "zero transfer";
  if (t.kind === "anchor" && (t.data.length < 8 || t.data.length > 200)) return "anchor data must be 8-200 characters";
  if (s.seen.has(t.id)) return "already included (replay)";
  if ((s.nonces.get(t.from) ?? 0) + 1 !== t.nonce) return "wrong nonce (replay or gap)";
  if (t.kind === "transfer" && (s.balances.get(t.from) ?? 0) < t.amount) return "insufficient balance";
  if (apply) {
    s.nonces.set(t.from, t.nonce); s.seen.add(t.id);
    if (t.kind === "transfer") { s.balances.set(t.from, (s.balances.get(t.from) ?? 0) - t.amount); s.balances.set(t.to, (s.balances.get(t.to) ?? 0) + t.amount); }
    else s.anchors.push({ height, data: t.data, by: t.from });
  }
  return null;
}

// ---------- blocks and consensus ----------
export type Vote = { validator: string; sig: string };
export type Block = { height: number; round: number; prevHash: string; time: number; txs: Tx[]; txRoot: string; proposer: string; nonce: number; hash: string; votes: Vote[] };
export type Genesis = {
  mode: "pow" | "pos";
  difficulty: number;                          // PoW: number of leading zero hex digits the hash must have
  balances: Record<string, number>;
  validators: Record<string, number>;          // PoS: validator address -> stake
};
const ZERO = "0".repeat(64);
const txRootOf = (txs: Tx[]) => (txs.length ? merkleRoot(txs.map((t) => leafHash(t.id))) : ZERO);
const headerHash = (b: Pick<Block, "height" | "round" | "prevHash" | "time" | "txRoot" | "proposer" | "nonce">) => sha(`${b.height}|${b.round}|${b.prevHash}|${b.time}|${b.txRoot}|${b.proposer}|${b.nonce}`);
const GENESIS_BLOCK: Block = { height: 0, round: 0, prevHash: ZERO, time: 0, txs: [], txRoot: ZERO, proposer: "genesis", nonce: 0, hash: sha("paywave-minichain-genesis"), votes: [] };
const totalStake = (g: Genesis) => Object.values(g.validators).reduce((a, b) => a + b, 0);

// PoS: the proposer for a height is picked by a hash of the previous block, weighted by stake. Every node computes the same answer on its own.
// `round` is 0 normally; if the chosen proposer is silent, validators move to round 1, 2, ... and a different proposer is chosen.
export function expectedProposer(g: Genesis, prevHash: string, height: number, round = 0): string {
  const names = Object.keys(g.validators).sort();
  let pick = Number(BigInt("0x" + sha(`${prevHash}|${height}|${round}`)) % BigInt(totalStake(g)));
  for (const n of names) { if (pick < g.validators[n]) return n; pick -= g.validators[n]; }
  return names[names.length - 1];
}
// PoS needs attestations from validators holding MORE than 2/3 of the stake.
const voteDigest = (hash: string) => Buffer.from(sha("vote|" + hash), "hex");
const stakeOfVotes = (g: Genesis, b: Block): number => {
  const seen = new Set<string>(); let stake = 0;
  for (const v of b.votes) {
    if (seen.has(v.validator) || !(v.validator in g.validators)) continue;
    try { if (edVerify(null, voteDigest(b.hash), pubOf(v.validator), Buffer.from(v.sig, "hex"))) { seen.add(v.validator); stake += g.validators[v.validator]; } } catch { /* bad vote: ignored */ }
  }
  return stake;
};

// ---------- a node ----------
export class Node {
  readonly id: string;
  readonly genesis: Genesis;
  private wallet: Wallet | null;                 // validator key (PoS), or the miner's reward address
  blocks = new Map<string, Block>([[GENESIS_BLOCK.hash, GENESIS_BLOCK]]);
  private states = new Map<string, State>();
  tip: string = GENESIS_BLOCK.hash;
  mempool = new Map<string, Tx>();
  rejected: string[] = [];                       // why this node refused things (for the demo and the tests)
  private net: Network | null = null;
  private clock: () => number;
  private signedAt = new Map<number, string>();  // a validator signs at most one block per height (signing two would be cheating)

  constructor(id: string, genesis: Genesis, wallet: Wallet | null = null, clock: () => number = () => Date.now()) {
    this.id = id; this.genesis = genesis; this.wallet = wallet; this.clock = clock;
    const s: State = { balances: new Map(Object.entries(genesis.balances)), nonces: new Map(), anchors: [], seen: new Set() };
    this.states.set(GENESIS_BLOCK.hash, s);
  }
  attach(net: Network) { this.net = net; }
  get head(): Block { return this.blocks.get(this.tip)!; }
  get state(): State { return this.states.get(this.tip)!; }
  get address(): string | null { return this.wallet?.address ?? null; }
  private weight(hash: string): number { // PoW: total work along the chain; PoS: number of blocks (one valid block per height)
    let w = 0; for (let b = this.blocks.get(hash); b && b.height > 0; b = this.blocks.get(b.prevHash)) w += this.genesis.mode === "pow" ? 16 ** this.genesis.difficulty : 1;
    return w;
  }

  // ---- step 1: a transaction arrives. Every node checks it on its own before it enters the mempool.
  receiveTx(t: Tx): boolean {
    if (this.mempool.has(t.id) || this.state.seen.has(t.id)) return false;
    const err = checkTx(t, this.pendingState(), false, this.head.height + 1);
    if (err) { this.rejected.push(`tx ${t.id.slice(0, 8)}: ${err}`); return false; }
    this.mempool.set(t.id, t);
    this.net?.gossipTx(this.id, t);
    return true;
  }
  // The state as it would be after the transactions already waiting in the mempool (so two spends of the same coins cannot both wait).
  private pendingState(): State {
    const s = cloneState(this.state);
    for (const t of this.mempool.values()) checkTx(t, s, true, this.head.height + 1);
    return s;
  }

  // ---- step 2: build a block from the mempool
  private pick(max: number): Tx[] {
    const s = cloneState(this.state), out: Tx[] = [];
    const list = [...this.mempool.values()].sort((a, b) => a.nonce - b.nonce);
    for (let progressed = true; progressed && out.length < max;) {
      progressed = false;
      for (const t of list) { if (out.length >= max || out.includes(t)) continue; if (checkTx(t, s, true, this.head.height + 1) === null) { out.push(t); progressed = true; } }
    }
    return out;
  }
  // Proof of Work: try nonces until the hash starts with `difficulty` zeros. The work is the proof.
  mine(maxTxs = 50): Block | null {
    if (this.genesis.mode !== "pow") throw new Error("this chain uses Proof of Stake");
    const txs = this.pick(maxTxs); const parent = this.head;
    const base = { height: parent.height + 1, round: 0, prevHash: parent.hash, time: Math.max(this.clock(), parent.time), txRoot: txRootOf(txs), proposer: this.wallet?.address ?? this.id };
    const prefix = "0".repeat(this.genesis.difficulty);
    for (let nonce = 0; ; nonce++) {
      const hash = headerHash({ ...base, nonce });
      if (hash.startsWith(prefix)) { const b: Block = { ...base, nonce, txs, hash, votes: [] }; this.acceptBlock(b); return b; }
    }
  }
  // Proof of Stake: only the validator chosen for this height may propose; the other validators check the block and sign it only if it is valid.
  propose(maxTxs = 50, round = 0): Block | null {
    if (this.genesis.mode !== "pos" || !this.wallet) throw new Error("not a Proof of Stake validator");
    const parent = this.head, height = parent.height + 1;
    if (expectedProposer(this.genesis, parent.hash, height, round) !== this.wallet.address) return null; // not my turn
    const txs = this.pick(maxTxs);
    const base = { height, round, prevHash: parent.hash, time: Math.max(this.clock(), parent.time), txRoot: txRootOf(txs), proposer: this.wallet.address, nonce: 0 };
    const b: Block = { ...base, txs, hash: headerHash(base), votes: [] };
    b.votes = this.net ? this.net.collectVotes(this.id, b) : [];
    if (this.attestation(b)) b.votes.push(this.attestation(b)!);
    return this.acceptBlock(b) ? b : null;
  }
  // A validator's own, independent check before it signs: the full block validation.
  attestation(b: Block): Vote | null {
    if (!this.wallet || !(this.wallet.address in this.genesis.validators)) return null;
    const parentState = this.states.get(b.prevHash);
    if (!parentState || this.blockError(b, true) !== null) return null;
    const already = this.signedAt.get(b.height);
    if (already && already !== b.hash) return null;
    this.signedAt.set(b.height, b.hash);
    return { validator: this.wallet.address, sig: edSign(null, voteDigest(b.hash), this.wallet.priv).toString("hex") };
  }

  // ---- step 3: EVERY node validates a block by itself. Returns the reason, or null if the block is valid.
  blockError(b: Block, forVoting = false): string | null {
    const parent = this.blocks.get(b.prevHash);
    if (!parent) return "unknown parent";
    if (b.height !== parent.height + 1) return "wrong height";
    if (b.time < parent.time) return "time goes backwards";
    if (b.txRoot !== txRootOf(b.txs)) return "transaction list does not match txRoot";
    if (b.hash !== headerHash(b)) return "hash does not match the header";
    if (this.genesis.mode === "pow") {
      if (!b.hash.startsWith("0".repeat(this.genesis.difficulty))) return "proof of work is not enough";
    } else {
      if (b.proposer !== expectedProposer(this.genesis, b.prevHash, b.height, b.round)) return "wrong proposer for this height";
      if (!forVoting && stakeOfVotes(this.genesis, b) * 3 <= totalStake(this.genesis) * 2) return "less than 2/3 of the stake attested";
    }
    const s = cloneState(this.states.get(b.prevHash)!);
    for (const t of b.txs) { const e = checkTx(t, s, true, b.height); if (e) return `invalid transaction ${t.id.slice(0, 8)}: ${e}`; }
    return null;
  }

  // ---- step 4: accept the block, follow the heaviest valid chain, tidy the mempool
  acceptBlock(b: Block): boolean {
    if (this.blocks.has(b.hash)) return false;
    const err = this.blockError(b);
    if (err) { this.rejected.push(`block ${b.hash.slice(0, 8)}: ${err}`); return false; }
    const s = cloneState(this.states.get(b.prevHash)!);
    for (const t of b.txs) checkTx(t, s, true, b.height);
    this.blocks.set(b.hash, b); this.states.set(b.hash, s);
    const old = this.tip, oldWeight = this.weight(old), w = this.weight(b.hash);
    if (w > oldWeight || (w === oldWeight && b.hash < old)) { this.tip = b.hash; this.afterTipChange(old); }
    this.net?.gossipBlock(this.id, b);
    return true;
  }
  private afterTipChange(oldTip: string) {
    // transactions that were only on the abandoned branch go back to the mempool; transactions now on chain leave it
    const onNew = new Set<string>(), onOld: Tx[] = [];
    for (let b = this.blocks.get(this.tip); b && b.height > 0; b = this.blocks.get(b.prevHash)) b.txs.forEach((t) => onNew.add(t.id));
    for (let b = this.blocks.get(oldTip); b && b.height > 0; b = this.blocks.get(b.prevHash)) b.txs.forEach((t) => { if (!onNew.has(t.id)) onOld.push(t); });
    for (const id of onNew) this.mempool.delete(id);
    for (const t of onOld) { if (checkTx(t, this.pendingState(), false, 0) === null) { this.mempool.set(t.id, t); this.net?.gossipTx(this.id, t); } }
    for (const [id, t] of [...this.mempool]) if (checkTx(t, this.state, false, 0) !== null) this.mempool.delete(id);
  }
  // after a network split: learn the blocks (oldest first) that this node does not have
  syncFrom(other: Node) {
    const list = [...other.blocks.values()].filter((b) => b.height > 0).sort((a, c) => a.height - c.height);
    for (const b of list) this.acceptBlock(JSON.parse(JSON.stringify(b)));
  }
}

// ---------- the network: nothing but messages ----------
export class Network {
  nodes: Node[] = [];
  private groups: Set<string>[] | null = null;   // a partition: nodes can only talk inside their group
  private seenMsg = new Set<string>();
  add(n: Node) { n.attach(this); this.nodes.push(n); return n; }
  partition(...groups: string[][]) { this.groups = groups.map((g) => new Set(g)); }
  heal() { this.groups = null; for (const a of this.nodes) for (const b of this.nodes) if (a !== b) a.syncFrom(b); }
  private reach(from: string): Node[] { const g = this.groups?.find((x) => x.has(from)); return this.nodes.filter((n) => n.id !== from && (!g || g.has(n.id))); }
  gossipTx(from: string, t: Tx) { for (const n of this.reach(from)) n.receiveTx(JSON.parse(JSON.stringify(t))); }
  gossipBlock(from: string, b: Block) { for (const n of this.reach(from)) n.acceptBlock(JSON.parse(JSON.stringify(b))); }
  collectVotes(from: string, b: Block): Vote[] { return this.reach(from).map((n) => n.attestation(JSON.parse(JSON.stringify(b)))).filter((v): v is Vote => v !== null); }
  // Do all nodes hold the same chain head and the same balances?
  agree(): boolean { const h = this.nodes[0].tip; return this.nodes.every((n) => n.tip === h); }
}

// A starting network: `nodes` nodes sharing one genesis, plus `users` funded wallets (people who send transactions).
// PoS: every node is a validator with the given stakes (default 10 each).
export function makeNetwork(opts: { mode: "pow" | "pos"; nodes: number; difficulty?: number; users?: number; userFund?: number; stakes?: number[]; clock?: () => number }): { net: Network; wallets: Wallet[]; users: Wallet[]; genesis: Genesis } {
  const wallets = Array.from({ length: opts.nodes }, () => newWallet());
  const users = Array.from({ length: opts.users ?? 0 }, () => newWallet());
  const validators: Record<string, number> = {}, balances: Record<string, number> = {};
  if (opts.mode === "pos") wallets.forEach((w, i) => { validators[w.address] = opts.stakes?.[i] ?? 10; });
  users.forEach((u) => { balances[u.address] = opts.userFund ?? 1000; });
  const genesis: Genesis = { mode: opts.mode, difficulty: opts.difficulty ?? 3, balances, validators };
  const net = new Network(); let tick = 1;
  const clock = opts.clock ?? (() => tick++);
  wallets.forEach((w, i) => net.add(new Node(`node${i}`, genesis, w, clock)));
  return { net, wallets, users, genesis };
}
