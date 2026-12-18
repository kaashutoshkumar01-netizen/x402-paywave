import "dotenv/config";
import { readFileSync } from "node:fs";
import {
  createPublicClient, http, defineChain, parseAbi
} from "viem";

const secret = process.env.PAYWAVE_SYNC_SECRET;
const endpoint = (process.env.RAILWAY_SYNC_URL ||
  "https://x402-paywave-production.up.railway.app/internal/sync/payments");
const rpc = process.env.LOCAL_RPC || "http://127.0.0.1:8545";
const seller = process.env.SELLER_ADDRESS;
const usdc = process.env.LOCAL_USDC ||
  "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const contract = process.env.RECEIPT_LOG_ADDRESS;

if (!secret || !seller || !contract)
  throw new Error("Required sync configuration is missing. No data sent.");

const chain = defineChain({
  id: 31338,
  name: "Private Hardhat",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } }
});

const client = createPublicClient({ chain, transport: http(rpc) });
const chainId = await client.getChainId();
if (chainId !== 31338) throw new Error("Wrong blockchain network.");

const receiptSnapshot = await fetch(
  "http://127.0.0.1:4021/receipts?offset=0&limit=100"
).then(r => {
  if (!r.ok) throw new Error("Local receipt endpoint failed.");
  return r.json();
});

if (!receiptSnapshot.enabled || receiptSnapshot.total < 1)
  throw new Error("No genuine on-chain receipts available.");

const balance = await client.readContract({
  address: usdc,
  abi: parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"]),
  functionName: "balanceOf",
  args: [seller]
});
const decimals = await client.readContract({
  address: usdc,
  abi: parseAbi(["function decimals() view returns (uint8)"]),
  functionName: "decimals"
});

const records = JSON.parse(readFileSync("payments.json", "utf8"));
const status = {
  chainId: 31338,
  connected: true,
  sellerAddress: seller,
  usdcAddress: usdc,
  sellerUsdcBalance: (Number(balance) / (10 ** Number(decimals))).toFixed(6),
  checkedAt: new Date().toISOString(),
  receiptsEnabled: true,
  onChainReceipts: receiptSnapshot.total,
  receiptLogAddress: contract,
  latestOnChainReceipt: receiptSnapshot.receipts.at(-1),
  receiptSource: "Ubuntu private Hardhat 31338"
};

const response = await fetch(endpoint, {
  method: "POST",
  headers: {
    "Authorization": `Bearer ${secret}`,
    "Content-Type": "application/json"
  },
  body: JSON.stringify({ records, status })
});

const result = await response.json();
if (!response.ok || result.ok === false)
  throw new Error(`Railway sync failed: ${JSON.stringify(result)}`);

console.log("RAILWAY RECEIPT SYNC SUCCESS");
console.log("Hardhat chain:", chainId);
console.log("On-chain receipts:", receiptSnapshot.total);
console.log("ReceiptLog:", contract);
console.log("Railway records stored:", result.stored);
console.log("Railway accepted status:", result.ok);
