import "dotenv/config";
import fs from "node:fs";
import { SpendingGuard } from "./src/guard.ts";
import { createPayer, settlementOf } from "./src/payclient.ts";
import { formatUsd, parseUsd } from "./src/pricing.ts";
import { friendlyPayError } from "./src/x402errors.ts";
import { txUrl } from "./src/networks.ts";

// Usage:  npx tsx buyer.ts [route] [times]
//   npx tsx buyer.ts                         -> /v1/data/validate once
//   npx tsx buyer.ts "/v1/data/stats?values=1,2,3" 3  -> three calls
//   npx tsx buyer.ts "/v1/maps/distance?lat1=12.97&lng1=77.59&lat2=28.61&lng2=77.2"  -> paid, location-based
// Limits (in USD, from .env): MAX_PER_CALL_USD (default 0.02), DAILY_BUDGET_USD (default 0.10)

// BUYER_NETWORK=base (default) pays on Base; BUYER_NETWORK=solana pays on Solana devnet with SOLANA_PRIVATE_KEY (run npm run solana-wallet).
const network = process.env.BUYER_NETWORK ?? "base";
const key = process.env.BUYER_PRIVATE_KEY;
if (network === "base" && (!key || !key.startsWith("0x"))) {
  throw new Error("Set BUYER_PRIVATE_KEY in .env (a funded Base Sepolia TEST wallet)");
}
let extra: { network: string; client: unknown }[] = [];
let solAddress = "";
if (network === "solana") {
  if (!process.env.SOLANA_PRIVATE_KEY) throw new Error("Run npm run solana-wallet first (creates SOLANA_PRIVATE_KEY).");
  const { loadSolanaScheme } = await import("./src/solana-client.ts");
  const s = await loadSolanaScheme(process.env.SOLANA_PRIVATE_KEY);
  solAddress = s.address; extra = [{ network: s.network, client: s.client }];
}

const base = process.env.SELLER_URL ?? "http://localhost:4021";
const route = process.argv[2] ?? "/v1/data/validate?type=email&value=ada@example.com";
const times = Number(process.argv[3] ?? 1);

const guard = new SpendingGuard(
  parseUsd(process.env.MAX_PER_CALL_USD ?? "0.02"),
  parseUsd(process.env.DAILY_BUDGET_USD ?? "0.10")
);

const { signer, httpClient, fetchWithPayment } = createPayer(network === "base" ? (key as `0x${string}`) : undefined, guard, process.env.MAX_PER_CALL_USD ?? "0.02", extra);

console.log(`Buyer wallet (${network}): ${signer?.address ?? solAddress}`);

for (let i = 1; i <= times; i++) {
  // 1. Ask the free /price endpoint what this route costs right now.
  const prices = (await (await fetch(`${base}/price`)).json()) as {
    tier: string;
    prices: { path: string; micro: number }[];
  };
  const price = prices.prices.find((p) => p.path === route.split("?")[0])?.micro;
  if (price === undefined) throw new Error(`Unknown route ${route}`);

  // 2. Apply the spending limits BEFORE signing anything.
  const decision = guard.check(price);
  if (!decision.ok) {
    console.log(`#${i}  SKIPPED ${route} at ${formatUsd(price)} (${prices.tier}): ${decision.reason}`);
    continue;
  }

  // 3. Pay and fetch.
  let res: Response;
  try {
    res = await fetchWithPayment(`${base}${route}`);
  } catch (e) {
    console.log(`#${i}  NOT PAID: ${friendlyPayError(e)}`);
    continue;
  }
  const text = await res.clone().text();
  const settlement = await settlementOf(httpClient, res); // status + on-chain transfer hash from the facilitator
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  if (res.ok) {
    guard.record(price);
    // Keep the receipt: commitment (also on-chain, if enabled) + nonce + exact body = proof of what you received.
    const commitment = res.headers.get("x-receipt-commitment");
    const nonce = res.headers.get("x-receipt-nonce");
    if (commitment && nonce) {
      let saved: unknown[] = [];
      try { saved = JSON.parse(fs.readFileSync("my-receipts.json", "utf8")); } catch { /* first receipt */ }
      saved.push({ time: new Date().toISOString(), route, commitment, nonce, body: text, settlementTx: settlement.transaction, payer: settlement.payer });
      fs.writeFileSync("my-receipts.json", JSON.stringify(saved, null, 2));
    }
  }
  if (settlement.transaction) {
    const explorerUrl = txUrl(process.env.NETWORK ?? "eip155:84532", settlement.transaction);
    console.log(explorerUrl
      ? `     payment ${settlement.status}: ${explorerUrl}`
      : `     payment ${settlement.status}: LOCAL PRIVATE BLOCKCHAIN (no public explorer)`);
    console.log(`     transaction hash: ${settlement.transaction}`);
  }
  console.log(`#${i}  ${res.status}  ${formatUsd(price)} (${prices.tier})  remaining budget ${formatUsd(guard.remaining)}`, body);
}
