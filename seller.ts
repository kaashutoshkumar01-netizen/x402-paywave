import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { RequestHandler } from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { createPublicClient, createWalletClient, formatUnits, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, baseSepolia } from "viem/chains";
import { defineChain } from "viem";
import dns from "node:dns/promises";
import { escrowHolder, SERVICES, BASE_SERVICES, CATEGORIES, signer as deliverySigner, tracker as evidenceTracker, planner as taskPlanner } from "./src/catalog.ts";
import { registerTaskRoutes } from "./src/tasks-routes.ts";
import { makeEscrowChain } from "./src/escrow.ts";
import { resolveNetwork, resolveSolana, isSolSignature, txUrl, addressUrl } from "./src/networks.ts";
import { Registry, challengeUrl, walletProofMessage, type RegisteredApi } from "./src/providers.ts";
import { can, makeSession, newToken, readSession, type Session } from "./src/auth.ts";
import { allowedContentType, safeGet, safeQuery, type Deps } from "./src/gateway.ts";
import { checkTransfer, checkSolanaTransfer, type Receipt } from "./src/verifytx.ts";
import { countRecent, formatUsd, netAfterFee, parseUsd, priceFor, tierFor, TierCache, type Tier } from "./src/pricing.ts";
import { makeCommitment } from "./src/commit.ts";
import { payerFromHeader, readReceipts, receiptCount, receiptsEnabled, recordReceipt } from "./src/receipts.ts";
import { EventHub } from "./src/events.ts";
import { leaderboard, perMinute } from "./src/leaderboard.ts";
import { verifyCommitment } from "./src/commit.ts";
import { friendlyError } from "./src/errors.ts";
import { Ledger } from "./src/ledger.ts";
import { RefundBook, refundMessage } from "./src/refunds.ts";
import { recoverMessageAddress } from "viem";
import { SettlementLog, parseBlocklist, settlementFromHook } from "./src/settlements.ts";
import { makeLimiters } from "./src/limiter.ts";
import { PgStore } from "./src/store.ts";
import { reconcile } from "./src/reconcile.ts";
import { alerts, renderMetrics, type Snapshot } from "./src/metrics.ts";
import { sendMail } from "./src/mailer.ts";
import { createHash } from "node:crypto";
import { resolveExtraEvm, rpcFor, readTokenDomain, facilitatorSupports, tokenFor, EXTRA_EVM } from "./src/evm-networks.ts";
import { DisputeBook, disputeMessage } from "./src/disputes.ts";

// ---------- Config ----------
const PORT = Number(process.env.PORT ?? 4021);
const BIND_HOST = process.env.BIND_HOST ?? "127.0.0.1";
const DEMO_MODE = process.env.DEMO_MODE === "on";
const payTo = process.env.SELLER_ADDRESS;
if (!payTo || !payTo.startsWith("0x")) {
  throw new Error("Set SELLER_ADDRESS in .env (your seller wallet address)");
}
const DYNAMIC = (process.env.DYNAMIC_PRICING ?? "on") !== "off";

// Testnet and mainnet are separate configurations (src/networks.ts). Mainnet needs CONFIRM_MAINNET=yes and a production facilitator.
const { net, facilitatorUrl } = resolveNetwork(process.env);
const NETWORK = net.id as `${string}:${string}`; // CAIP-2 id
const USDC = net.usdc;
const PRODUCTION = process.env.NODE_ENV === "production";

// ---------- Persistence and rate limits ----------
// DATABASE_URL -> PostgreSQL (payments, transactions, registry and ledger documents survive redeploys).
// REDIS_URL    -> shared rate limits. Without them the server uses JSON files and in-memory limits.
let store: PgStore | null = null;
if (process.env.DATABASE_URL) {
  const pg = (await import("pg")) as any;
  const Pool = pg.Pool ?? pg.default.Pool;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: PRODUCTION && !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('paywave-schema-v1'))");
    await client.query(fs.readFileSync(path.resolve("database/schema.sql"), "utf8"));
    await client.query("COMMIT");
    console.log("PostgreSQL: schema verified");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    await pool.end();
    throw error;
  } finally {
    client.release();
  }
  store = new PgStore(pool);
  console.log("PostgreSQL: connected");
}
const dbErr = (what: string) => (e: unknown) => console.error(`[db] ${what}: ${(e as Error).message}`);
const { make: makeLimiter } = makeLimiters(process.env.REDIS_URL);
if (process.env.REDIS_URL) console.log("Redis: rate limits shared");
const startedAt = Date.now();
const LOG_FILE = path.resolve("payments.json");

// ---------- Tiny JSON "database" ----------
type Payment = { time: string; route: string; priceMicro: number; tier: string; buyer: string };

// With DATABASE_URL the log lives in PostgreSQL (loaded at start, written through by recordPayment), so redeploys keep it.
// Without it, payments.json is used (on Render's free disk that resets on redeploy).
let logCache: Payment[] | null = store ? (await store.recentPayments(5000)) : null;
function readLog(): Payment[] {
  if (logCache) return logCache;
  try {
    return JSON.parse(fs.readFileSync(LOG_FILE, "utf8")) as Payment[];
  } catch {
    return [];
  }
}

function appendLog(p: Payment) {
  if (logCache) { logCache.push(p); if (logCache.length > 5000) logCache.splice(0, logCache.length - 5000); return; }
  const log = readLog();
  log.push(p);
  fs.writeFileSync(LOG_FILE, JSON.stringify(log, null, 2));
}

// ---------- Dynamic pricing ----------
// Price = base price x demand multiplier (paid calls in the last 60 s).
// Uses the OFFICIAL dynamic price function: in the x402 route config, `price` may be a function
// (type DynamicPrice = (context) => Price | Promise<Price>) that runs on every request. No middleware rebuilding.
// It also runs on the unpaid 402 round, so it must be fast and free of side effects: we count paid calls from memory.
const FEE_MICRO = parseUsd(process.env.FACILITATOR_FEE_USD ?? "0"); // 0 on the testnet facilitator
const paidTimes: number[] = readLog().map((p) => Date.parse(p.time));
const tierCache = new TierCache(5000);

function currentTier(): Tier {
  if (!DYNAMIC) return tierFor(0);
  const now = Date.now();
  return tierCache.get(now, () => {
    while (paidTimes.length && now - paidTimes[0] > 120_000) paidTimes.shift(); // keep memory small
    return tierFor(countRecent(paidTimes, now));
  });
}

function priceTable(tier: Tier) {
  return SERVICES.map((r) => ({ path: r.path, micro: priceFor(r.baseMicro, tier) }));
}

// ---------- x402 setup ----------
// FACILITATOR_AUTH=cdp uses Coinbase's package (npm i @coinbase/x402) with CDP_API_KEY_ID and CDP_API_KEY_SECRET in the environment.
let facilitatorClient: HTTPFacilitatorClient;
if (process.env.FACILITATOR_AUTH === "cdp") {
  const { facilitator } = (await import("@coinbase/x402" as string)) as any;
  facilitatorClient = new HTTPFacilitatorClient(facilitator);
  console.log("Facilitator: Coinbase CDP");
} else {
  facilitatorClient = new HTTPFacilitatorClient({ url: facilitatorUrl }); // testnet: public x402.org; mainnet: your production facilitator
}
const resourceServer = new x402ResourceServer(facilitatorClient).register(NETWORK, new ExactEvmScheme());
// Optional second payment option: Solana USDC next to Base (needs `npm i @x402/svm` and a facilitator that supports Solana).
const sol = resolveSolana(process.env);
// More EVM networks (EXTRA_NETWORKS). Each needs a facilitator that supports it; the token's EIP-712 name/version is read from the chain.
const jsonRpc = (url: string) => async (method: string, params: unknown[]) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8000) });
  const j: any = await r.json(); if (j.error) throw new Error(j.error.message); return j.result as string;
};
// Private chain (NETWORK=eip155:<LOCAL_CHAIN_ID>): the SDK has no default token there, so the price is sent as {amount, asset, extra}.
let localDomain: { name: string; version: string } | null = null;
if (net.local && !DEMO_MODE) {
  const d = await readTokenDomain(jsonRpc(process.env.RPC_URL || net.rpcDefault), net.usdc); // stops startup if the node or MockUSDC address is wrong
  localDomain = { name: d.name, version: d.version };
  console.log(`PRIVATE CHAIN ${NETWORK}: token ${net.usdc} ("${d.name}" v${d.version}), facilitator ${facilitatorUrl}. Test money only.`);
}
const primaryPrice = (micro: number) => (net.local ? { amount: String(micro), asset: USDC, extra: localDomain! } : formatUsd(micro));
const extraNets = resolveExtraEvm(process.env);
const extraDomain = new Map<string, { name: string; version: string }>();
for (const n of extraNets) {
  resourceServer.register(n.id as any, new ExactEvmScheme());
  const d = await readTokenDomain(jsonRpc(rpcFor(n, process.env)), n.usdc); // stops startup if the USDC address or RPC is wrong
  extraDomain.set(n.id, { name: d.name, version: d.version });
  console.log(`Extra network: ${n.name} (${n.id}), USDC ${n.usdc} ("${d.name}" v${d.version})`);
}
if (extraNets.length && process.env.FACILITATOR_AUTH !== "cdp") {
  facilitatorSupports(facilitatorUrl, extraNets.map((n) => n.id)).then((r) => { if (r.missing.length) console.warn(`WARNING: the facilitator does not list these networks as supported: ${r.missing.join(", ")}. Payments on them will fail until it does.`); }).catch((e) => console.warn(`Could not check the facilitator's supported networks: ${(e as Error).message}`));
}
const extraAccepts = (micro: () => number) => extraNets.map((n) => ({ scheme: "exact" as const, price: () => ({ amount: String(micro()), asset: n.usdc, extra: extraDomain.get(n.id)! }), network: n.id as any, payTo: payTo as string }));
const evmClients = new Map<string, any>();
function evmClientFor(netId: string): { client: any; token: string } | null {
  if (netId === NETWORK) return { client: publicClient, token: USDC };
  const n = EXTRA_EVM[netId]; if (!n || !extraNets.some((x) => x.id === netId)) return null;
  if (!evmClients.has(netId)) evmClients.set(netId, createPublicClient({ transport: http(rpcFor(n, process.env)) }));
  return { client: evmClients.get(netId), token: n.usdc };
}
if (sol) {
  const { ExactSvmScheme } = (await import("@x402/svm/exact/server" as string)) as any;
  resourceServer.register(sol.cfg.id as any, new ExactSvmScheme());
  console.log(`Solana enabled: ${sol.cfg.name}, payTo ${sol.payTo}`);
}

// ---- Optional official extensions (both OFF by default; turn on in .env) ----
// SIGNED_RECEIPTS=on  -> "Signed Offers & Receipts" (docs.x402.org/extensions/offer-receipt): the server signs an
//                        offer on every 402 and a receipt on every 200 (EIP-712, dedicated SIGNING_PRIVATE_KEY).
// BAZAAR=on           -> "Bazaar" discovery (docs.x402.org/extensions/bazaar): lists /v1/maps/distance in the catalog.
let offerReceiptRoute: Record<string, unknown> = {};
if (process.env.SIGNED_RECEIPTS === "on") {
  const sk = process.env.SIGNING_PRIVATE_KEY as `0x${string}` | undefined;
  if (!sk) throw new Error("SIGNED_RECEIPTS=on needs SIGNING_PRIVATE_KEY (a dedicated key, NOT the payTo wallet)");
  const { createOfferReceiptExtension, createEIP712OfferReceiptIssuer, declareOfferReceiptExtension } = await import("@x402/extensions/offer-receipt");
  const { privateKeyToAccount } = await import("viem/accounts");
  const signing = privateKeyToAccount(sk);
  const issuer = createEIP712OfferReceiptIssuer(`did:pkh:eip155:1:${signing.address}#key-1`, signing.signTypedData.bind(signing));
  resourceServer.registerExtension(createOfferReceiptExtension(issuer));
  offerReceiptRoute = { ...declareOfferReceiptExtension({ includeTxHash: false }) };
  console.log("Signed offers & receipts: on (signer " + signing.address + ")");
}
let bazaarExample: Record<string, unknown> = {};
if (process.env.BAZAAR === "on") {
  const { declareDiscoveryExtension } = await import("@x402/extensions/bazaar");
  bazaarExample = {
    ...declareDiscoveryExtension({
      input: { lat1: "12.9716", lng1: "77.5946", lat2: "28.6139", lng2: "77.2090" },
      inputSchema: {
        properties: { lat1: { type: "string", description: "Start latitude" }, lng1: { type: "string", description: "Start longitude" }, lat2: { type: "string", description: "End latitude" }, lng2: { type: "string", description: "End longitude" } },
        required: ["lat1", "lng1", "lat2", "lng2"],
      },
    }),
  };
  console.log("Bazaar discovery: on");
}

// ---- Lifecycle hooks (docs.x402.org/advanced-concepts/lifecycle-hooks) ----
const settlements = new SettlementLog();

// ---------- Audit ledger (hash-chained blocks + Merkle roots) ----------
// Every paid call becomes an entry; entries are sealed into blocks (every SEAL_EVERY entries or SEAL_SECONDS).
// Optional: ANCHOR_BLOCKS=on also writes each block's Merkle root into ReceiptLog on-chain.
const LEDGER_FILE = path.resolve("ledger.json");
const SEAL_EVERY = Number(process.env.SEAL_EVERY ?? 5);
const SEAL_SECONDS = Number(process.env.SEAL_SECONDS ?? 30);
const ANCHOR = (process.env.ANCHOR_BLOCKS ?? "off") === "on";
const ledger = Ledger.load((store ? await store.getDoc("ledger") : null) ?? (fs.existsSync(LEDGER_FILE) ? fs.readFileSync(LEDGER_FILE, "utf8") : null));
const saveLedger = () => { fs.writeFileSync(LEDGER_FILE, ledger.dump()); store?.putDoc("ledger", ledger.dump()).catch(dbErr("ledger")); };
function sealNow() {
  const b = ledger.seal(new Date().toISOString());
  if (!b) return;
  saveLedger();
  hub.broadcast("block", { height: b.height, hash: b.hash, count: b.count, merkleRoot: b.merkleRoot });
  if (ANCHOR) recordReceipt("0x0000000000000000000000000000000000000000", `ledger-block-${b.height}`, 0, `0x${b.merkleRoot}`);
}
setInterval(() => { if (ledger.pending.length) sealNow(); }, SEAL_SECONDS * 1000).unref();
const blocked = parseBlocklist(process.env.BLOCKED_PAYERS);
// Before verifying: refuse payers on the blocklist (BLOCKED_PAYERS=0xabc,0xdef).
resourceServer.onBeforeVerify(async (ctx: any) => {
  const payer = String(ctx?.paymentPayload?.payload?.authorization?.from ?? "").toLowerCase();
  if (payer && blocked.has(payer)) return { abort: true, reason: "Payer blocked" };
});
// After settlement: remember the REAL on-chain transfer (hash + payer) reported by the facilitator.
resourceServer.onAfterSettle(async (ctx: any) => {
  if (ctx?.phase && ctx.phase !== "after-handler") return; // exact settles once; guard anyway
  const st = settlementFromHook(ctx, new Date().toISOString());
  if (!st) return;
  settlements.add(st);
  if (store) {
    let routePath = ""; try { routePath = new URL(st.route).pathname; } catch { routePath = st.route.startsWith("/") ? st.route : ""; }
    store.attachTransaction(st.transaction, st.network, st.payer, routePath, tokenFor(st.network, { id: NETWORK, usdc: USDC }, sol?.cfg.usdcMint)).catch(dbErr("attachTransaction"));
  }
  hub.broadcast("settled", st);
});

function buildMiddleware(): RequestHandler {
  const routes: Parameters<typeof paymentMiddleware>[0] = {};
  for (const r of SERVICES) {
    routes[`GET ${r.path}`] = {
      // price is a FUNCTION: called per request with the request context (official DynamicPrice)
      accepts: [{ scheme: "exact", price: () => primaryPrice(priceFor(r.baseMicro, currentTier())), network: NETWORK, payTo: payTo! }, ...(sol?.payTo ? [{ scheme: "exact" as const, price: () => formatUsd(priceFor(r.baseMicro, currentTier())), network: sol.cfg.id as `${string}:${string}`, payTo: sol.payTo }] : []), ...extraAccepts(() => priceFor(r.baseMicro, currentTier()))],
      description: r.description,
      mimeType: "application/json",
    };
    const ext = { ...offerReceiptRoute, ...(r.path === "/v1/maps/distance" ? bazaarExample : {}) };
    if (Object.keys(ext).length) (routes[`GET ${r.path}`] as { extensions?: object }).extensions = ext;
  }
  return paymentMiddleware(routes, resourceServer) as RequestHandler;
}

const paywall: RequestHandler | null = DEMO_MODE ? null : buildMiddleware();

const app = express();
app.set("trust proxy", 1);
app.use("/verify-tx", (_req, res, next) => DEMO_MODE
  ? res.status(503).json({ error: "Blockchain transaction verification is disabled on the hosted demo." })
  : next()); // behind Render/Railway/Nginx so req.ip is the real client

// Security headers + CORS (lets a static dashboard hosted elsewhere call this API; set CORS_ORIGIN to that site).
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "*";
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Access-Control-Allow-Origin": CORS_ORIGIN,
    "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE",
    "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Receipt-Commitment, X-Receipt-Nonce",
  });
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Rate limit the free API routes (60 requests per minute per IP). Paid routes pay their own way.
const limiter = makeLimiter("free", 60, 60_000);
const FREE = ["/refunds", "/ledger", "/price", "/marketplace", "/metrics", "/disputes", "/auth", "/provider", "/admin", "/verify-tx", "/leaderboard", "/receipts", "/verify", "/stats", "/settlements"];
app.use(async (req, res, next) => {
  if (!FREE.some((p) => req.path === p || req.path.startsWith(p + "/"))) return next();
  if (await limiter.allow(req.ip ?? "unknown", Date.now())) return next();
  res.set("Retry-After", "30").status(429).json({ error: "Too many requests, slow down." });
});

// Free: lets buyers and agents see the price BEFORE they pay (so they can apply a spending limit).
app.get("/price", (_req, res) => {
  const tier = currentTier();
  res.json({ tier: tier.name, multiplierPct: tier.multiplierPct, facilitatorFeeMicro: FEE_MICRO, prices: priceTable(tier).map((p) => ({ ...p, netMicro: netAfterFee(p.micro, FEE_MICRO) })) });
});
app.get("/health", (_req, res) => res.json({ ok: true }));
app.use(express.json({ limit: "200kb" }));

// ---------- Live feed, leaderboard, receipts, verifier (free) ----------
const hub = new EventHub();

// Server-Sent Events: dashboards get a "payment" event the moment a paid call succeeds (no refresh button).
app.get("/events", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders?.();
  res.write("event: hello\ndata: {}\n\n");
  hub.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => { clearInterval(ping); hub.remove(res); });
});

// The real on-chain transfers behind payments (from the facilitator, via the onAfterSettle hook).
app.get("/settlements", (_req, res) => res.json({ settlements: settlements.recent(20).map((x) => ({ ...x, explorerUrl: txUrl(x.network, x.transaction) })) }));

// The audit ledger: blocks with prev hash, Merkle root, timestamp and entries. The page /blockchain.html re-checks it in the browser.
app.get("/ledger", (_req, res) => res.json({ blocks: ledger.blocks, pending: ledger.pending, valid: ledger.firstBroken() === -1, sealEvery: SEAL_EVERY, sealSeconds: SEAL_SECONDS }));
app.get("/ledger/proof/:id", (req, res) => {
  const p = ledger.proofFor(Number(req.params.id));
  if (!p) return res.status(404).json({ error: "Entry not found or not sealed into a block yet" });
  res.json(p);
});
// Manual "seal now" is only for live demos (DEMO_MODE=on), so strangers cannot force blocks.
app.post("/ledger/seal", (_req, res) => {
  if (process.env.DEMO_MODE !== "on") return res.status(403).json({ error: "Set DEMO_MODE=on to allow manual sealing" });
  sealNow();
  res.json({ blocks: ledger.blocks.length });
});

// ---------- Refunds (request here, paid by the owner with `npm run refund`) ----------
// The payer signs "paywave-refund:<entryId>:<commitment>" with the wallet that paid. We recover the signer and
// compare it with the buyer recorded in the ledger, so only the real payer can ask. The seller key is NOT used here.
const REFUND_FILE = path.resolve("refunds.json");
const loadRefunds = async () => RefundBook.load((store ? await store.getDoc("refunds") : null) ?? (fs.existsSync(REFUND_FILE) ? fs.readFileSync(REFUND_FILE, "utf8") : null));
const saveRefunds = async (book: RefundBook) => {
  const data = book.dump();
  fs.writeFileSync(REFUND_FILE, data);
  if (store) await store.putDoc("refunds", data);
};
app.get("/refunds", async (_req, res) => { const book = await loadRefunds(); res.json({ refunds: book.items.slice(-50).reverse() }); });
app.post("/refunds/request", async (req, res) => {
  const { entryId, reason, signature } = (req.body ?? {}) as { entryId?: number; reason?: string; signature?: `0x${string}` };
  const found = Number.isInteger(entryId) ? ledger.proofFor(Number(entryId)) : null;
  if (!found) return res.status(404).json({ error: "Entry not found, or not sealed into a block yet (wait for the next block)." });
  if (typeof signature !== "string" || typeof reason !== "string") return res.status(400).json({ error: "entryId, reason and signature are required" });
  let signer: string;
  try { signer = await recoverMessageAddress({ message: refundMessage(found.entry.id, found.entry.commitment), signature }); }
  catch { return res.status(400).json({ error: "Bad signature" }); }
  if (signer.toLowerCase() !== found.entry.buyer.toLowerCase()) return res.status(403).json({ error: "Only the wallet that paid can request this refund." });
  const book = await loadRefunds();
  const r = book.request(found.entry, reason, new Date().toISOString());
  if (!r.ok) return res.status(409).json({ error: r.error });
  try { await saveRefunds(book); } catch (error) { console.error("Refund persistence failed:", error); return res.status(503).json({ error: "Refund request could not be saved. Please retry." }); }
  hub.broadcast("refund", { id: r.refund.id, entryId: r.refund.entryId, status: r.refund.status });
  res.status(201).json(r.refund);
});

app.get("/leaderboard", (_req, res) => {
  const log = readLog();
  res.json({ top: leaderboard(log, 5), perMinute: perMinute(log, Date.now(), 15) });
});

// Paged on-chain receipts: /receipts?offset=0&limit=10 (reads ReceiptLog.getReceipts in one call)
app.get("/receipts", async (req, res) => {
  if (!receiptsEnabled) return res.json({ enabled: false, total: 0, receipts: [] });
  try {
    const total = (await receiptCount()) ?? 0;
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
    const offset = Math.min(Math.max(Number(req.query.offset) || 0, 0), total);
    res.json({ enabled: true, total, offset, receipts: await readReceipts(offset, limit) });
  } catch (e) {
    res.status(502).json({ error: friendlyError(e) });
  }
});

// Check a receipt: POST { commitment, nonce, body } -> { valid }. Nothing is stored.
app.post("/verify", (req, res) => {
  const { commitment, nonce, body } = req.body ?? {};
  if (typeof commitment !== "string" || typeof nonce !== "string" || typeof body !== "string") {
    return res.status(400).json({ error: "commitment, nonce and body (strings) are required" });
  }
  res.json({ valid: verifyCommitment(commitment, nonce, body) });
});

// Optional task escrow (contracts/TaskEscrow.sol). Testnet only: the contract is not audited. The verifier key is DEDICATED (not the payTo wallet).
if (process.env.ESCROW_ADDRESS && !DEMO_MODE) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(process.env.ESCROW_ADDRESS)) throw new Error("ESCROW_ADDRESS must be an 0x address");
  if (net.production) throw new Error("ESCROW_ADDRESS is set on a mainnet network. TaskEscrow is not audited: testnet only.");
  const vk = process.env.ESCROW_VERIFIER_PRIVATE_KEY;
  if (!vk || !/^0x[0-9a-fA-F]{64}$/.test(vk)) throw new Error("ESCROW_ADDRESS needs ESCROW_VERIFIER_PRIVATE_KEY (0x + 64 hex), a dedicated key whose address is the contract's verifier");
  const verifierAccount = privateKeyToAccount(vk as `0x${string}`);
  if (verifierAccount.address.toLowerCase() === String(payTo).toLowerCase()) throw new Error("ESCROW_VERIFIER_PRIVATE_KEY must not be the payTo wallet's key");
  const escRpc = process.env.RPC_URL || net.rpcDefault;
  const wallet = createWalletClient({ account: verifierAccount, chain: baseSepolia, transport: http(escRpc) });
  escrowHolder.current = { chain: makeEscrowChain(process.env.ESCROW_ADDRESS, jsonRpc(escRpc), async (to, data) => { // wait until mined and fail on a revert, so "confirmed" really means confirmed
    const hash = await wallet.sendTransaction({ to: to as `0x${string}`, data: data as `0x${string}` });
    const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (rc.status !== "success") throw new Error(`transaction reverted: ${hash}`);
    return hash;
  }), provider: payTo as string, token: USDC };
  console.log(`Task escrow enabled: ${process.env.ESCROW_ADDRESS} (verifier ${verifierAccount.address})`);
}
registerTaskRoutes(app, BASE_SERVICES, deliverySigner, evidenceTracker, [net.name, ...extraNets.map((n) => n.name), ...(sol ? [sol.cfg.name] : [])], taskPlanner, () => escrowHolder.current);
if (deliverySigner.ephemeral) console.warn("DELIVERY_SIGNING_KEY not set: task receipts use a throwaway key and stop verifying after a restart.");
// Validate BEFORE the paywall so nobody pays for an invalid request (each service has its own validate()).
for (const svc of SERVICES) {
  app.use(svc.path, (req, res, next) => {
    const problem = svc.validate(req.query as Record<string, unknown>);
    if (problem) return res.status(400).json({ error: problem, example: svc.example });
    next();
  });
}

// The paywall: every /v1 route below needs a valid payment.
if (DEMO_MODE) {
  app.use("/v1", (_req, res) => res.status(503).json({
    error: "Payments are disabled on the hosted demo. Use the local Hardhat seller for payment tests."
  }));
} else {
  if (paywall) app.use(paywall);
}

// ---------- Paid routes (only reached after payment is verified) ----------
// Shared by built-in services and the provider gateway: log the payment, commit to the exact response, add a ledger entry.
function finishPaid(req: express.Request, res: express.Response, route: string, micro: number, tierName: string, bodyObj: object, wallet: string, apiId?: string) {
  const buyer = payerFromHeader(req.header("payment-signature"));
  const time = new Date().toISOString();
  appendLog({ time, route, priceMicro: micro, tier: tierName, buyer });
  paidTimes.push(Date.now());
  hub.broadcast("payment", { time, route, priceMicro: micro, tier: tierName, buyer });
  const body = JSON.stringify({ ...bodyObj, paid: true, pricedAt: formatUsd(micro), tier: tierName });
  // Commit to the exact response: only the hash goes on-chain; the nonce goes to the buyer only.
  const c = makeCommitment(body);
  recordReceipt(buyer, route, micro, c.commitment); // optional on-chain receipt
  ledger.add({ time, route, priceMicro: micro, buyer, commitment: c.commitment, tier: tierName });
  saveLedger();
  if (ledger.pending.length >= SEAL_EVERY) sealNow();
  if (apiId) { registry.recordUsage(apiId, micro); saveRegistry(); }
  // Idempotency key = hash of the signed payment itself, so a replayed or retried request is never counted twice.
  const idemKey = createHash("sha256").update(req.header("payment-signature") ?? `${time}|${buyer}|${route}|${c.commitment}`).digest("hex");
  store?.recordPayment({ idemKey, apiId: apiId ?? null, route, buyer, providerWallet: wallet, amountMicro: micro, token: USDC, network: NETWORK, tier: tierName }).catch(dbErr("recordPayment"));
  res.set("X-Receipt-Commitment", c.commitment);
  res.set("X-Receipt-Nonce", c.nonce);
  res.type("json").send(body);
}

for (const r of SERVICES) {
  app.get(r.path, async (req, res) => {
    const tier = currentTier();
    let body: object;
    try { body = (await r.handler(req.query as Record<string, unknown>)) as object; }
    catch (e) { // answered with an error status BEFORE settlement, so x402 does not charge the buyer
      return res.status(502).json({ error: `${(e as Error).message}. You were not charged.` });
    }
    finishPaid(req, res, r.path, priceFor(r.baseMicro, tier), tier.name, body, payTo as string);
  });
}

// ---------- Chain client ----------
const publicClient = createPublicClient({ chain: net.local ? defineChain({ id: net.chainId, name: net.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [process.env.RPC_URL || net.rpcDefault] } } }) : net.production ? base : baseSepolia, transport: http(process.env.RPC_URL || net.rpcDefault) });
// ---------- Accounts, providers, marketplace and gateway ----------
// Providers register an API; Paywave proxies paid calls to it and the USDC goes straight to the provider's wallet
// (the platform never holds customer funds). Details: docs/PROVIDERS.md. Storage: registry.json (PostgreSQL schema in database/schema.sql).
const REGISTRY_FILE = path.resolve("registry.json");
const registry = Registry.load((store ? await store.getDoc("registry") : null) ?? (fs.existsSync(REGISTRY_FILE) ? fs.readFileSync(REGISTRY_FILE, "utf8") : null));
const saveRegistry = () => { fs.writeFileSync(REGISTRY_FILE, registry.dump()); store?.putDoc("registry", registry.dump()).catch(dbErr("registry")); };
const mailCfg = { webhookUrl: process.env.MAIL_WEBHOOK_URL, token: process.env.MAIL_WEBHOOK_TOKEN, from: process.env.MAIL_FROM };
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ALLOW_HTTP_PROVIDERS = process.env.ALLOW_HTTP_PROVIDERS === "on" && !PRODUCTION; // local testing only
const SHOW_EMAIL_TOKENS = process.env.SHOW_EMAIL_TOKENS === "on" && !PRODUCTION; // dev: return the verification token instead of emailing it
let SESSION_SECRET = process.env.SESSION_SECRET ?? "";
if (!SESSION_SECRET) {
  if (PRODUCTION) throw new Error("Set SESSION_SECRET (a long random string) in production");
  SESSION_SECRET = newToken(32);
  console.warn("SESSION_SECRET not set: using a random one (sessions end when the server restarts).");
}
const netDeps: Deps = { lookup: async (h) => (await dns.lookup(h, { all: true })).map((a) => a.address), fetch };

const loginLimiter = makeLimiter("login", 5, 60_000, true); // fail closed if Redis is down
const registerLimiter = makeLimiter("register", 5, 3_600_000, true);
const apiRegLimiter = makeLimiter("apireg", 5, 3_600_000);
const adminLimiter = makeLimiter("admin", 60, 60_000);

function cookieOf(req: express.Request, name: string): string | undefined {
  for (const part of (req.header("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
}
const sessionOf = (req: express.Request): Session | null => readSession(cookieOf(req, "pw_session"), SESSION_SECRET, Date.now());
// State-changing calls must be JSON (a plain HTML form cannot send that cross-site) on top of SameSite=Lax cookies.
const jsonOnly: RequestHandler = (req, res, next) => (req.is("application/json") ? next() : res.status(415).json({ error: "Content-Type must be application/json" }));
function need(action: string): RequestHandler {
  return (req, res, next) => {
    const s = sessionOf(req);
    if (!s) return res.status(401).json({ error: "Log in first" });
    const u = registry.users.find((x) => x.id === s.sub);
    if (!u || u.suspended) return res.status(403).json({ error: "Account not allowed" });
    if (!can(u.role, action)) return res.status(403).json({ error: `Your role (${u.role}) cannot do this` });
    (req as any).user = u;
    next();
  };
}
const ipKey = (req: express.Request) => req.ip ?? "unknown";

app.post("/auth/register", jsonOnly, async (req, res) => {
  if (!(await registerLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many sign-ups from this address. Try later." });
  const { email, password, role } = req.body ?? {};
  const r = registry.register(String(email ?? ""), String(password ?? ""), role === "buyer" ? "buyer" : "provider", ADMIN_EMAIL);
  if (!r.ok) return res.status(400).json({ error: r.error });
  saveRegistry();
  const link = `/auth/verify-email?token=${r.value.emailToken}`;
  const origin = process.env.PUBLIC_URL ?? `${req.protocol}://${req.get("host")}`;
  sendMail(mailCfg, r.value.user.email, "Verify your Paywave account", `Open this link to verify your email:\n${origin}${link}\n\nIf you did not sign up, ignore this message.`).then((m) => { if (!m.ok && process.env.MAIL_WEBHOOK_URL) console.error(`[email] send failed: ${m.error}`); });
  console.log(`[email] verification link for ${r.value.user.email}: ${link}  (connect an email service to send this automatically)`);
  res.status(201).json({ ok: true, message: "Account created. Check your email to verify it.", ...(SHOW_EMAIL_TOKENS ? { devVerifyLink: link } : {}) });
});
app.get("/auth/verify-email", (req, res) => {
  const r = registry.verifyEmail(String(req.query.token ?? ""));
  if (r.ok) saveRegistry();
  res.status(r.ok ? 200 : 400).type("html").send(r.ok ? "<p>Email verified. You can now <a href=\"provider.html\">log in</a>.</p>" : "<p>That link is invalid or already used.</p>");
});
app.post("/auth/login", jsonOnly, async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!(await loginLimiter.allow(`${ipKey(req)}|${String(email ?? "").toLowerCase()}`, Date.now()))) return res.status(429).json({ error: "Too many login attempts. Wait a minute." });
  const r = registry.login(String(email ?? ""), String(password ?? ""));
  if (!r.ok) { saveRegistry(); return res.status(401).json({ error: r.error }); }
  const token = makeSession({ sub: r.value.id, role: r.value.role }, SESSION_SECRET, Date.now());
  res.set("Set-Cookie", `pw_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800${PRODUCTION ? "; Secure" : ""}`);
  res.json({ ok: true, role: r.value.role, email: r.value.email });
});
app.post("/auth/logout", jsonOnly, (_req, res) => {
  res.set("Set-Cookie", `pw_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${PRODUCTION ? "; Secure" : ""}`);
  res.json({ ok: true });
});
app.get("/auth/me", (req, res) => {
  const s = sessionOf(req);
  const u = s && registry.users.find((x) => x.id === s.sub);
  res.json(u && !u.suspended ? { loggedIn: true, email: u.email, role: u.role } : { loggedIn: false });
});

// ---- Provider console API ----
const ownApi = (req: express.Request, id: string) => registry.apis.find((a) => a.id === id && a.ownerId === (req as any).user.id);
const ownerView = (a: RegisteredApi) => ({ ...a, priceUsd: a.priceMicro / 1_000_000, route: `/gw/${a.id}`, ownership: { challengeFileUrl: safeChallengeUrl(a), fileContents: a.challenge, walletMessageToSign: walletProofMessage(a.id, a.challenge) } });
function safeChallengeUrl(a: RegisteredApi) { try { return challengeUrl(a.endpoint, a.id); } catch { return ""; } }

app.post("/provider/apis", jsonOnly, need("api:register"), async (req, res) => {
  const user = (req as any).user;
  if (!(await apiRegLimiter.allow(user.id, Date.now()))) return res.status(429).json({ error: "Too many registrations this hour." });
  const b = req.body ?? {};
  const r = registry.registerApi(user.id, { name: String(b.name ?? ""), description: String(b.description ?? ""), category: String(b.category ?? ""), endpoint: String(b.endpoint ?? ""), priceUsd: Number(b.priceUsd), wallet: String(b.wallet ?? "") }, ALLOW_HTTP_PROVIDERS);
  if (!r.ok) return res.status(400).json({ error: r.error });
  saveRegistry();
  res.status(201).json(ownerView(r.value));
});
app.get("/provider/apis", need("api:manage-own"), (req, res) => {
  const u = (req as any).user;
  res.json({ apis: registry.apis.filter((a) => a.ownerId === u.id).map(ownerView) });
});
app.patch("/provider/apis/:id", jsonOnly, need("api:manage-own"), (req, res) => {
  const b = req.body ?? {};
  const r = registry.update((req as any).user.id, req.params.id, { priceUsd: b.priceUsd === undefined ? undefined : Number(b.priceUsd), description: b.description, endpoint: b.endpoint, wallet: b.wallet }, ALLOW_HTTP_PROVIDERS);
  if (!r.ok) return res.status(400).json({ error: r.error });
  saveRegistry();
  res.json(ownerView(r.value));
});
// Ownership proof 1: a file on the provider's own domain containing the challenge.
app.post("/provider/apis/:id/verify-http", jsonOnly, need("api:manage-own"), async (req, res) => {
  const a = ownApi(req, req.params.id);
  if (!a) return res.status(404).json({ error: "unknown API" });
  const got = await safeGet(safeChallengeUrl(a), netDeps, { allowHttp: ALLOW_HTTP_PROVIDERS, maxBytes: 2048, timeoutMs: 5000 });
  const ok = got.ok && got.body.toString("utf8").trim() === a.challenge;
  const r = registry.markOwnership(a.id, "http", ok);
  if (r.ok) saveRegistry();
  res.status(r.ok ? 200 : 400).json(r.ok ? ownerView(r.value) : { error: r.error, looked: safeChallengeUrl(a) });
});
// Ownership proof 2: the payout wallet signs a message, so you cannot name a wallet you do not control.
app.post("/provider/apis/:id/verify-wallet", jsonOnly, need("api:manage-own"), async (req, res) => {
  const a = ownApi(req, req.params.id);
  if (!a) return res.status(404).json({ error: "unknown API" });
  let ok = false;
  try { ok = (await recoverMessageAddress({ message: walletProofMessage(a.id, a.challenge), signature: String(req.body?.signature) as `0x${string}` })).toLowerCase() === a.wallet.toLowerCase(); } catch { ok = false; }
  const r = registry.markOwnership(a.id, "wallet", ok);
  if (r.ok) saveRegistry();
  res.status(r.ok ? 200 : 400).json(r.ok ? ownerView(r.value) : { error: r.error });
});

// ---- Admin / auditor ----
const adminOnly = (action: string): RequestHandler[] => [need(action), async (req, res, next) => ((await adminLimiter.allow((req as any).user.id, Date.now())) ? next() : res.status(429).json({ error: "Slow down" }))];
app.get("/admin/apis", ...adminOnly("api:approve"), (_req, res) => res.json({ apis: registry.apis.map((a) => ({ ...Registry.publicView(a), status: a.status, ownerEmail: registry.users.find((u) => u.id === a.ownerId)?.email, ownershipVerified: !!a.ownershipVerifiedAt, walletProven: a.walletProven, endpoint: a.endpoint })), users: registry.users.map((u) => ({ id: u.id, email: u.email, role: u.role, verified: u.emailVerified, suspended: u.suspended })) }));
app.post("/admin/apis/:id/:action", jsonOnly, ...adminOnly("api:approve"), (req, res) => {
  const admin = (req as any).user.id, id = req.params.id;
  const r = req.params.action === "approve" ? registry.approve(admin, id) : req.params.action === "reject" ? registry.reject(admin, id) : req.params.action === "suspend" ? registry.suspendApi(admin, id, true) : req.params.action === "unsuspend" ? registry.suspendApi(admin, id, false) : null;
  if (!r) return res.status(400).json({ error: "action must be approve, reject, suspend or unsuspend" });
  if (!r.ok) return res.status(400).json({ error: r.error });
  saveRegistry();
  res.json({ ok: true, status: r.value.status });
});
app.post("/admin/users/:id/:action", jsonOnly, ...adminOnly("user:suspend"), (req, res) => {
  const r = registry.suspendUser((req as any).user.id, req.params.id, req.params.action === "suspend");
  if (!r.ok) return res.status(400).json({ error: r.error });
  saveRegistry();
  res.json({ ok: true });
});
app.get("/admin/audit", ...adminOnly("ledger:read-all"), (_req, res) => res.json({ events: registry.audit.slice(-200).reverse() }));


// ---- Disputes: payer opens (signed), provider responds, admin decides. Approval creates a refund request. ----
const DISPUTE_FILE = path.resolve("disputes.json");
const loadDisputes = async () => DisputeBook.load((store ? await store.getDoc("disputes") : null) ?? (fs.existsSync(DISPUTE_FILE) ? fs.readFileSync(DISPUTE_FILE, "utf8") : null));
const saveDisputes = async (b: DisputeBook) => {
  const data = b.dump();
  fs.writeFileSync(DISPUTE_FILE, data);
  if (store) await store.putDoc("disputes", data);
};
app.get("/disputes", async (_req, res) => res.json({ disputes: (await loadDisputes()).items.slice(-50).reverse().map(DisputeBook.publicView) }));
app.post("/disputes", jsonOnly, async (req, res) => {
  const { entryId, reason, signature } = (req.body ?? {}) as { entryId?: number; reason?: string; signature?: `0x${string}` };
  const found = Number.isInteger(entryId) ? ledger.proofFor(Number(entryId)) : null;
  if (!found) return res.status(404).json({ error: "Entry not found, or not sealed into a block yet (wait for the next block)." });
  if (typeof signature !== "string" || typeof reason !== "string") return res.status(400).json({ error: "entryId, reason and signature are required" });
  let signer: string;
  try { signer = await recoverMessageAddress({ message: disputeMessage(found.entry.id, found.entry.commitment), signature }); }
  catch { return res.status(400).json({ error: "Bad signature" }); }
  if (signer.toLowerCase() !== found.entry.buyer.toLowerCase()) return res.status(403).json({ error: "Only the wallet that paid can open this dispute." });
  const book = await loadDisputes();
  const apiId = found.entry.route.startsWith("/gw/") ? found.entry.route.slice(4) : null;
  const r = book.open(found.entry, apiId, reason, new Date().toISOString());
  if (!r.ok) return res.status(409).json({ error: r.error });
  try { await saveDisputes(book); }
  catch (error) { console.error("Dispute persistence failed:", error); return res.status(503).json({ error: "Dispute could not be saved. Please retry." }); }
  registry.audit.push({ time: new Date().toISOString(), actor: found.entry.buyer, action: "dispute-open", target: `dispute-${r.value.id}` }); saveRegistry();
  hub.broadcast("dispute", { id: r.value.id, status: r.value.status });
  res.status(201).json(DisputeBook.publicView(r.value));
});
app.get("/provider/disputes", need("api:manage-own"), async (req, res) => {
  const mine = new Set(registry.apis.filter((a) => a.ownerId === (req as any).user.id).map((a) => a.id));
  res.json({ disputes: (await loadDisputes()).forApis(mine).map(DisputeBook.publicView) });
});
app.post("/provider/disputes/:id/respond", jsonOnly, need("api:manage-own"), async (req, res) => {
  const book = await loadDisputes(); const d = book.get(Number(req.params.id));
  const own = d?.apiId && registry.apis.some((a) => a.id === d.apiId && a.ownerId === (req as any).user.id);
  if (!d || !own) return res.status(404).json({ error: "Dispute not found for your APIs" });
  const r = book.respond(d.id, String(req.body?.text ?? ""), new Date().toISOString());
  if (!r.ok) return res.status(400).json({ error: r.error });
  try { await saveDisputes(book); }
  catch (error) { console.error("Dispute persistence failed:", error); return res.status(503).json({ error: "Dispute response could not be saved. Please retry." }); }
  res.json(DisputeBook.publicView(r.value));
});
app.post("/admin/disputes/:id/decide", jsonOnly, ...adminOnly("api:approve"), async (req, res) => {
  const book = await loadDisputes(); const adminId = (req as any).user.id;
  const approve = req.body?.approve === true;
  const r = book.decide(Number(req.params.id), approve, adminId, String(req.body?.note ?? ""), new Date().toISOString());
  if (!r.ok) return res.status(400).json({ error: r.error });
  let refund: unknown = null;
  try {
    await saveDisputes(book);
    if (approve) { // the owner then pays it with: npm run refund -- pay <id>
      const found = ledger.proofFor(r.value.entryId);
      if (found) {
        const rb = await loadRefunds();
        const q = rb.request(found.entry, `dispute #${r.value.id} approved`, new Date().toISOString());
        if (q.ok) { await saveRefunds(rb); refund = q.refund; }
      }
    }
  } catch (error) {
    console.error("Dispute decision persistence failed:", error);
    return res.status(503).json({ error: "Dispute decision or refund request could not be fully saved. Please check the dispute before retrying." });
  }
  registry.audit.push({ time: new Date().toISOString(), actor: adminId, action: approve ? "dispute-approve" : "dispute-reject", target: `dispute-${r.value.id}` }); saveRegistry();
  res.json({ ok: true, status: r.value.status, refundRequest: refund });
});

// ---- Marketplace (public) ----
app.get("/marketplace", (_req, res) => {
  const tier = currentTier();
  res.json({
    network: net.name,
    categories: CATEGORIES,
    apis: [
      ...SERVICES.map((s) => ({ id: s.path, builtIn: true, name: s.name, description: s.description, category: s.category, priceUsd: priceFor(s.baseMicro, tier) / 1_000_000, route: s.path, example: s.example, provider: payTo })),
      ...registry.published().map((a) => ({ ...Registry.publicView(a), builtIn: false })),
    ],
  });
});

// ---- Gateway: pay for a provider's API ----
// The payment middleware is built per API (price and payTo come from the registry) and cached.
// x402 settles only when the handler succeeds, so a provider failure answers 502 and the buyer is NOT charged.
const gwCache = new Map<string, RequestHandler>();
function gatewayPaywall(api: RegisteredApi): RequestHandler {
  const key = `${api.id}|${api.priceMicro}|${api.wallet}`;
  let mw = gwCache.get(key);
  if (!mw) {
    const routes: Parameters<typeof paymentMiddleware>[0] = {};
    routes[`GET /gw/${api.id}`] = { accepts: [{ scheme: "exact", price: primaryPrice(api.priceMicro), network: NETWORK, payTo: api.wallet }], description: api.name, mimeType: "application/json" };
    mw = paymentMiddleware(routes, resourceServer) as RequestHandler;
    if (gwCache.size > 500) gwCache.clear();
    gwCache.set(key, mw);
  }
  return mw;
}
app.get("/gw/:id", (req, res, next) => {
  if (DEMO_MODE) return res.status(503).json({
    error: "Provider API payments are disabled on the hosted demo."
  });
  const api = registry.published().find((a) => a.id === req.params.id);
  if (!api) return res.status(404).json({ error: "API not found or not published" });
  (req as any).gwApi = api;
  gatewayPaywall(api)(req, res, next);
}, async (req, res) => {
  const api = (req as any).gwApi as RegisteredApi;
  const target = new URL(api.endpoint);
  for (const [k, v] of safeQuery(req.query as Record<string, unknown>)) target.searchParams.set(k, v);
  const got = await safeGet(target.toString(), netDeps, { allowHttp: ALLOW_HTTP_PROVIDERS });
  if (!got.ok) return res.status(502).json({ error: `Provider problem: ${got.error}. You were not charged.` });
  const kind = allowedContentType(got.contentType);
  if (!kind) return res.status(502).json({ error: "Provider returned an unsupported content type. You were not charged." });
  let data: unknown = got.body.toString("utf8");
  if (kind === "json") { try { data = JSON.parse(data as string); } catch { return res.status(502).json({ error: "Provider returned invalid JSON. You were not charged." }); } }
  finishPaid(req, res, `/gw/${api.id}`, api.priceMicro, "provider", { provider: api.name, apiId: api.id, payTo: api.wallet, data }, api.wallet, api.id);
});

// ---- Independent on-chain check of a payment (free) ----
// /verify-tx/0x...?to=0xRecipient&minMicro=1000 : did this transaction really move enough USDC to that wallet?
app.get("/verify-tx/:hash", async (req, res) => {
  if (sol && isSolSignature(req.params.hash)) { // Solana signature: ask the cluster's RPC for the parsed transaction
    try {
      const r = await fetch(process.env.SOLANA_RPC_URL ?? sol.cfg.rpcDefault, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [req.params.hash, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }] }), signal: AbortSignal.timeout(8000) });
      const j: any = await r.json();
      return res.json({ ...checkSolanaTransfer(j.result ?? null, { mint: sol.cfg.usdcMint, to: String(req.query.to ?? sol.payTo), minMicro: Math.max(0, Number(req.query.minMicro) || 1) }), network: sol.cfg.name, explorer: txUrl(sol.cfg.id, req.params.hash) });
    } catch { return res.status(502).json({ error: "Solana RPC did not answer" }); }
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(req.params.hash)) return res.status(400).json({ error: "hash must be 0x + 64 hex characters" });
  const to = String(req.query.to ?? payTo);
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) return res.status(400).json({ error: "to must be an 0x address" });
  const netId = String(req.query.network ?? NETWORK);
  const c = evmClientFor(netId);
  if (!c) return res.status(400).json({ error: `network ${netId} is not enabled here. Enabled: ${[NETWORK, ...extraNets.map((n) => n.id)].join(", ")}` });
  const label = netId === NETWORK ? net.name : EXTRA_EVM[netId].name;
  try {
    const r = await c.client.getTransactionReceipt({ hash: req.params.hash as `0x${string}` });
    const result = checkTransfer({ status: r.status, logs: r.logs.map((l: any) => ({ address: l.address, topics: [...l.topics] as string[], data: l.data })) } as Receipt, { token: c.token, to, minMicro: Math.max(0, Number(req.query.minMicro) || 1) });
    res.json({ ...result, network: label, explorer: txUrl(netId, req.params.hash) });
  } catch {
    res.json({ ...checkTransfer(null, { token: c.token, to, minMicro: 1 }), network: label, explorer: txUrl(netId, req.params.hash) });
  }
});

// Health checks and ownership revalidation for published APIs (every PROVIDER_CHECK_MINUTES, default 30).
async function providerChecks() {
  for (const a of registry.published()) {
    const h = await safeGet(a.endpoint, netDeps, { allowHttp: ALLOW_HTTP_PROVIDERS, timeoutMs: 5000, maxBytes: 4096 });
    a.lastHealth = { ok: h.ok, at: new Date().toISOString() };
    const c = await safeGet(safeChallengeUrl(a), netDeps, { allowHttp: ALLOW_HTTP_PROVIDERS, maxBytes: 2048, timeoutMs: 5000 });
    if (!(c.ok && c.body.toString("utf8").trim() === a.challenge)) { registry.suspendApi("system", a.id, true); }
  }
  saveRegistry();
}
if (process.env.PROVIDER_CHECKS !== "off") setInterval(() => { providerChecks().catch(() => {}); }, Number(process.env.PROVIDER_CHECK_MINUTES ?? 30) * 60_000).unref();


// ---------- Reconciliation, metrics and alerts ----------
// A facilitator timeout never triggers a second payment: we look for the ORIGINAL transaction on-chain and decide from that.
async function solanaCheck(sig: string, to: string, minMicro: number) {
  if (!sol) return null;
  try {
    const r = await fetch(process.env.SOLANA_RPC_URL ?? sol.cfg.rpcDefault, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }] }), signal: AbortSignal.timeout(8000) });
    const j: any = await r.json();
    return checkSolanaTransfer(j.result ?? null, { mint: sol.cfg.usdcMint, to, minMicro });
  } catch { return null; } // RPC problem: retry later
}
// Checks the payment on ITS OWN network (Base, another EVM chain, or Solana).
async function checkOnChain(p: { txHash: string | null; token: string; providerWallet: string; amountMicro: number; network: string }) {
  if (p.network.startsWith("solana:")) return sol ? solanaCheck(p.txHash!, sol.payTo, p.amountMicro) : null;
  const want = { token: p.token, to: p.providerWallet, minMicro: p.amountMicro };
  const c = evmClientFor(p.network);
  if (!c) return null; // network no longer configured: leave for a human
  try {
    const r = await c.client.getTransactionReceipt({ hash: p.txHash as `0x${string}` });
    return checkTransfer({ status: r.status, logs: r.logs.map((l: any) => ({ address: l.address, topics: [...l.topics] as string[], data: l.data })) } as Receipt, want);
  } catch (e) {
    return (e as Error)?.name === "TransactionReceiptNotFoundError" ? checkTransfer(null, want) : null;
  }
}
if (store) setInterval(() => { reconcile(store!, checkOnChain).catch(dbErr("reconcile")); }, Number(process.env.RECONCILE_SECONDS ?? 60) * 1000).unref();

async function snapshot(): Promise<Snapshot> {
  const pend = store ? await store.pending() : [];
  return {
    paidCalls: readLog().length,
    verifiedRevenueMicro: store ? await store.revenueMicro() : null,
    paymentsByStatus: store ? await store.counts() : {},
    publishedApis: registry.published().length + SERVICES.length,
    providers: new Set(registry.published().map((a) => a.ownerId)).size,
    apisUnhealthy: registry.published().filter((a) => a.lastHealth && !a.lastHealth.ok).length,
    oldestPendingMs: pend.reduce((m, p) => Math.max(m, p.ageMs), 0),
    ledgerBlocks: ledger.blocks.length, ledgerValid: ledger.firstBroken() === -1, uptimeSec: Math.round((Date.now() - startedAt) / 1000),
  };
}
// /metrics: Prometheus text. Needs METRICS_TOKEN as a Bearer token, or an admin/auditor session.
app.get("/metrics", async (req, res) => {
  const tok = process.env.METRICS_TOKEN;
  const s = sessionOf(req);
  const ok = (tok && req.header("authorization") === `Bearer ${tok}`) || (s && (s.role === "admin" || s.role === "auditor"));
  if (!ok) return res.status(401).type("text").send("unauthorized");
  res.type("text/plain; version=0.0.4").send(renderMetrics(await snapshot()));
});
app.get("/admin/alerts", ...adminOnly("ledger:read-all"), async (_req, res) => res.json({ alerts: alerts(await snapshot()) }));

// ---------- Stats for the dashboard ----------


// ---------- Railway Pay Now requests (requests only; never settles payments) ----------
const RAILWAY_PAYMENT_REQUESTS_KEY = "railway-payment-requests-v1";
type RailwayRequestStatus = "pending" | "approved" | "rejected" | "processing" | "paid" | "failed" | "expired";

const paymentRequestLimiter = makeLimiter("payment-requests", 5, 60_000);

function paymentRequestAuthorized(req: express.Request): boolean {
  const secret = process.env.PAYWAVE_SYNC_SECRET;
  const supplied = req.header("authorization") ?? "";
  if (!secret || !supplied.startsWith("Bearer ")) return false;
  const expected = createHash("sha256").update(secret).digest();
  const actual = createHash("sha256").update(supplied.slice(7)).digest();
  return expected.equals(actual);
}

async function mutateRailwayPaymentRequests<T>(fn: (requests: any[]) => Promise<T> | T): Promise<T> {
  if (!store) throw new Error("PostgreSQL is required for payment requests");
  const raw = await store.getDoc(RAILWAY_PAYMENT_REQUESTS_KEY);
  const doc: any = raw ? JSON.parse(raw) : { requests: [] };
  if (!Array.isArray(doc.requests)) throw new Error("Invalid payment-request storage");
  const result = await fn(doc.requests);
  await store.putDoc(RAILWAY_PAYMENT_REQUESTS_KEY, JSON.stringify(doc));
  return result;
}

function publicPaymentRequest(r: any) {
  return {
    id: r.id,
    path: r.path,
    query: r.query,
    amountMicro: r.amountMicro,
    amountUsd: r.amountUsd,
    status: r.status,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    updatedAt: r.updatedAt ?? null,
    transactionHash: r.transactionHash ?? null,
    message: r.message ?? null
  };
}

// Public Railway endpoint: create a request, never execute a payment here.
app.post("/payment-requests", async (req, res) => {
  if (!DEMO_MODE) return res.status(404).json({ error: "Hosted payment requests are available on the Railway demo only." });
  if (!store) return res.status(503).json({ error: "Payment-request storage is unavailable." });
  if (!(await paymentRequestLimiter.allow(ipKey(req), Date.now()))) {
    return res.status(429).json({ error: "Too many payment requests. Try again later." });
  }

  const path = req.body?.path;
  const inputQuery = req.body?.query ?? {};
  if (typeof path !== "string" || !inputQuery || typeof inputQuery !== "object" || Array.isArray(inputQuery)) {
    return res.status(400).json({ error: "A valid API path and query object are required." });
  }

  const service = SERVICES.find((item) => item.path === path);
  if (!service) return res.status(400).json({ error: "This API route is not available for payment requests." });

  const entries = Object.entries(inputQuery);
  if (entries.length > 12) return res.status(400).json({ error: "Too many query parameters." });

  const query: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) ||
        !["string", "number", "boolean"].includes(typeof value)) {
      return res.status(400).json({ error: "Invalid query parameter." });
    }
    const text = String(value);
    if (text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) {
      return res.status(400).json({ error: "Query parameter is too long or contains invalid characters." });
    }
    query[key] = text;
  }

  const params = new URLSearchParams(query);
  const target = path + (params.size ? `?${params.toString()}` : "");
  if (target.length > 1200) return res.status(400).json({ error: "Request is too long." });

  const tier = currentTier();
  const amountMicro = priceFor(service.baseMicro, tier);
  if (!Number.isSafeInteger(amountMicro) || amountMicro <= 0) {
    return res.status(503).json({ error: "The API price is currently unavailable." });
  }

  const now = Date.now();
  const request = {
    id: newToken(18),
    path,
    query,
    target,
    amountMicro,
    amountUsd: (amountMicro / 1_000_000).toFixed(6),
    status: "pending" as RailwayRequestStatus,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 10 * 60_000).toISOString(),
    requesterIpHash: createHash("sha256").update(ipKey(req)).digest("hex").slice(0, 16)
  };

  try {
    await mutateRailwayPaymentRequests((requests) => {
      requests.push(request);
      if (requests.length > 5000) requests.splice(0, requests.length - 5000);
    });
    return res.status(201).json({
      ok: true,
      message: "Payment request created. Payment requires approval on the Ubuntu machine.",
      request: publicPaymentRequest(request)
    });
  } catch (error) {
    console.error("[payment-requests] Creation failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not save the payment request." });
  }
});

// Public status lookup: exposes request status, never credentials or internal metadata.
app.get("/payment-requests/:id", async (req, res) => {
  if (!store) return res.status(503).json({ error: "Request storage unavailable." });
  try {
    const result = await mutateRailwayPaymentRequests((requests) => {
      const found = requests.find((item) => item.id === req.params.id);
      return found ? publicPaymentRequest(found) : null;
    });
    return result ? res.json({ request: result }) : res.status(404).json({ error: "Request not found." });
  } catch (error) {
    console.error("[payment-requests] Status lookup failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not read request status." });
  }
});

// Ubuntu poller: authenticated retrieval of pending requests.
app.get("/internal/payment-requests/pending", async (req, res) => {
  if (!paymentRequestAuthorized(req)) return res.status(401).json({ error: "Unauthorized" });
  if (!store) return res.status(503).json({ error: "Request storage unavailable." });
  try {
    const pending = await mutateRailwayPaymentRequests((requests) => {
      const now = Date.now();
      for (const item of requests) {
        if (item.status === "pending" && Date.parse(item.expiresAt) <= now) {
          item.status = "expired";
          item.updatedAt = new Date(now).toISOString();
        }
      }
      return requests
        .filter((item) => item.status === "pending")
        .slice(0, 50)
        .map((item) => ({ ...publicPaymentRequest(item), target: item.target }));
    });
    return res.json({ ok: true, requests: pending });
  } catch (error) {
    console.error("[payment-requests] Pending retrieval failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not retrieve pending requests." });
  }
});

// Ubuntu poller: authenticated status updates.
app.post("/internal/payment-requests/:id/status", async (req, res) => {
  if (!paymentRequestAuthorized(req)) return res.status(401).json({ error: "Unauthorized" });
  if (!store) return res.status(503).json({ error: "Request storage unavailable." });

  const nextStatus = req.body?.status as RailwayRequestStatus;
  const allowed: RailwayRequestStatus[] = ["approved", "rejected", "processing", "paid", "failed", "expired"];
  if (!allowed.includes(nextStatus)) return res.status(400).json({ error: "Invalid request status." });

  const transactionHash = req.body?.transactionHash;
  if (transactionHash !== undefined &&
      (typeof transactionHash !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(transactionHash))) {
    return res.status(400).json({ error: "Invalid transaction hash." });
  }
  if (nextStatus === "paid" && typeof transactionHash !== "string") {
    return res.status(400).json({ error: "A transaction hash is required for paid status." });
  }

  try {
    const result = await mutateRailwayPaymentRequests((requests) => {
      const item = requests.find((entry) => entry.id === req.params.id);
      if (!item) return { error: "not_found" };

      const transitions: Record<string, string[]> = {
        pending: ["approved", "rejected", "expired"],
        approved: ["processing", "rejected", "failed"],
        processing: ["paid", "failed"]
      };
      if (!(transitions[item.status] ?? []).includes(nextStatus)) {
        return { error: "invalid_transition", currentStatus: item.status };
      }

      item.status = nextStatus;
      item.updatedAt = new Date().toISOString();
      if (transactionHash) item.transactionHash = transactionHash;
      if (typeof req.body?.message === "string") {
        item.message = req.body.message.slice(0, 200);
      }
      return { ok: true, request: publicPaymentRequest(item) };
    });

    if ("error" in result) {
      const status = result.error === "not_found" ? 404 : 409;
      return res.status(status).json(result);
    }
    return res.json(result);
  } catch (error) {
    console.error("[payment-requests] Status update failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not update request status." });
  }
});

// ---------- Authenticated Ubuntu payment activity synchronization ----------
const SYNC_DOCUMENT_KEY = "ubuntu-payment-sync-v1";

app.post("/internal/sync/payments", express.json({ limit: "512kb" }), async (req, res) => {
  const secret = process.env.PAYWAVE_SYNC_SECRET;
  const supplied = req.header("authorization") ?? "";

  if (!secret || !supplied.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const expectedHash = createHash("sha256").update(secret).digest();
  const suppliedHash = createHash("sha256").update(supplied.slice(7)).digest();

  if (!expectedHash.equals(suppliedHash)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!store) {
    return res.status(503).json({ error: "Persistent PostgreSQL storage required" });
  }

  const records = req.body?.records;
  const status = req.body?.status;
  if (!Array.isArray(records) || records.length > 5000) {
    return res.status(400).json({ error: "Expected up to 5000 payment records" });
  }

  if (status !== undefined) {
    const expectedUsdc = (process.env.LOCAL_USDC || USDC).toLowerCase();
    if (
      !status || typeof status !== "object" ||
      status.chainId !== 31338 ||
      typeof status.connected !== "boolean" ||
      typeof status.sellerAddress !== "string" ||
      !/^0x[a-fA-F0-9]{40}$/.test(status.sellerAddress) ||
      status.sellerAddress.toLowerCase() !== String(payTo).toLowerCase() ||
      typeof status.usdcAddress !== "string" ||
      !/^0x[a-fA-F0-9]{40}$/.test(status.usdcAddress) ||
      status.usdcAddress.toLowerCase() !== expectedUsdc ||
      typeof status.checkedAt !== "string" ||
      !Number.isFinite(Date.parse(status.checkedAt)) ||
      (status.connected && (
        typeof status.sellerUsdcBalance !== "string" ||
        !/^(0|[0-9]+)(\.[0-9]+)?$/.test(status.sellerUsdcBalance) ||
        !Number.isFinite(Number(status.sellerUsdcBalance)) ||
        Number(status.sellerUsdcBalance) < 0
      )) ||
      (!status.connected && status.sellerUsdcBalance !== null)
    ) {
      return res.status(400).json({ error: "Invalid local network status" });
    }
  }

  for (const p of records) {
    if (
      !p || typeof p !== "object" ||
      typeof p.time !== "string" || !Number.isFinite(Date.parse(p.time)) ||
      typeof p.route !== "string" || p.route.length > 500 ||
      !Number.isSafeInteger(p.priceMicro) || p.priceMicro <= 0 ||
      typeof p.tier !== "string" || p.tier.length > 100 ||
      typeof p.buyer !== "string" || !/^0x[a-fA-F0-9]{40}$/.test(p.buyer)
    ) {
      return res.status(400).json({ error: "Invalid payment record" });
    }
  }

  try {
    const previous = await store.getDoc(SYNC_DOCUMENT_KEY);
    const saved: any = previous ? JSON.parse(previous) : { records: [] };
    if (!Array.isArray(saved.records)) throw new Error("Invalid stored sync document");

    const recordKey = (p: any) => JSON.stringify([
      p.time, p.route, p.priceMicro, p.tier, String(p.buyer).toLowerCase()
    ]);

    const uniqueRecords: any[] = [];
    const known = new Set<string>();

    for (const p of saved.records) {
      const key = recordKey(p);
      if (!known.has(key)) {
        known.add(key);
        uniqueRecords.push(p);
      }
    }

    let added = 0;
    for (const p of records) {
      const clean = {
        time: p.time,
        route: p.route,
        priceMicro: p.priceMicro,
        tier: p.tier,
        buyer: p.buyer
      };
      const key = recordKey(clean);

      if (!known.has(key)) {
        known.add(key);
        uniqueRecords.push(clean);
        added++;
      }
    }

    saved.records = uniqueRecords.slice(-5000);
    await store.putDoc(SYNC_DOCUMENT_KEY, JSON.stringify(saved));

    if (status !== undefined) {
      const statusKey = "ubuntu-network-status-v1";
      let mergedStatus = { ...status };

      try {
        const previousRaw = await store.getDoc(statusKey);
        if (previousRaw) {
          const previous = JSON.parse(previousRaw);
          for (const key of [
            "receiptsEnabled",
            "onChainReceipts",
            "receiptLogAddress",
            "latestOnChainReceipt",
            "receiptSource"
          ]) {
            if (mergedStatus[key] == null && previous[key] != null) {
              mergedStatus[key] = previous[key];
            }
          }
        }
      } catch (error) {
        console.warn("Could not merge previous Ubuntu status:", error);
      }

      await store.putDoc(statusKey, JSON.stringify(mergedStatus));
    }

    return res.json({
      ok: true,
      received: records.length,
      added,
      stored: saved.records.length
    });
  } catch (error) {
    console.error("[payment-sync] Storage failed:", (error as Error).message);
    return res.status(500).json({ error: "Payment activity synchronization failed" });
  }
});

const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

app.get("/stats", async (_req, res) => {
  const log = readLog();
  if (store) {
    try {
      const synced = await store.getDoc(SYNC_DOCUMENT_KEY);
      if (synced) {
        const imported = JSON.parse(synced).records;
        if (Array.isArray(imported)) {
          const known = new Set(log.map((p) => createHash("sha256").update(JSON.stringify(p)).digest("hex")));
          for (const p of imported) {
            const key = createHash("sha256").update(JSON.stringify(p)).digest("hex");
            if (!known.has(key)) {
              log.push(p);
              known.add(key);
            }
          }
        }
      }
    } catch (error) {
      console.error("[payment-sync] Dashboard read failed:", (error as Error).message);
    }
  }
  const byRoute: Record<string, { calls: number; earnedMicro: number }> = {};
  let earnedMicro = 0;
  for (const p of log) {
    byRoute[p.route] ??= { calls: 0, earnedMicro: 0 };
    byRoute[p.route].calls += 1;
    byRoute[p.route].earnedMicro += p.priceMicro;
    earnedMicro += p.priceMicro;
  }

  let usdcBalance: string | null = null;
  let localNetworkStatus: any = null;

  if (store) {
    try {
      const rawStatus = await store.getDoc("ubuntu-network-status-v1");
      if (rawStatus) {
        const snapshot = JSON.parse(rawStatus);
        const ageMs = Date.now() - Date.parse(snapshot.checkedAt);
        const fresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 150000;
        localNetworkStatus = { ...snapshot, fresh };
        if (DEMO_MODE && snapshot.connected === true && fresh) {
          usdcBalance = snapshot.sellerUsdcBalance;
        }
      }
    } catch (error) {
      console.error("[payment-sync] Network status read failed:", (error as Error).message);
    }
  }

  if (!DEMO_MODE) {
    try {
      const raw = await publicClient.readContract({
        address: USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [payTo as `0x${string}`],
      });
      usdcBalance = formatUnits(raw, 6);
    } catch {
      usdcBalance = null;
    }
  }

  const tier = currentTier();
  res.json({
    seller: payTo,
    usdcAddress: USDC,
    network: net.name,
    networkId: NETWORK,
    mode: DEMO_MODE ? "hosted-demo" : "payment-enabled",
    paymentsEnabled: !DEMO_MODE,
    networks: [net.name, ...extraNets.map((n) => n.name), ...(sol ? [sol.cfg.name] : [])],
    explorer: net.explorer,
    sellerUrl: addressUrl(NETWORK, payTo as string),
    providers: registry.published().length,
    publishedApis: registry.published().length + SERVICES.length,
    totalCalls: log.length,
    totalEarnedUsd: earnedMicro / 1_000_000,
    byRoute,
    usdcBalance,
    localNetworkStatus,
    tier: tier.name,
    multiplierPct: tier.multiplierPct,
    prices: priceTable(tier).map((p) => ({ path: p.path, usd: p.micro / 1_000_000, netUsd: netAfterFee(p.micro, FEE_MICRO) / 1_000_000 })),
    facilitatorFeeUsd: FEE_MICRO / 1_000_000,
    receiptsEnabled,
    persistence: store ? "postgresql" : "json files",
    verifiedRevenueUsd: store ? (await store.revenueMicro()) / 1_000_000 : null,
    paymentsByStatus: store ? await store.counts() : null,
    onChainReceipts: await receiptCount(),
    recent: log.slice(-10).reverse(),
  });
});


// ADMIN_LOCAL_PAYMENT_REQUESTS: local Ubuntu review only; never executes payments.
const LOCAL_PAYMENT_REQUESTS_FILE = path.resolve("data/railway-payment-requests.json");

function readLocalPaymentRequests(): any[] {
  try {
    const value = JSON.parse(fs.readFileSync(LOCAL_PAYMENT_REQUESTS_FILE, "utf8"));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeLocalPaymentRequests(value: any[]) {
  fs.mkdirSync(path.dirname(LOCAL_PAYMENT_REQUESTS_FILE), { recursive: true });
  const tmp = LOCAL_PAYMENT_REQUESTS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, LOCAL_PAYMENT_REQUESTS_FILE);
}

app.get("/admin/payment-requests", ...adminOnly("api:approve"), (_req, res) => {
  const requests = readLocalPaymentRequests().map((r: any) => ({
    id: r.id,
    path: r.path,
    query: r.query,
    amountMicro: r.amountMicro,
    amountUsd: r.amountUsd,
    status: r.localStatus || r.status,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    receivedAt: r.receivedAt
  }));
  res.json({ requests, paymentExecutionEnabled: false });
});

app.post("/admin/payment-requests/:id/review", jsonOnly, ...adminOnly("api:approve"), async (req, res) => {
  const action = req.body?.action;
  if (action !== "approve" && action !== "reject") {
    return res.status(400).json({ error: "Action must be approve or reject" });
  }

  const requests = readLocalPaymentRequests();
  const index = requests.findIndex((r: any) => r.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: "Request not found" });

  const request = requests[index];
  if ((request.localStatus || "awaiting_review") !== "awaiting_review") {
    return res.status(409).json({ error: "Request has already been reviewed" });
  }
  if (!request.expiresAt || Date.parse(request.expiresAt) <= Date.now()) {
    request.localStatus = "expired";
    writeLocalPaymentRequests(requests);
    return res.status(410).json({ error: "Request has expired" });
  }

  const nextStatus = action === "approve" ? "approved" : "rejected";
  const secret = process.env.PAYWAVE_SYNC_SECRET;
  if (!secret) return res.status(503).json({ error: "Railway sync authentication is not configured" });

  try {
    const remote = await fetch(
      `https://x402-paywave-production.up.railway.app/internal/payment-requests/${encodeURIComponent(request.id)}/status`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${secret}`
        },
        body: JSON.stringify({
          status: nextStatus,
          message: action === "approve"
            ? "Admin approved; local payment execution is not enabled yet."
            : "Rejected by Ubuntu administrator."
        }),
        signal: AbortSignal.timeout(15000)
      }
    );
    const result = await remote.json().catch(() => ({}));
    if (!remote.ok) {
      return res.status(502).json({ error: result.error || `Railway returned HTTP ${remote.status}` });
    }

    request.localStatus = nextStatus;
    request.reviewedAt = new Date().toISOString();
    writeLocalPaymentRequests(requests);
    return res.json({
      ok: true,
      id: request.id,
      status: nextStatus,
      paymentExecuted: false,
      message: "Review saved. No blockchain payment was executed."
    });
  } catch (error) {
    return res.status(502).json({ error: "Could not update Railway request status" });
  }
});


// LOCAL_DIRECT_PAY_NOW: Ubuntu dashboard direct payment, no review/approval queue.
const LOCAL_DIRECT_PAY_NOW = true;

app.post("/admin/local-payments", jsonOnly, ...adminOnly("api:approve"), async (req, res) => {
  try {
    const route = String(req.body?.path || "");
    const query = req.body?.query && typeof req.body.query === "object" ? req.body.query : {};
    const service = SERVICES.find((x: any) => x.path === route);
    if (!service) return res.status(400).json({ error: "API route is not allowlisted" });

    for (const [k, v] of Object.entries(query)) {
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(k) ||
          typeof v !== "string" || v.length > 200 ||
          /[\r\n]/.test(v)) {
        return res.status(400).json({ error: "Invalid query parameters" });
      }
    }

    const price = priceTable(currentTier()).find((x: any) => x.path === route)?.micro;
    if (typeof price !== "number" || !Number.isSafeInteger(price) || price <= 0 || price > 20000)
      return res.status(400).json({ error: "Price exceeds the $0.02 payment limit" });

    const { randomUUID } = await import("node:crypto");
    const id = randomUUID();
    const file = path.resolve("data/railway-payment-requests.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let requests: any[] = [];
    try {
      requests = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(requests)) requests = [];
    } catch {}

    const item = {
      id, path: route, query, amountMicro: price,
      amountUsd: price / 1000000,
      status: "pending", localStatus: "awaiting_review",
      source: "local", createdAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString()
    };
    requests.push(item);
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(requests, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);

    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, ["scripts/execute-railway-payments.mjs"], {
      cwd: process.cwd(), env: process.env, shell: false,
      detached: true, stdio: "ignore"
    });
    child.unref();

    return res.status(202).json({
      ok: true, id, status: "processing",
      amountMicro: price, message: "Local payment execution started."
    });
  } catch (e) {
    console.error("[local-pay-now]", (e as Error).message);
    return res.status(500).json({ error: "Could not start local payment" });
  }
});

app.get("/admin/local-payments/:id", ...adminOnly("api:approve"), (req, res) => {
  const file = path.resolve("data/railway-payment-requests.json");
  try {
    const requests = JSON.parse(fs.readFileSync(file, "utf8"));
    const item = requests.find((x: any) => x.id === req.params.id && x.source === "local");
    if (!item) return res.status(404).json({ error: "Payment not found" });
    return res.json({
      id: item.id, status: item.localStatus || item.status,
      transactionHash: item.transactionHash || null,
      message: item.message || null, amountMicro: item.amountMicro
    });
  } catch {
    return res.status(404).json({ error: "Payment not found" });
  }
});

app.use(express.static(path.resolve("public")));

app.listen(PORT, BIND_HOST, () => {
  console.log(`Paywave universal seller [${net.name}]: http://localhost:${PORT}   (dashboard at /)`);
  console.log(`Dynamic pricing: ${DYNAMIC ? "on" : "off"}   On-chain receipts: ${receiptsEnabled ? "on" : "off"}`);
  for (const p of priceTable(currentTier())) console.log(`  GET ${p.path}  ${formatUsd(p.micro)}`);
});
