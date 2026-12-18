// Compile TaskEscrow.sol with solc-js and deploy to Base Sepolia (testnet). UNTESTED here (npm was unreachable); the contract itself is Foundry-tested (25 tests).
// VERIFIER_ADDRESS = the wallet that confirms deliveries and decides disputes (default: the deployer). CHALLENGE_WINDOW_SECONDS default 86400.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import "dotenv/config";
import { createWalletClient, createPublicClient, http, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const require = createRequire(import.meta.url);
const solc = require("solc");
const source = readFileSync(new URL("../TaskEscrow.sol", import.meta.url), "utf8");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity", sources: { "TaskEscrow.sol": { content: source } },
  settings: { optimizer: { enabled: true, runs: 500 }, viaIR: true, evmVersion: "cancun", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
})));
const errors = (out.errors ?? []).filter((e) => e.severity === "error");
if (errors.length) { console.error(errors.map((e) => e.formattedMessage).join("\n")); process.exit(1); }
const c = out.contracts["TaskEscrow.sol"].TaskEscrow;

const key = process.env.DEPLOYER_PRIVATE_KEY;
if (!key) { console.error("Run `npm run wallet` first and fund the address from a Base Sepolia faucet."); process.exit(1); }
const account = privateKeyToAccount(key);
const verifier = process.env.VERIFIER_ADDRESS || account.address;
const windowSec = BigInt(process.env.CHALLENGE_WINDOW_SECONDS || 86400);
const pub = createPublicClient({ chain: baseSepolia, transport: http() });
const wallet = createWalletClient({ account, chain: baseSepolia, transport: http() });
const balance = await pub.getBalance({ address: account.address });
console.log("Deployer:", account.address, "balance:", formatEther(balance), "ETH; verifier:", verifier, "window:", windowSec.toString(), "s");
if (balance === 0n) { console.error("Balance is 0. Fund the deployer first."); process.exit(1); }
const hash = await wallet.deployContract({ abi: c.abi, bytecode: `0x${c.evm.bytecode.object}`, args: [verifier, windowSec] });
console.log("tx https://sepolia.basescan.org/tx/" + hash);
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log("TaskEscrow deployed at", receipt.contractAddress, "(block", receipt.blockNumber + ")");
