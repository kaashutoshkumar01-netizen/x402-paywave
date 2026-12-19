// Hash-chained audit ledger of paid calls. Each block holds a batch of entries, their Merkle root, the
// previous block's hash and a timestamp. Changing any old entry changes its Merkle root, which changes that
// block's hash, which breaks the link stored in every later block (textbook ch.1 hash pointers + ch.2 ledger).
// The browser page recomputes the same hashes with WebCrypto, so anyone can audit without trusting the server.
import { leafHash, merkleProof, merkleRoot, sha256Hex, verifyProof, type ProofStep } from "./merkle.ts";

export type Entry = { id: number; time: string; route: string; priceMicro: number; buyer: string; commitment: string; tier: string };
export type Block = { height: number; time: string; prevHash: string; merkleRoot: string; count: number; hash: string; entries: Entry[]; anchorTx?: string };

export const GENESIS_PREV = "0".repeat(64);

// Fixed field order: the browser builds exactly the same string.
export function entryData(e: Entry): string {
  return JSON.stringify([e.id, e.time, e.route, e.priceMicro, e.buyer, e.commitment, e.tier]);
}
export function entryLeaf(e: Entry): string { return leafHash(entryData(e)); }

export function blockHash(height: number, prevHash: string, root: string, time: string, count: number): string {
  return sha256Hex(Buffer.from(`${height}|${prevHash}|${root}|${time}|${count}`, "utf8"));
}

export class Ledger {
  blocks: Block[] = [];
  pending: Entry[] = [];
  private nextId = 0;

  static load(raw: string | null): Ledger {
    const l = new Ledger();
    if (!raw) return l;
    const d = JSON.parse(raw) as { blocks: Block[]; pending: Entry[]; nextId: number };
    l.blocks = d.blocks ?? []; l.pending = d.pending ?? []; l.nextId = d.nextId ?? 0;
    return l;
  }
  dump(): string { return JSON.stringify({ blocks: this.blocks, pending: this.pending, nextId: this.nextId }); }
  // Replace this object's contents with a saved copy (used when another server changed the shared ledger). Keeps the same object, so references stay valid.
  adopt(raw: string): void {
    const d = JSON.parse(raw) as { blocks: Block[]; pending: Entry[]; nextId: number };
    this.blocks = d.blocks ?? []; this.pending = d.pending ?? []; this.nextId = d.nextId ?? 0;
  }

  add(e: Omit<Entry, "id">): Entry {
    const entry = { id: this.nextId++, ...e };
    this.pending.push(entry);
    return entry;
  }

  // Close the pending batch into a block. Returns null if nothing is pending.
  seal(nowIso: string): Block | null {
    if (this.pending.length === 0) return null;
    const entries = this.pending; this.pending = [];
    const prev = this.blocks.length ? this.blocks[this.blocks.length - 1].hash : GENESIS_PREV;
    const root = merkleRoot(entries.map(entryLeaf));
    const height = this.blocks.length;
    const b: Block = { height, time: nowIso, prevHash: prev, merkleRoot: root, count: entries.length, hash: blockHash(height, prev, root, nowIso, entries.length), entries };
    this.blocks.push(b);
    return b;
  }

  // Returns the height of the first broken block, or -1 if the whole chain is valid.
  firstBroken(): number { return verifyChain(this.blocks); }

  proofFor(id: number): { entry: Entry; height: number; root: string; proof: ProofStep[] } | null {
    for (const b of this.blocks) {
      const i = b.entries.findIndex((e) => e.id === id);
      if (i >= 0) return { entry: b.entries[i], height: b.height, root: b.merkleRoot, proof: merkleProof(b.entries.map(entryLeaf), i) };
    }
    return null;
  }
}

export function verifyChain(blocks: Block[]): number {
  let prev = GENESIS_PREV;
  for (const b of blocks) {
    const root = merkleRoot(b.entries.map(entryLeaf));
    if (b.prevHash !== prev || b.merkleRoot !== root || b.count !== b.entries.length || b.hash !== blockHash(b.height, b.prevHash, root, b.time, b.count)) return b.height;
    prev = b.hash;
  }
  return -1;
}

export function checkProof(entry: Entry, proof: ProofStep[], root: string): boolean {
  return verifyProof(entryLeaf(entry), proof, root);
}
