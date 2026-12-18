import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const rpc = process.env.LOCAL_RPC || "http://127.0.0.1:8548";
const chain = defineChain({
  id: 31338,
  name: "Paywave Local",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } }
});

if (Number(process.env.LOCAL_CHAIN_ID || 31338) !== 31338) throw Error("Wrong configured chain");
if (!process.env.SELLER_PRIVATE_KEY || !process.env.BUYER_PRIVATE_KEY) throw Error("Wallet configuration missing");

const deployer = privateKeyToAccount(process.env.SELLER_PRIVATE_KEY);
const buyer = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY);
const publicClient = createPublicClient({ chain, transport: http(rpc) });
const walletClient = createWalletClient({ account: deployer, chain, transport: http(rpc) });

if (await publicClient.getChainId() !== 31338) throw Error("RPC is not Paywave chain 31338");

const artifactPath = path.resolve("contracts/out/MockUSDC.sol/MockUSDC.json");
const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

const hash = await walletClient.deployContract({
  abi: artifact.abi,
  bytecode: artifact.bytecode.object,
  args: ["USD Coin", "USDC", buyer.address, 100_000_000n]
});
console.log("Deployment submitted:", hash);

const receipt = await publicClient.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) throw Error("Contract deployment failed");

const address = receipt.contractAddress;
const [name, symbol, version, balance, domain] = await Promise.all([
  publicClient.readContract({ address, abi: artifact.abi, functionName: "name" }),
  publicClient.readContract({ address, abi: artifact.abi, functionName: "symbol" }),
  publicClient.readContract({ address, abi: artifact.abi, functionName: "version" }),
  publicClient.readContract({ address, abi: artifact.abi, functionName: "balanceOf", args: [buyer.address] }),
  publicClient.readContract({ address, abi: artifact.abi, functionName: "DOMAIN_SEPARATOR" })
]);

if (name !== "USD Coin" || symbol !== "USDC" || version !== "2" || balance !== 100_000_000n || !domain) {
  throw Error("Deployed token verification failed");
}

const envPath = path.resolve(".env");
let env = fs.readFileSync(envPath, "utf8");
if (/^LOCAL_USDC=/m.test(env)) env = env.replace(/^LOCAL_USDC=.*$/m, `LOCAL_USDC=${address}`);
else env += `\nLOCAL_USDC=${address}\n`;
fs.writeFileSync(envPath, env, { mode: 0o600 });
fs.chmodSync(envPath, 0o600);

console.log("DEPLOYMENT: SUCCESS");
console.log("CHAIN: 31338");
console.log("TOKEN ADDRESS:", address);
console.log("TOKEN:", name, symbol, "version", version);
console.log("BUYER TEST BALANCE:", (Number(balance) / 1e6).toFixed(2), "USDC");
console.log("EIP-712 DOMAIN: VERIFIED");
console.log("ENV LOCAL_USDC: UPDATED (secret values not displayed)");
