// Check a Paywave ledger against the blockchain WITHOUT trusting the server (or any witness).
//   npm run verify:anchors -- --server http://localhost:4021 --rpc http://127.0.0.1:8548 --contract 0xReceiptLog [--entry 12]
// Defaults come from the environment: PAYWAVE_URL, LOCAL_RPC, RECEIPT_LOG_ADDRESS. Exit code 1 if anything does not match.
import { fetchChainReceipts, verifyAnchors, verifyEntry } from "./src/anchor-verify.ts";

const arg = (name: string, env?: string, def?: string) => { const i = process.argv.indexOf("--" + name); return i >= 0 ? process.argv[i + 1] : (env ? process.env[env] : undefined) ?? def; };
const server = (arg("server", "PAYWAVE_URL", "http://localhost:4021") as string).replace(/\/+$/, "");
const rpc = arg("rpc", "LOCAL_RPC", "http://127.0.0.1:8545") as string;
const contract = arg("contract", "RECEIPT_LOG_ADDRESS");
const entryId = arg("entry");
if (!contract) { console.error("Missing the ReceiptLog address: pass --contract 0x... or set RECEIPT_LOG_ADDRESS."); process.exit(2); }

const get = async (path: string) => { const r = await fetch(server + path); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return r.json() as Promise<any>; };
const led = await get("/ledger");
const receipts = await fetchChainReceipts(rpc, contract);
const rep = verifyAnchors(led.blocks, receipts);

console.log(`Server ${server}: ${rep.blocks} sealed block(s). Blockchain ${rpc}: ${receipts.length} receipt(s) in ${contract}.`);
console.log(rep.chainValid ? "Hash chain: valid (every hash and Merkle root recomputed here)." : `Hash chain: BROKEN at block ${rep.firstBroken}.`);
for (const b of rep.perBlock) console.log(`  block ${String(b.height).padStart(4)}  ${b.status.toUpperCase().padEnd(12)} root ${b.merkleRoot.slice(0, 16)}...`);
console.log(`Anchored ${rep.anchored}, not anchored ${rep.notAnchored}, MISMATCH ${rep.mismatched}.`);
if (rep.notAnchored) console.log("Not anchored = the owner has not written that block's root to the chain (ANCHOR_BLOCKS=on and a receipt contract are needed). It proves nothing either way.");
if (entryId !== undefined) {
  const p = await get(`/ledger/proof/${Number(entryId)}`).catch(() => null);
  const e = verifyEntry(p?.entry ?? null, p?.height ?? null, p?.root ?? null, p?.proof ?? null, rep);
  console.log(`Entry ${entryId}: ${e.message}`);
  if (!e.found || !e.proofOk || e.anchor === "mismatch") process.exitCode = 1;
}
if (!rep.ok) process.exitCode = 1;
