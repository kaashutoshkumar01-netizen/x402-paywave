// Terminal view of the audit ledger: npm run ledger   (seller must be running)
// Prints every block and re-verifies hashes, Merkle roots and links locally, using the same code as the seller.
import { verifyChain, type Block } from "./src/ledger.ts";

const API = (process.env.PAYWAVE_API ?? "http://localhost:4021").replace(/\/$/, "");
const res = await fetch(`${API}/ledger`).catch(() => null);
if (!res?.ok) { console.error(`Could not reach ${API}/ledger. Is the seller running?`); process.exit(1); }
const d = (await res.json()) as { blocks: Block[]; pending: unknown[] };
const short = (s: string) => `${s.slice(0, 10)}…${s.slice(-6)}`;
for (const b of d.blocks) {
  console.log(`\n┌─ Block ${b.height}  ${b.time}  ${b.count} payment(s)`);
  console.log(`│  prev   ${short(b.prevHash)}\n│  root   ${short(b.merkleRoot)}\n│  hash   ${short(b.hash)}`);
  for (const e of b.entries) console.log(`│  #${e.id}  ${e.route}  $${(e.priceMicro / 1e6).toFixed(4)}  ${short(e.buyer)}`);
}
const bad = verifyChain(d.blocks);
console.log(`\n${d.pending.length} pending. Chain check: ${bad === -1 ? `VALID (${d.blocks.length} blocks)` : `BROKEN at block ${bad}`}`);
process.exit(bad === -1 ? 0 : 2);
