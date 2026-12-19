// Run a witness node: your own verified copy of a Paywave ledger. Start as many as you like, on different machines.
//   WITNESS_NAME=alice WITNESS_PORT=4101 WITNESS_SOURCE=http://paywave-server:4021 WITNESS_PEERS=http://bob:4102,http://carol:4103 npm run witness
// Optional: LOCAL_RPC + RECEIPT_LOG_ADDRESS to also check block roots on the blockchain. WITNESS_FILE (default data/witness-<name>.json) keeps the copy across restarts.
import fs from "node:fs";
import { startWitness } from "./src/witness.ts";

const name = (process.env.WITNESS_NAME || "witness-1").replace(/[^A-Za-z0-9_-]/g, "_");
fs.mkdirSync("data", { recursive: true });
const h = await startWitness({
  name, port: Number(process.env.WITNESS_PORT || 4100),
  file: process.env.WITNESS_FILE || `data/witness-${name}.json`,
  source: process.env.WITNESS_SOURCE || null,
  peers: (process.env.WITNESS_PEERS || "").split(",").map((x) => x.trim()).filter(Boolean),
  rpc: process.env.RECEIPT_LOG_ADDRESS ? (process.env.LOCAL_RPC || "http://127.0.0.1:8545") : null,
  receiptLog: process.env.RECEIPT_LOG_ADDRESS || null,
  intervalSeconds: Number(process.env.WITNESS_INTERVAL_SECONDS || 10),
});
const s = h.status() as any;
console.log(`Witness "${name}" listening on port ${h.port}. Holds ${s.blocks} block(s). Status: http://localhost:${h.port}/witness/status`);
if (s.fork) console.warn(`FORK ALARM saved from an earlier run at block ${s.fork.height} (${s.fork.kind}).`);
setInterval(() => {
  const st = h.status() as any;
  if (st.fork) console.warn(`[${name}] FORK at block ${st.fork.height} (${st.fork.kind}): the source's history differs from my copy.`);
  else console.log(`[${name}] ${st.blocks} block(s), peers consistent ${st.network.consistent}/${st.network.total}${st.anchors ? `, on chain ${st.anchors.anchored} anchored / ${st.anchors.mismatched} mismatch` : ""}`);
}, 60_000).unref();
