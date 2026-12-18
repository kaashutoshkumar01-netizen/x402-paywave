// Merkle tree (textbook ch.1: hash pointers and Merkle trees). Pure, only node:crypto.
// Leaf  = SHA-256(0x00 || data)      Node = SHA-256(0x01 || left || right)
// The 0x00 / 0x01 prefixes (as in RFC 6962 / Certificate Transparency) stop a leaf being passed off as an inner node.
// An odd node at the end of a level is promoted unchanged (no duplication, so no duplicate-leaf ambiguity).
import { createHash } from "node:crypto";

export type ProofStep = { hash: string; side: "left" | "right" }; // side = where the SIBLING sits

export function sha256Hex(...parts: Buffer[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest("hex");
}

export function leafHash(data: string): string {
  return sha256Hex(Buffer.from([0]), Buffer.from(data, "utf8"));
}

export function nodeHash(left: string, right: string): string {
  return sha256Hex(Buffer.from([1]), Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

// All levels, bottom (leaves) to top (root).
export function buildLevels(leaves: string[]): string[][] {
  if (leaves.length === 0) return [[sha256Hex(Buffer.alloc(0))]]; // root of an empty tree = hash of nothing
  const levels = [leaves.slice()];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next: string[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  return levels;
}

export function merkleRoot(leaves: string[]): string {
  const l = buildLevels(leaves);
  return l[l.length - 1][0];
}

export function merkleProof(leaves: string[], index: number): ProofStep[] {
  if (index < 0 || index >= leaves.length) throw new Error("index out of range");
  const levels = buildLevels(leaves);
  const proof: ProofStep[] = [];
  let i = index;
  for (let lv = 0; lv < levels.length - 1; lv++) {
    const level = levels[lv];
    const sib = i % 2 === 0 ? i + 1 : i - 1;
    if (sib < level.length) proof.push({ hash: level[sib], side: i % 2 === 0 ? "right" : "left" });
    i = Math.floor(i / 2);
  }
  return proof;
}

export function verifyProof(leaf: string, proof: ProofStep[], root: string): boolean {
  let h = leaf;
  for (const s of proof) h = s.side === "left" ? nodeHash(s.hash, h) : nodeHash(h, s.hash);
  return h === root;
}
