// `npm run solana-wallet` : create a throwaway Solana DEVNET wallet for buying with x402. Never use a wallet that holds real money.
// Saves SOLANA_PRIVATE_KEY into the git-ignored .env, then prints how to fund it.
import fs from "node:fs";
import { newSolanaKeypair, solanaAddressOf } from "./src/base58.ts";
import { getEnv, setEnv } from "./src/envfile.ts";

let text = fs.existsSync(".env") ? fs.readFileSync(".env", "utf8") : fs.readFileSync(".env.example", "utf8");
const existing = getEnv(text, "SOLANA_PRIVATE_KEY");
let secret = existing && !existing.includes("Your") ? existing : "";
if (!secret) { const k = newSolanaKeypair(); secret = k.secretKey; text = setEnv(text, { SOLANA_PRIVATE_KEY: secret }); fs.writeFileSync(".env", text); console.log("Created a new devnet wallet and saved SOLANA_PRIVATE_KEY in .env (git-ignored).\n"); }
else console.log("Using the wallet already in .env.\n");
console.log("Solana wallet address:", solanaAddressOf(secret), "\n");
console.log("Fund it on DEVNET only:");
console.log(" 1. Devnet SOL (for the account fees): https://faucet.solana.com");
console.log(" 2. Devnet USDC: https://faucet.circle.com (choose Solana Devnet)");
console.log("Then: BUYER_NETWORK=solana npm run buyer   (the seller must have SOLANA_PAY_TO set and a facilitator that supports Solana)");
