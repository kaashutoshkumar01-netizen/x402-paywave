import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import dotenv from "dotenv";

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

const response = await fetch(railway, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${secret}`
  },
  body: JSON.stringify({ records })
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
