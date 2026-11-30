// `npm run doctor` - checks your setup and tells you what is missing.
import fs from "node:fs";
import "dotenv/config";
import { createPublicClient, formatEther, formatUnits, http, parseAbi } from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";

const ok = (m: string) => console.log("  OK   " + m);
const bad = (m: string) => { console.log("  FIX  " + m); problems++; };
let problems = 0;

console.log("Paywave doctor\n");
Number(process.versions.node.split(".")[0]) >= 22 ? ok("Node " + process.versions.node) : bad("Node 22+ needed");
fs.existsSync(".env") ? ok(".env exists") : bad("Run: npm run setup");
if (fs.existsSync(".gitignore") && /\.env/.test(fs.readFileSync(".gitignore", "utf8"))) ok(".env is git-ignored"); else bad(".gitignore must contain .env");

const pub = createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL || undefined) });
const usdc = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);

async function balances(label: string, address: `0x${string}`, needUsdc: boolean) {
  try {
    const eth = await pub.getBalance({ address });
    const u = await pub.readContract({ address: usdc, abi: erc20, functionName: "balanceOf", args: [address] });
    console.log(`       ${label} ${address}  ETH ${formatEther(eth)}  USDC ${formatUnits(u, 6)}`);
    if (needUsdc && u === 0n) bad(`${label} has 0 USDC: faucet.circle.com (Base Sepolia)`);
    if (!needUsdc && eth === 0n) bad(`${label} has 0 ETH: needed only for on-chain receipts`);
  } catch { bad("Could not reach Base Sepolia RPC. Check internet or set BASE_SEPOLIA_RPC_URL"); }
}

const buyerKey = process.env.BUYER_PRIVATE_KEY;
if (!buyerKey || !/^0x[0-9a-fA-F]{64}$/.test(buyerKey)) bad("BUYER_PRIVATE_KEY missing or not 0x + 64 hex characters");
else await balances("Buyer ", privateKeyToAccount(buyerKey as `0x${string}`).address, true);

const seller = process.env.SELLER_ADDRESS;
if (!seller || !/^0x[0-9a-fA-F]{40}$/.test(seller)) bad("SELLER_ADDRESS missing");
else {
  ok("SELLER_ADDRESS set");
  if (process.env.RECEIPT_LOG_ADDRESS) await balances("Seller", seller as `0x${string}`, false);
  else console.log("       Receipts off (optional): deploy contracts, then set RECEIPT_LOG_ADDRESS");
}

try {
  const r = await fetch(`http://localhost:${process.env.PORT ?? 4021}/health`);
  r.ok ? ok("Seller is running") : bad("Seller answered with an error");
} catch { console.log("       Seller not running yet: npm run seller"); }

console.log(problems ? `\n${problems} thing(s) to fix.` : "\nAll good.");
