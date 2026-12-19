// Starts a Foundry anvil chain, deploys the Paywave contracts with `forge script`, and prints the .env lines.
//   node scripts/foundry-up.mjs                      private chain 31338 on port 8548 (MockUSDC)
//   node scripts/foundry-up.mjs --sepolia-rehearsal  anvil with chain id 11155111; MockUSDC code is placed AT the Circle test-USDC address,
//                                                    so NETWORK=eip155:11155111 can be tried completely offline. It is NOT the real Sepolia.
// Options: --port N  --env-file <path> (write the lines to a git-ignored file)  --no-keep (exit after deploy)
// Only throw-away wallets are made here (random keys, printed once, never stored unless you ask for --env-file). Test money only.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const rehearsal = flag("--sepolia-rehearsal");
const chainId = rehearsal ? 11155111 : 31338;
const port = Number(opt("--port", rehearsal ? 8545 : 8548));
const rpc = `http://127.0.0.1:${port}`;
const CIRCLE_SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const bin = (n) => (process.env.FOUNDRY_BIN ? path.join(process.env.FOUNDRY_BIN, n) : n);
const extra = (process.env.FORGE_EXTRA || "").split(/\s+/).filter(Boolean); // e.g. "--use /path/solc --offline" on a machine without internet
const die = (m) => { console.error("foundry-up:", m); process.exit(1); };

for (const t of ["anvil", "forge", "cast"]) {
  const r = spawnSync(bin(t), ["--version"], { encoding: "utf8" });
  if (r.error || r.status !== 0) die(`${t} not found. Install Foundry: curl -L https://foundry.paradigm.xyz | bash && foundryup (or set FOUNDRY_BIN=<dir>).`);
}
const newKey = () => "0x" + randomBytes(32).toString("hex");
const addrOf = (k) => { const r = spawnSync(bin("cast"), ["wallet", "address", "--private-key", k], { encoding: "utf8" }); if (r.status !== 0) die("cast could not derive an address"); return r.stdout.trim(); };
const keys = { deployer: newKey(), seller: newKey(), buyer: newKey(), facilitator: newKey(), verifier: newKey() };
const addr = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, addrOf(v)]));

const call = async (method, params = []) => {
  const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(method + ": " + j.error.message); return j.result;
};
const anvil = spawn(bin("anvil"), ["--chain-id", String(chainId), "--port", String(port), "--silent"], { stdio: ["ignore", "inherit", "inherit"] });
const stop = () => { try { anvil.kill(); } catch { /* already gone */ } };
process.on("SIGINT", () => { stop(); process.exit(0); });
process.on("SIGTERM", () => { stop(); process.exit(0); });
for (let i = 0; ; i++) { try { await call("eth_chainId"); break; } catch { if (i > 50) { stop(); die(`anvil did not start on port ${port} (is it already running?)`); } await new Promise((r) => setTimeout(r, 200)); } }
if (Number(await call("eth_chainId")) !== chainId) { stop(); die("wrong chain id"); }

const ten = "0x" + (10n * 10n ** 18n).toString(16);
for (const k of ["deployer", "seller", "buyer", "facilitator", "verifier"]) await call("anvil_setBalance", [addr[k], ten]);

const supply = 1_000_000n * 10n ** 6n;
const env = { ...process.env, DEPLOY_MOCK_USDC: "true", MOCK_HOLDER: addr.buyer, MOCK_SUPPLY: String(supply), MOCK_NAME: rehearsal ? "USDC" : "USD Coin", MOCK_SYMBOL: "USDC", ESCROW_VERIFIER: addr.verifier, ESCROW_WINDOW: "3600" };
const f = spawnSync(bin("forge"), ["script", "script/Deploy.s.sol", "--rpc-url", rpc, "--private-key", keys.deployer, "--broadcast", ...extra], { cwd: path.join(root, "contracts"), env, encoding: "utf8" });
if (f.status !== 0) { stop(); console.error(f.stdout, f.stderr); die("forge script failed"); }
const run = JSON.parse(fs.readFileSync(path.join(root, "contracts/broadcast/Deploy.s.sol", String(chainId), "run-latest.json"), "utf8"));
const at = {}; for (const t of run.transactions) if (t.contractAddress) at[t.contractName] = t.contractAddress;
for (const n of ["MockUSDC", "ReceiptLog", "TaskEscrow"]) if (!at[n]) { stop(); die(`${n} was not deployed`); }
fs.rmSync(path.join(root, "contracts/broadcast"), { recursive: true, force: true });
fs.rmSync(path.join(root, "contracts/cache/Deploy.s.sol"), { recursive: true, force: true });

let token = at.MockUSDC;
if (rehearsal) {
  // Same token logic at the address the real Circle USDC has on Ethereum Sepolia (anvil only). Storage is empty there, so mint again.
  await call("anvil_setCode", [CIRCLE_SEPOLIA_USDC, await call("eth_getCode", [at.MockUSDC, "latest"])]);
  // name and symbol live in storage slots 0 and 1 (short strings): copy them, or the EIP-712 domain name would be empty.
  for (const slot of ["0x0", "0x1"]) await call("anvil_setStorageAt", [CIRCLE_SEPOLIA_USDC, slot, await call("eth_getStorageAt", [at.MockUSDC, slot, "latest"])]);
  const m = spawnSync(bin("cast"), ["send", CIRCLE_SEPOLIA_USDC, "mint(address,uint256)", addr.buyer, String(supply), "--private-key", keys.deployer, "--rpc-url", rpc], { encoding: "utf8" });
  if (m.status !== 0) { stop(); console.error(m.stderr); die("mint at the Circle address failed"); }
  token = CIRCLE_SEPOLIA_USDC;
}

const lines = [
  `# --- Foundry ${rehearsal ? "Ethereum-Sepolia REHEARSAL (local anvil, chain id 11155111)" : "private chain 31338"}: throw-away test wallets, local use only ---`,
  `NETWORK=eip155:${chainId}`,
  ...(rehearsal ? [`RPC_URL=${rpc}`, `FACILITATOR_URL=http://127.0.0.1:4022`, `FACILITATOR_CHAIN_ID=11155111`, `FACILITATOR_RPC=${rpc}`, `FACILITATOR_TOKEN=${token}`]
                : [`LOCAL_CHAIN_ID=31338`, `LOCAL_RPC=${rpc}`, `LOCAL_USDC=${token}`, `FACILITATOR_URL=http://127.0.0.1:4022`]),
  `SELLER_ADDRESS=${addr.seller}`,
  `FACILITATOR_PRIVATE_KEY=${keys.facilitator}`,
  `BUYER_PRIVATE_KEY=${keys.buyer}`,
  `RECEIPT_LOG_ADDRESS=${at.ReceiptLog}`,
  `ESCROW_ADDRESS=${at.TaskEscrow}`,
  `ESCROW_VERIFIER_PRIVATE_KEY=${keys.verifier}`,
  `# seller key (needed by the receipt log): ${keys.deployer}   <- the deployer; the ReceiptLog owner`,
];
console.log(lines.join("\n"));
const envFile = opt("--env-file", "");
if (envFile) { fs.writeFileSync(envFile, lines.join("\n") + "\n", { mode: 0o600 }); console.error(`\nwritten to ${envFile} (never commit or zip it)`); }
console.error(`\nREADY: anvil chain ${chainId} on ${rpc}${rehearsal ? `; MockUSDC code at the Circle address ${CIRCLE_SEPOLIA_USDC}` : ""}. Ctrl-C stops it.`);
if (flag("--no-keep")) { stop(); process.exit(0); }
await new Promise(() => {});
