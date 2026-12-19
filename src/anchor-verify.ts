// Standalone check of the audit ledger against the blockchain, WITHOUT trusting the Paywave server.
// The server publishes its ledger (GET /ledger). Each sealed block's Merkle root is written to the ReceiptLog contract
// as a receipt whose route is "ledger-block-<height>" and whose commitment is the root. Anyone can read that contract
// and compare. If the server (or its database) rewrote an old block, the chain still holds the original root, so it shows up here.
// Pure functions: the caller supplies the ledger JSON and the raw eth_getLogs result, so this works with any RPC and is easy to test.
import { verifyChain, checkProof, type Block, type Entry } from "./ledger.ts";
import type { ProofStep } from "./merkle.ts";

// keccak256("ReceiptRecorded(uint256,address,string,uint256,bytes32,uint256)"), the event ReceiptLog emits for every receipt.
export const RECEIPT_RECORDED_TOPIC = "0x749c49bff5303160492957edc562fa795e6843893f3b98749856021ebd144bfa";

export type ChainReceipt = { index: number; buyer: string; route: string; amountMicro: number; commitment: string; time: string };
export type RawLog = { topics: string[]; data: string };

const word = (hex: string, i: number) => hex.slice(i * 64, i * 64 + 64);

// event ReceiptRecorded(uint256 indexed index, address indexed buyer, string route, uint256 amountMicroUsdc, bytes32 commitment, uint256 timestamp)
// data = [offset of route][amount][commitment][timestamp] then the string (length + bytes).
export function decodeReceiptLog(log: RawLog): ChainReceipt | null {
  try {
    if (log.topics[0]?.toLowerCase() !== RECEIPT_RECORDED_TOPIC) return null;
    const d = log.data.replace(/^0x/, "");
    const off = Number(BigInt("0x" + word(d, 0))) * 2;
    const len = Number(BigInt("0x" + d.slice(off, off + 64)));
    const route = Buffer.from(d.slice(off + 64, off + 64 + len * 2), "hex").toString("utf8");
    return {
      index: Number(BigInt(log.topics[1])),
      buyer: "0x" + log.topics[2].slice(-40),
      route,
      amountMicro: Number(BigInt("0x" + word(d, 1))),
      commitment: "0x" + word(d, 2),
      time: new Date(Number(BigInt("0x" + word(d, 3))) * 1000).toISOString(),
    };
  } catch { return null; }
}

export type BlockStatus = "anchored" | "not-anchored" | "mismatch";
export type AnchorReport = {
  chainValid: boolean; firstBroken: number; blocks: number;
  perBlock: { height: number; status: BlockStatus; merkleRoot: string; onChainRoots: string[] }[];
  anchored: number; notAnchored: number; mismatched: number; ok: boolean;
};

// Compare the server's blocks with the anchors found on chain.
export function verifyAnchors(blocks: Block[], receipts: ChainReceipt[]): AnchorReport {
  const roots = new Map<number, string[]>();
  for (const r of receipts) {
    const m = /^ledger-block-(\d+)$/.exec(r.route);
    if (!m) continue;
    const h = Number(m[1]); roots.set(h, [...(roots.get(h) ?? []), r.commitment.toLowerCase()]);
  }
  const firstBroken = verifyChain(blocks);
  const perBlock = blocks.map((b) => {
    const onChain = roots.get(b.height) ?? [];
    const mine = "0x" + b.merkleRoot.toLowerCase();
    const status: BlockStatus = onChain.length === 0 ? "not-anchored" : onChain.includes(mine) && onChain.every((x) => x === mine) ? "anchored" : "mismatch";
    return { height: b.height, status, merkleRoot: b.merkleRoot, onChainRoots: onChain };
  });
  const count = (s: BlockStatus) => perBlock.filter((x) => x.status === s).length;
  const anchored = count("anchored"), notAnchored = count("not-anchored"), mismatched = count("mismatch");
  return { chainValid: firstBroken === -1, firstBroken, blocks: blocks.length, perBlock, anchored, notAnchored, mismatched, ok: firstBroken === -1 && mismatched === 0 };
}

export type EntryReport = { found: boolean; inBlock: number | null; proofOk: boolean; anchor: BlockStatus | null; message: string };

// One payment: its Merkle proof must reach the block root, and that root must be the one on chain.
export function verifyEntry(entry: Entry | null, height: number | null, root: string | null, proof: ProofStep[] | null, report: AnchorReport): EntryReport {
  if (!entry || height === null || !root || !proof) return { found: false, inBlock: null, proofOk: false, anchor: null, message: "This entry is not in a sealed block yet (or does not exist)." };
  const proofOk = checkProof(entry, proof, root);
  const anchor = report.perBlock.find((b) => b.height === height)?.status ?? null;
  const message = !proofOk ? "The Merkle proof does NOT reach the block root: the entry was changed."
    : anchor === "anchored" ? "Proven: the entry is in the block, and the block's root is on the blockchain."
    : anchor === "mismatch" ? "WARNING: the block's root differs from the one on the blockchain."
    : "The entry is in the block, but the block's root has not been written to the blockchain (anchoring is off or not yet done).";
  return { found: true, inBlock: height, proofOk, anchor, message };
}

// Read every receipt the ReceiptLog contract has emitted, using only a plain JSON-RPC endpoint (no libraries, so anyone can run this).
export async function fetchChainReceipts(rpcUrl: string, contract: string, opts: { fromBlock?: string; timeoutMs?: number } = {}): Promise<ChainReceipt[]> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 20_000);
  try {
    const res = await fetch(rpcUrl, {
      method: "POST", headers: { "content-type": "application/json" }, signal: ctl.signal,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ fromBlock: opts.fromBlock ?? "0x0", toBlock: "latest", address: contract, topics: [RECEIPT_RECORDED_TOPIC] }] }),
    });
    const j = await res.json() as { result?: RawLog[]; error?: { message: string } };
    if (j.error) throw new Error("RPC error: " + j.error.message);
    return (j.result ?? []).map(decodeReceiptLog).filter((x): x is ChainReceipt => x !== null);
  } finally { clearTimeout(t); }
}
