// Pick A Side style: generate a brand-new TESTNET deployer wallet into contracts/.env (git-ignored).
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http, formatEther } from "viem";
import { baseSepolia } from "viem/chains";

const envPath = new URL("../.env", import.meta.url);
let key = existsSync(envPath) ? /DEPLOYER_PRIVATE_KEY=(0x[0-9a-fA-F]{64})/.exec(readFileSync(envPath, "utf8"))?.[1] : undefined;
if (!key) {
  key = generatePrivateKey();
  appendFileSync(envPath, `DEPLOYER_PRIVATE_KEY=${key}\n`);
  console.log("Created a new deployer wallet and saved its key to contracts/.env (git-ignored).");
}
const account = privateKeyToAccount(key);
const client = createPublicClient({ chain: baseSepolia, transport: http() });
const bal = await client.getBalance({ address: account.address });
console.log("Deployer address:", account.address);
console.log("Base Sepolia balance:", formatEther(bal), "ETH");
console.log("Testnet only. Never send real funds here and never share contracts/.env.");
