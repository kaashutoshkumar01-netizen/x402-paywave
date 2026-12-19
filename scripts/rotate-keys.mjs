// Makes NEW secrets for the keys that can be rotated without touching a blockchain. Prints .env lines; writes nothing unless --out is given.
//   node scripts/rotate-keys.mjs               print new SESSION_SECRET, METRICS_TOKEN and a new ed25519 delivery key
//   node scripts/rotate-keys.mjs --wallet      also print a new throw-away wallet private key + address (for a NEW facilitator/receipt/verifier wallet)
//   node scripts/rotate-keys.mjs --out .env.new   write to a file with mode 600 (never commit it)
// Wallet keys that own a contract (ReceiptLog owner, TaskEscrow verifier) cannot be "rotated": deploy a new contract with the new key. See docs/KEY-ROTATION.md.
import { randomBytes, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";

const b64 = (n) => randomBytes(n).toString("base64url");
const lines = ["# New secrets: put them in .env / Railway Variables, redeploy, then delete this output.",
  `SESSION_SECRET=${b64(48)}   # every server of a cluster must have the SAME value; changing it logs everybody out`,
  `METRICS_TOKEN=${b64(32)}`];
const { privateKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
lines.push(`DELIVERY_SIGNING_KEY=${Buffer.from(pem).toString("base64")}   # dedicated ed25519 key (base64 of the PKCS#8 PEM, the format src/delivery.ts reads)`,
  `# After the restart, /tasks/pubkey shows the NEW public key. Old receipts still verify only with the OLD public key: keep a copy of it.`);
if (process.argv.includes("--wallet")) {
  const k = "0x" + randomBytes(32).toString("hex");
  let addr = "(install viem or run: cast wallet address --private-key <key>)";
  try { const { privateKeyToAccount } = createRequire(import.meta.url)("viem/accounts"); addr = privateKeyToAccount(k).address; } catch { /* viem missing: tell the user how */ }
  lines.push(`NEW_WALLET_PRIVATE_KEY=${k}   # throw-away TEST wallet. Never fund it with real money.`, `NEW_WALLET_ADDRESS=${addr}`);
}
console.log(lines.join("\n"));
const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "";
if (out) { fs.writeFileSync(out, lines.join("\n") + "\n", { mode: 0o600 }); console.error(`\nwritten to ${out} (mode 600). Never commit or zip it.`); }
