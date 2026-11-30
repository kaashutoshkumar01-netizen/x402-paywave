// npm run preflight : check your .env before using real money (also useful on testnet).
import "dotenv/config";
import { runPreflight, preflightOk } from "./src/preflight.ts";
import { resolveNetwork } from "./src/networks.ts";

let rpcUrl = process.env.RPC_URL ?? "";
try { rpcUrl ||= resolveNetwork(process.env).net.rpcDefault; } catch { rpcUrl ||= "https://sepolia.base.org"; }
const rpc = async (method: string, params: unknown[]) => {
  const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8000) });
  const j: any = await r.json(); if (j.error) throw new Error(j.error.message); return j.result as string;
};
const checks = await runPreflight(process.env, rpc);
for (const c of checks) console.log(`${c.level === "pass" ? "PASS" : c.level === "warn" ? "WARN" : "FAIL"}  ${c.name}: ${c.detail}`);
console.log(preflightOk(checks) ? "\nNo blocking problems found." : "\nFix the FAIL lines before going live.");
process.exit(preflightOk(checks) ? 0 : 1);
