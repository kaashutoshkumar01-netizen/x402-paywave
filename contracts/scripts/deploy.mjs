// Compile ReceiptLog.sol with solc-js and deploy with viem. Prints the address to put in ../.env as RECEIPT_LOG_ADDRESS.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import "dotenv/config";
import { createWalletClient, createPublicClient, http, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const require = createRequire(import.meta.url);
const solc = require("solc");
const source = readFileSync(new URL("../ReceiptLog.sol", import.meta.url), "utf8");
const input = {
  language: "Solidity",
  sources: { "ReceiptLog.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 500 },
    viaIR: true,
    evmVersion: "cancun",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors ?? []).filter((e) => e.severity === "error");
if (errors.length) { console.error(errors.map((e) => e.formattedMessage).join("\n")); process.exit(1); }
const c = out.contracts["ReceiptLog.sol"].ReceiptLog;

const key = process.env.DEPLOYER_PRIVATE_KEY;
if (!key) { console.error("Run `npm run wallet` first, then fund the address from a Base Sepolia faucet."); process.exit(1); }
const account = privateKeyToAccount(key);
const pub = createPublicClient({ chain: baseSepolia, transport: http() });
const wallet = createWalletClient({ account, chain: baseSepolia, transport: http() });

const balance = await pub.getBalance({ address: account.address });
console.log("Deployer:", account.address, "balance:", formatEther(balance), "ETH");
if (balance === 0n) { console.error("Balance is 0. Fund the deployer first."); process.exit(1); }

const hash = await wallet.deployContract({ abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` });
console.log("tx https://sepolia.basescan.org/tx/" + hash);
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log("ReceiptLog deployed at", receipt.contractAddress, "(block", receipt.blockNumber + ")");
console.log("\nAdd to x402-paywall/.env:\nRECEIPT_LOG_ADDRESS=" + receipt.contractAddress);
console.log("The seller key (SELLER_PRIVATE_KEY) must be the SAME wallet as this deployer, because only the owner can record receipts.");
