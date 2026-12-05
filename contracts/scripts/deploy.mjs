import { readFileSync, writeFileSync } from "node:fs";
import "dotenv/config";
import {
  createWalletClient, createPublicClient, http, defineChain, formatEther
} from "viem";
import solc from "solc";

const rpc = process.env.LOCAL_RPC || "http://127.0.0.1:8545";
const chainId = Number(process.env.LOCAL_CHAIN_ID || 31338);

if (chainId !== 31338) throw new Error("Safety stop: expected private Hardhat chain 31338.");

const chain = defineChain({
  id: chainId,
  name: "Private Hardhat",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } }
});

const seller = process.env.SELLER_ADDRESS;
if (!seller) throw new Error("SELLER_ADDRESS is missing from .env.");
const account = seller;

const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });

const actualChain = await pub.getChainId();
if (actualChain !== 31338) throw new Error(`Wrong RPC chain: ${actualChain}`);

const source = readFileSync(new URL("../ReceiptLog.sol", import.meta.url), "utf8");
const input = {
  language: "Solidity",
  sources: { "ReceiptLog.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 500 },
    viaIR: true,
    evmVersion: "cancun",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } }
  }
};
const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors || []).filter(e => e.severity === "error");
if (errors.length) throw new Error(errors.map(e => e.formattedMessage).join("\n"));

const contract = output.contracts["ReceiptLog.sol"].ReceiptLog;
const balance = await pub.getBalance({ address: account });
if (balance === 0n) throw new Error("Seller wallet has no Hardhat ETH for deployment gas.");

console.log("Network: Private Hardhat", actualChain);
console.log("Seller wallet:", account);
console.log("Hardhat ETH balance:", formatEther(balance));

const hash = await wallet.deployContract({
  abi: contract.abi,
  bytecode: `0x${contract.evm.bytecode.object}`
});
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) {
  throw new Error("ReceiptLog deployment failed.");
}

const address = receipt.contractAddress;
const owner = await pub.readContract({
  address, abi: contract.abi, functionName: "owner"
});
if (owner.toLowerCase() !== account.toLowerCase()) {
  throw new Error("Deployed contract owner does not match seller wallet.");
}

const envPath = ".env";
let env = readFileSync(envPath, "utf8");
const setting = `RECEIPT_LOG_ADDRESS=${address}`;
if (/^RECEIPT_LOG_ADDRESS=.*$/m.test(env)) {
  env = env.replace(/^RECEIPT_LOG_ADDRESS=.*$/m, setting);
} else {
  env += `\n${setting}\n`;
}
writeFileSync(envPath, env);

console.log("ReceiptLog deployed:", address);
console.log("Deployment block:", receipt.blockNumber.toString());
console.log("Contract owner verified:", owner);
console.log("RECEIPT_LOG_ADDRESS saved in .env");
