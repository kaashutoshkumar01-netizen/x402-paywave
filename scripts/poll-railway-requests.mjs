import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";

const RAILWAY = "https://x402-paywave-production.up.railway.app";
const SECRET = process.env.PAYWAVE_SYNC_SECRET;
const FILE = path.resolve("data/railway-payment-requests.json");

async function main() {
  if (!SECRET) throw new Error("PAYWAVE_SYNC_SECRET is not configured");

  let existing = [];
  try {
    existing = JSON.parse(await fs.readFile(FILE, "utf8"));
    if (!Array.isArray(existing)) existing = [];
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }

  const response = await fetch(`${RAILWAY}/internal/payment-requests/pending`, {
    headers: { Authorization: `Bearer ${SECRET}` },
    signal: AbortSignal.timeout(20000)
  });

  if (!response.ok) {
    throw new Error(`Railway request fetch failed: HTTP ${response.status}`);
  }

  const body = await response.json();
  const incoming = Array.isArray(body) ? body :
    (body.requests ?? body.pending ?? body.items ?? []);

  if (!Array.isArray(incoming)) throw new Error("Unexpected Railway response format");

  const known = new Set(existing.map(x => x.id));
  const now = Date.now();
  let added = 0;

  for (const request of incoming) {
    if (!request?.id || known.has(request.id)) continue;
    if (request.status !== "pending") continue;
    if (!request.expiresAt || Date.parse(request.expiresAt) <= now) continue;
    if (typeof request.path !== "string" || !request.path.startsWith("/")) continue;

    existing.push({
      ...request,
      receivedAt: new Date().toISOString(),
      localStatus: "awaiting_review"
    });
    known.add(request.id);
    added++;
  }

  await fs.mkdir(path.dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(existing, null, 2), { mode: 0o600 });
  await fs.rename(temporary, FILE);
  await fs.chmod(FILE, 0o600);

  console.log("PAYWAVE REQUEST RECEIVER");
  console.log(`Pending requests received: ${incoming.length}`);
  console.log(`New requests saved: ${added}`);
  console.log(`Local requests stored: ${existing.length}`);
  console.log("Payment execution: automatic executor handles received requests");
}

main().catch(error => {
  console.error("Request receiver:", error.message);
  process.exitCode = 1;
});
