import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import dotenv from "dotenv";
import { createPublicClient, formatUnits, http, parseAbi } from "viem";

dotenv.config();

const secret = process.env.PAYWAVE_SYNC_SECRET;
const railway = process.env.RAILWAY_SYNC_URL ||
  "https://x402-paywave-production.up.railway.app/internal/sync/payments";

if (!secret) {
  console.error("ERROR: PAYWAVE_SYNC_SECRET is missing from .env");
  process.exit(1);
}

const file = path.resolve("payments.json");
if (!fs.existsSync(file)) {
  console.error("ERROR: payments.json not found");
  process.exit(1);
}

const records = JSON.parse(fs.readFileSync(file, "utf8"));
if (!Array.isArray(records)) {
  console.error("ERROR: Invalid payment history");
  process.exit(1);
}

const sellerAddress = process.env.SELLER_ADDRESS;
const usdcAddress = process.env.LOCAL_USDC;
const rpcUrl = process.env.LOCAL_RPC || "http://127.0.0.1:8545";
const checkedAt = new Date().toISOString();

if (!/^0x[a-fA-F0-9]{40}$/.test(sellerAddress || "") ||
    !/^0x[a-fA-F0-9]{40}$/.test(usdcAddress || "")) {
  console.error("ERROR: Local seller or USDC address is not configured correctly");
  process.exit(1);
}

let status = {
  chainId: 31338,
  connected: false,
  sellerAddress,
  usdcAddress,
  sellerUsdcBalance: null,
  checkedAt
};

try {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 8000 }) });
  const chainId = await client.getChainId();

  if (chainId !== 31338) {
    throw new Error("RPC returned an unexpected chain ID");
  }

  const abi = parseAbi([
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)"
  ]);

  const [rawBalance, decimals] = await Promise.all([
    client.readContract({
      address: usdcAddress,
      abi,
      functionName: "balanceOf",
      args: [sellerAddress]
    }),
    client.readContract({
      address: usdcAddress,
      abi,
      functionName: "decimals"
    })
  ]);

  status = {
    ...status,
    connected: true,
    sellerUsdcBalance: formatUnits(rawBalance, decimals),
    checkedAt: new Date().toISOString()
  };
} catch {
  console.log("LOCAL HARDHAT STATUS: unavailable; payment history will still sync");
}

const response = await fetch(railway, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Authorization": \`Bearer \${secret}\`
  },
  body: JSON.stringify({ records, status })
});

const result = await response.json().catch(() => ({}));

if (!response.ok) {
  console.error("SYNC FAILED:", response.status, result.error || "Request rejected");
  process.exit(1);
}

console.log("RAILWAY SYNC SUCCESS");
console.log("Records sent:", result.received);
console.log("New records imported:", result.added);
console.log("Records stored:", result.stored);
console.log("Hardhat 31338:", status.connected ? "CONNECTED" : "NOT CONNECTED");
if (status.connected) console.log("Seller USDC:", status.sellerUsdcBalance);
