// `npm run setup` - one command to get ready (course lesson "npm run setup / wallet").
// Creates .env from .env.example and generates TESTNET wallets for the seller and the buyer.
// Keys stay in the git-ignored .env. Never use a wallet that holds real money.
import fs from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getEnv, setEnv } from "./src/envfile.ts";

const major = Number(process.versions.node.split(".")[0]);
if (major < 22) { console.error(`Node 22+ is required (you have ${process.versions.node}). Install it with nvm.`); process.exit(1); }

let text = fs.existsSync(".env") ? fs.readFileSync(".env", "utf8") : fs.readFileSync(".env.example", "utf8");
const have = (k: string) => { const v = getEnv(text, k); return v && !v.includes("Your") ? v : undefined; };

const sellerKey = (have("SELLER_PRIVATE_KEY") ?? generatePrivateKey()) as `0x${string}`;
const buyerKey = (have("BUYER_PRIVATE_KEY") ?? generatePrivateKey()) as `0x${string}`;
const seller = privateKeyToAccount(sellerKey).address;
const buyer = privateKeyToAccount(buyerKey).address;

text = setEnv(text, { SELLER_PRIVATE_KEY: sellerKey, SELLER_ADDRESS: seller, BUYER_PRIVATE_KEY: buyerKey });
fs.writeFileSync(".env", text);

console.log("Saved .env (git-ignored). TESTNET wallets only.\n");
console.log("Seller (receives USDC, also owns ReceiptLog):", seller);
console.log("Buyer  (pays for API calls):                 ", buyer, "\n");
console.log("Next steps:");
console.log(" 1. Fund the BUYER with Base Sepolia USDC: https://faucet.circle.com (choose Base Sepolia).");
console.log(" 2. Fund the SELLER with a little Base Sepolia ETH for receipt gas (any Base Sepolia ETH faucet).");
console.log(" 3. npm run doctor   (checks everything)");
console.log(" 4. npm run seller   then in another terminal: npm run buyer");
