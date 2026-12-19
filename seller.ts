import { evmPaywall } from "@x402/paywall/evm";
import { createPaywall } from "@x402/paywall";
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
import { RESET_TTL_MS, Registry, challengeUrl, walletProofMessage, type RegisteredApi } from "./src/providers.ts";
import { can, makeSession, newToken, readSession, SESSION_TTL_MS, type Session } from "./src/auth.ts";
import { resetDoneMailText, resetLinkPath, resetMailText, resetOrigin } from "./src/auth-reset.ts";
import { loginUrl, needsLogin } from "./src/auth-gate.ts";
import { Invoices, InvoiceError, type Invoice, type Verify } from "./src/invoices.ts";
import { allowedContentType, safeGet, safeQuery, type Deps } from "./src/gateway.ts";
import { checkTransfer, checkSolanaTransfer, type Receipt } from "./src/verifytx.ts";
import { countRecent, formatUsd, netAfterFee, parseUsd, priceFor, tierFor, TierCache, type Tier } from "./src/pricing.ts";
import { makeCommitment } from "./src/commit.ts";
import { payerFromHeader, readReceipts, receiptCount, receiptsEnabled, recordReceipt, sendReceipt } from "./src/receipts.ts";
import { EventHub } from "./src/events.ts";
import { leaderboard, perMinute } from "./src/leaderboard.ts";
import { verifyCommitment } from "./src/commit.ts";
import { friendlyError } from "./src/errors.ts";
import { Ledger, type Block } from "./src/ledger.ts";
import { Cluster, SyncedDoc } from "./src/cluster.ts";
import { RefundBook, refundMessage } from "./src/refunds.ts";
import { recoverMessageAddress } from "viem";
import { SettlementLog, parseBlocklist, settlementFromHook } from "./src/settlements.ts";
import { makeLimiters } from "./src/limiter.ts";
import { PgStore } from "./src/store.ts";
import { reconcile } from "./src/reconcile.ts";
import { alerts, renderMetrics, type Snapshot } from "./src/metrics.ts";
import { overall, timed, RequestStats, AlertNotifier, webhookSender, type Check } from "./src/status.ts";
import { validateFeedback, addFeedback, summarizeFeedback, type FeedbackItem } from "./src/feedback.ts";
import { sendMail } from "./src/mailer.ts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { resolveExtraEvm, rpcFor, readTokenDomain, facilitatorSupports, tokenFor, EXTRA_EVM } from "./src/evm-networks.ts";
import { DisputeBook, disputeMessage } from "./src/disputes.ts";
import { computeTrust, rank as rankTrust, disputeStats, type PaymentRec as TrustPayment } from "./src/provider-trust.ts";
import { makeBinding, encodeBinding } from "./src/binding.ts";
import { Auditor, routePath as auditRoutePath, type AuditDeps } from "./src/onchain-audit.ts";
import { makeRpc, fetchReceipt } from "./src/rpc-receipt.ts";
import { ChainPay, ChainPayError, makeRpcChain, checkChainAllowed, PUBLIC_TESTNET_CHAIN_IDS, type ChainPayment } from "./src/chain-pay.ts";
import { recordChainPayment, backfillChainPayments, chainReceipt, findByCommitment } from "./src/chain-ledger.ts";
import { reconcileEarnings } from "./src/earnings.ts";
import { Assistant, AssistantError, type ProviderCfg } from "./src/assistant.ts";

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
// Several servers on one PostgreSQL: a shared lock, a leader for background jobs, and shared documents (docs/MULTI-SERVER.md). CLUSTER=off turns it off.
let cluster: Cluster | null = null;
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
  if ((process.env.CLUSTER ?? "on") !== "off") {
    cluster = new Cluster(pool, { lockTtlMs: Number(process.env.CLUSTER_LOCK_TTL_MS ?? 15_000) });
    await cluster.init();
    await cluster.heartbeat();
    cluster.startLeaderLoop();
    console.log(`Cluster: node ${cluster.nodeId} (${cluster.isLeader ? "leader" : "follower"}). Several servers can share this database.`);
  }
}
const dbErr = (what: string) => (e: unknown) => console.error(`[db] ${what}: ${(e as Error).message}`);
// Background jobs (sealing, reconcile, health checks) run on ONE server: the leader. Without a cluster this server always runs them.
const runsJobs = () => !cluster || cluster.isLeader;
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
// FACILITATOR_AUTH=cdp uses Coinbase CDP SDK with CDP_API_KEY_ID and CDP_API_KEY_SECRET in the environment.
let facilitatorClient: HTTPFacilitatorClient;
if (process.env.FACILITATOR_AUTH === "cdp") {
  const { createCdpFacilitatorClient } = await import("@coinbase/cdp-sdk/x402" as string) as any;
  facilitatorClient = createCdpFacilitatorClient();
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
const customAsset = Boolean(net.local || net.customAsset); // private chain or Ethereum Sepolia: price sent as {amount, asset, extra}
if (customAsset && !DEMO_MODE) {
  const d = await readTokenDomain(jsonRpc(process.env.RPC_URL || net.rpcDefault), net.usdc); // stops startup if the node or MockUSDC address is wrong
  localDomain = { name: d.name, version: d.version };
  console.log(`${net.local ? "PRIVATE CHAIN" : "TESTNET"} ${NETWORK}: token ${net.usdc} ("${d.name}" v${d.version}), facilitator ${facilitatorUrl}. Test money only.`);
}
const primaryPrice = (micro: number) => (customAsset ? { amount: String(micro), asset: USDC, extra: localDomain! } : formatUsd(micro));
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
const settlementsDoc = cluster && store ? new SyncedDoc(cluster, store, "settlements", settlements, (l, raw) => l.adopt(raw), (l) => l.dump()) : null;
async function settlementsMutate<R>(fn: (l: SettlementLog) => R | Promise<R>): Promise<R> { return settlementsDoc ? settlementsDoc.mutate(fn) : fn(settlements); }

// ---------- Audit ledger (hash-chained blocks + Merkle roots) ----------
// Every paid call becomes an entry; entries are sealed into blocks (every SEAL_EVERY entries or SEAL_SECONDS).
// Optional: ANCHOR_BLOCKS=on also writes each block's Merkle root into ReceiptLog on-chain.
const LEDGER_FILE = path.resolve("ledger.json");
const SEAL_EVERY = Number(process.env.SEAL_EVERY ?? 5);
const SEAL_SECONDS = Number(process.env.SEAL_SECONDS ?? 30);
const ANCHOR = (process.env.ANCHOR_BLOCKS ?? "off") === "on";
const ledger = Ledger.load((store ? await store.getDoc("ledger") : null) ?? (fs.existsSync(LEDGER_FILE) ? fs.readFileSync(LEDGER_FILE, "utf8") : null));
const saveLedger = () => { fs.writeFileSync(LEDGER_FILE, ledger.dump()); store?.putDoc("ledger", ledger.dump()).catch(dbErr("ledger")); };
// With a cluster the ledger and the settlement log are shared documents: every change is made on the newest copy, under a lock (src/cluster.ts).
const ledgerDoc = cluster && store ? new SyncedDoc(cluster, store, "ledger", ledger, (l, raw) => l.adopt(raw), (l) => l.dump(), (raw) => fs.writeFileSync(LEDGER_FILE, raw)) : null;
async function ledgerMutate<R>(fn: (l: Ledger) => R | Promise<R>): Promise<R> {
  if (ledgerDoc) return ledgerDoc.mutate(fn);
  const r = await fn(ledger); saveLedger(); return r;
}
function announceBlock(b: Block | null) {
  if (!b) return;
  hub.broadcast("block", { height: b.height, hash: b.hash, count: b.count, merkleRoot: b.merkleRoot });
  if (ANCHOR && !cluster) recordReceipt("0x0000000000000000000000000000000000000000", `ledger-block-${b.height}`, 0, `0x${b.merkleRoot}`); // with a cluster the leader anchors every block (anchorLoop)
}
async function sealNow() { announceBlock(await ledgerMutate((l) => l.seal(new Date().toISOString()))); }
// Add one entry (and seal when the batch is full) as a single safe step. Returns the entry id.
async function addLedgerEntry(e: Parameters<Ledger["add"]>[0]): Promise<number> {
  const r = await ledgerMutate((l) => { const x = l.add(e); return { id: x.id, block: l.pending.length >= SEAL_EVERY ? l.seal(new Date().toISOString()) : null }; });
  announceBlock(r.block);
  return r.id;
}
setInterval(() => { if (runsJobs() && ledger.pending.length) sealNow().catch(dbErr("seal")); }, SEAL_SECONDS * 1000).unref();
// With a cluster the leader writes each sealed block's Merkle root to the ReceiptLog contract exactly once, in order (a server that is not the leader never sends
// chain transactions, so two servers cannot fight over the seller wallet's nonce). Finished heights are stored in the database. Anyone can check them with `npm run verify:anchors`.
const ANCHORS_KEY = "anchors-v1";
async function anchorLoop() {
  if (!(ANCHOR && cluster && store && receiptsEnabled) || !runsJobs()) return;
  const raw = await store.getDoc(ANCHORS_KEY);
  const done: Record<string, string> = raw ? JSON.parse(raw) : {};
  for (const b of [...ledger.blocks]) {
    if (done[String(b.height)]) continue;
    const tx = await sendReceipt("0x0000000000000000000000000000000000000000", `ledger-block-${b.height}`, 0, `0x${b.merkleRoot}`);
    if (!tx) return;
    done[String(b.height)] = tx;
    await store.putDoc(ANCHORS_KEY, JSON.stringify(done));
  }
}
setInterval(() => { anchorLoop().catch((e) => console.warn("[anchor] failed, will retry:", (e as Error).message)); }, 20_000).unref();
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
  settlementsMutate((l) => l.add(st)).catch(dbErr("settlements"));
  if (store) {
    let routePath = ""; try { routePath = new URL(st.route).pathname; } catch { routePath = st.route.startsWith("/") ? st.route : ""; }
    store.attachTransaction(st.transaction, st.network, st.payer, routePath, tokenFor(st.network, { id: NETWORK, usdc: USDC }, sol?.cfg.usdcMint)).catch(dbErr("attachTransaction"));
  }
  hub.broadcast("settled", st);
});


const local31338Paywall = {
  supports: (req: any) => req.network === "eip155:31338",
  generateHtml: (req: any, paymentRequired: any, config: any) => {
    const html = evmPaywall.generateHtml(req, paymentRequired, config);
    const chain = '{id:31338,name:"Paywave Hardhat",nativeCurrency:{name:"Ether",symbol:"ETH",decimals:18},rpcUrls:{default:{http:["http://127.0.0.1:8548"]}}}';
    let patched = html.replace(
      "l=Object.values(zh).find(f=>f.id===c)",
      `l=Object.values(zh).find(f=>f.id===c)||(c===31338?${chain}:void 0)`
    );
    patched = patched.replace(
      "k=Object.values(zh).find(W=>W.id===_)",
      `k=Object.values(zh).find(W=>W.id===_)||(_===31338?${chain}:void 0)`
    );
    if (!patched.includes("k=Object.values(zh).find(W=>W.id===_)||(_===31338?")) {
      throw new Error("Paywave: second EVM chain lookup patch failed");
    }
    return patched;
  },
};

const browserPaywall = createPaywall()
  .withNetwork(local31338Paywall)
  .withNetwork(evmPaywall)
  .build();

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
  return paymentMiddleware(routes, resourceServer, { appName: "Paywave", testnet: true }, browserPaywall) as RequestHandler;
}

const paywall: RequestHandler | null = DEMO_MODE ? null : buildMiddleware();

const app = express();
app.get("/cluster", (_req, res) => res.json({ enabled: !!cluster, node: cluster?.nodeId ?? null, leader: runsJobs(), database: !!store, anchoring: ANCHOR && !!cluster && receiptsEnabled }));
app.set("trust proxy", 1);
// Rolling request statistics for /status.json (error rate and latency of the last minutes). Counts only; nothing about who called.
const reqStats = new RequestStats(2000);
app.use((_req, res, next) => { const t0 = Date.now(); res.on("finish", () => reqStats.record(res.statusCode, Date.now() - t0)); next(); });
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
    "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Receipt-Commitment, X-Receipt-Nonce, X-Paywave-Binding",
  });
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Rate limit the free API routes (60 requests per minute per IP). Paid routes pay their own way.
const limiter = makeLimiter("free", 60, 60_000);
const FREE = ["/refunds", "/ledger", "/price", "/marketplace", "/metrics", "/disputes", "/auth", "/provider", "/admin", "/verify-tx", "/leaderboard", "/receipts", "/verify", "/stats", "/settlements", "/status", "/status.json", "/feedback", "/trust"];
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
app.get("/health", (_req, res) => res.json({ ok: true, uptimeSec: Math.round(process.uptime()) })); // liveness only; /status.json has the detail
app.use(express.json({ limit: "200kb" }));
// ---- Several servers: keep the shared documents fresh, and let only one server at a time change the registry (docs/MULTI-SERVER.md) ----
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let lastSync = 0, syncing: Promise<void> | null = null;
async function refreshLog() { if (store && cluster && logCache) logCache = await store.recentPayments(5000); }
function syncShared(): Promise<void> {
  if (!cluster) return Promise.resolve();
  if (syncing) return syncing;
  if (Date.now() - lastSync < 1000) return Promise.resolve();
  syncing = (async () => {
    try { await Promise.all([ledgerDoc?.refresh(), registryDoc?.refresh(), settlementsDoc?.refresh(), refreshLog()]); }
    catch (e) { dbErr("sync")(e); }
    finally { lastSync = Date.now(); syncing = null; }
  })();
  return syncing;
}
app.use(async (_req, _res, next) => { if (cluster) await Promise.race([syncShared(), sleepMs(300)]); next(); }); // never makes a request wait long: a slightly old copy is fine for reading
const REGISTRY_PREFIXES = ["/auth/", "/provider/", "/admin/", "/disputes"];
app.use((req, res, next) => {
  if (!registryDoc) return next();
  const changes = (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") || req.path === "/auth/verify-email";
  if (!changes || !REGISTRY_PREFIXES.some((p) => req.path.startsWith(p))) return next();
  registryDoc.hold(async (save) => {
    holdSave = save;
    try { await new Promise<void>((done) => { res.once("finish", done); res.once("close", done); next(); }); }
    finally { holdSave = null; }
  }).catch((e) => { if (!res.headersSent) res.status(503).json({ error: "The server is busy. Please try again." }); else dbErr("registry")(e); });
});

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
app.post("/ledger/seal", async (_req, res) => {
  if (process.env.DEMO_MODE !== "on") return res.status(403).json({ error: "Set DEMO_MODE=on to allow manual sealing" });
  await sealNow().catch(dbErr("seal"));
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
function paymentNetworkOf(sig: string): string | null { try { const j = JSON.parse(Buffer.from(sig, "base64").toString("utf8")); const n = j?.accepted?.network ?? j?.network; return typeof n === "string" ? n : null; } catch { return null; } }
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
  if (!cluster) recordReceipt(buyer, route, micro, c.commitment); // optional per-call on-chain receipt (with a cluster the leader anchors block roots instead, see docs/MULTI-SERVER.md)
  addLedgerEntry({ time, route, priceMicro: micro, buyer, commitment: c.commitment, tier: tierName }).catch(dbErr("ledger entry"));
  if (apiId) registryMutate((r) => r.recordUsage(apiId, micro)).catch(dbErr("registry usage"));
  // Idempotency key = hash of the signed payment itself, so a replayed or retried request is never counted twice.
  const idemKey = createHash("sha256").update(req.header("payment-signature") ?? `${time}|${buyer}|${route}|${c.commitment}`).digest("hex");
  store?.recordPayment({ idemKey, apiId: apiId ?? null, route, buyer, providerWallet: wallet, amountMicro: micro, token: USDC, network: NETWORK, tier: tierName }).catch(dbErr("recordPayment"));
  res.set("X-Receipt-Commitment", c.commitment);
  res.set("X-Receipt-Nonce", c.nonce);
  // Signed delivery binding (src/binding.ts): ties payer + request + exact answer + amount + this payment together, so the buyer can prove it later.
  const paymentSig = req.header("payment-signature");
  if (paymentSig) {
    try { res.set("X-Paywave-Binding", encodeBinding(makeBinding(deliverySigner, { buyer, method: req.method, pathAndQuery: req.originalUrl, route, body, commitment: c.commitment, amountMicro: micro, paymentSignature: paymentSig, network: paymentNetworkOf(paymentSig) ?? NETWORK, apiId: apiId ?? null }))); }
    catch (e) { console.warn("binding not created:", (e as Error).message); } // never block a paid delivery because of the extra proof
  }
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
const publicClient = createPublicClient({ chain: (net.local || net.customAsset) ? defineChain({ id: net.chainId, name: net.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [process.env.RPC_URL || net.rpcDefault] } } }) : net.production ? base : baseSepolia, transport: http(process.env.RPC_URL || net.rpcDefault) });
// ---------- Accounts, providers, marketplace and gateway ----------
// Providers register an API; Paywave proxies paid calls to it and the USDC goes straight to the provider's wallet
// (the platform never holds customer funds). Details: docs/PROVIDERS.md. Storage: registry.json (PostgreSQL schema in database/schema.sql).
const REGISTRY_FILE = path.resolve("registry.json");
const registry = Registry.load((store ? await store.getDoc("registry") : null) ?? (fs.existsSync(REGISTRY_FILE) ? fs.readFileSync(REGISTRY_FILE, "utf8") : null));
const registryDoc = cluster && store ? new SyncedDoc(cluster, store, "registry", registry, (r, raw) => r.adopt(raw), (r) => r.dump(), (raw) => fs.writeFileSync(REGISTRY_FILE, raw)) : null;
// With a cluster, handlers that change the registry run inside registryDoc.hold() (see the middleware below), which gives them a save() that is safe across servers.
let holdSave: (() => void) | null = null;
const saveRegistry = () => {
  if (holdSave) return holdSave();
  fs.writeFileSync(REGISTRY_FILE, registry.dump());
  if (registryDoc) console.error("[cluster] the registry was saved outside a locked request; another server's change may be overwritten");
  store?.putDoc("registry", registry.dump()).catch(dbErr("registry"));
};
async function registryMutate<R>(fn: (r: Registry) => R | Promise<R>): Promise<R> {
  if (registryDoc) return registryDoc.mutate(fn);
  const out = await fn(registry); saveRegistry(); return out;
}
if (cluster) setInterval(() => { void syncShared(); }, 1500).unref(); // keep the shared copies fresh even when no request arrives
const mailCfg = { webhookUrl: process.env.MAIL_WEBHOOK_URL, token: process.env.MAIL_WEBHOOK_TOKEN, from: process.env.MAIL_FROM };
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ALLOW_HTTP_PROVIDERS = process.env.ALLOW_HTTP_PROVIDERS === "on" && !PRODUCTION; // local testing only
const SHOW_EMAIL_TOKENS = process.env.SHOW_EMAIL_TOKENS === "on" && !PRODUCTION; // dev: return the verification token instead of emailing it
// EMAIL_VERIFY=off: new accounts are verified at once (for a demo with no email service). Anyone can then sign up with any address, so leave it on for a real launch.
const EMAIL_VERIFY = process.env.EMAIL_VERIFY !== "off";
// AUTH_GATE=on: the dashboard pages (HTML only) redirect to the sign-in page until you sign in. APIs and paid routes stay open for agents.
const AUTH_GATE = process.env.AUTH_GATE === "on";
if (!EMAIL_VERIFY) console.warn("EMAIL_VERIFY=off: new accounts are verified without an email check.");
let SESSION_SECRET = process.env.SESSION_SECRET ?? "";
if (!SESSION_SECRET) {
  if (PRODUCTION) throw new Error("Set SESSION_SECRET (a long random string) in production");
  SESSION_SECRET = newToken(32);
  console.warn("SESSION_SECRET not set: using a random one (sessions end when the server restarts).");
}
const netDeps: Deps = { lookup: async (h) => (await dns.lookup(h, { all: true })).map((a) => a.address), fetch };

const loginLimiter = makeLimiter("login", 5, 60_000, true); // fail closed if Redis is down
const registerLimiter = makeLimiter("register", 5, 3_600_000, true);
const forgotLimiter = makeLimiter("forgot", 5, 3_600_000, true);
const resetLimiter = makeLimiter("reset", 10, 600_000, true);
const apiRegLimiter = makeLimiter("apireg", 5, 3_600_000);
const adminLimiter = makeLimiter("admin", 60, 60_000);

function cookieOf(req: express.Request, name: string): string | undefined {
  for (const part of (req.header("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
}
// A session made before the account's last password reset (sessionsFrom) no longer counts.
const sessionOf = (req: express.Request): Session | null => {
  const s = readSession(cookieOf(req, "pw_session"), SESSION_SECRET, Date.now());
  if (!s) return null;
  const from = registry.users.find((x) => x.id === s.sub)?.sessionsFrom;
  return from && s.exp - SESSION_TTL_MS < from ? null : s;
};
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

const startSession = (res: express.Response, u: { id: string; role: Session["role"] }) => res.set("Set-Cookie", `pw_session=${makeSession({ sub: u.id, role: u.role }, SESSION_SECRET, Date.now())}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800${PRODUCTION ? "; Secure" : ""}`);
app.get("/auth/config", (_req, res) => res.json({ gate: AUTH_GATE, emailVerify: EMAIL_VERIFY, emailService: !!process.env.MAIL_WEBHOOK_URL, canReset: true, roles: ["buyer", "provider"] }));
app.post("/auth/register", jsonOnly, async (req, res) => {
  if (!(await registerLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many sign-ups from this address. Try later." });
  const { email, password, role } = req.body ?? {};
  const r = registry.register(String(email ?? ""), String(password ?? ""), role === "buyer" ? "buyer" : "provider", ADMIN_EMAIL);
  if (!r.ok) return res.status(400).json({ error: r.error });
  if (!EMAIL_VERIFY) { registry.verifyEmail(r.value.emailToken); saveRegistry(); startSession(res, r.value.user); return res.status(201).json({ ok: true, verified: true, role: r.value.user.role, email: r.value.user.email, message: "Account created. You are signed in." }); }
  saveRegistry();
  const link = `/auth/verify-email?token=${r.value.emailToken}`;
  const origin = process.env.PUBLIC_URL ?? `${req.protocol}://${req.get("host")}`;
  sendMail(mailCfg, r.value.user.email, "Verify your Paywave account", `Open this link to verify your email:\n${origin}${link}\n\nIf you did not sign up, ignore this message.`).then((m) => { if (!m.ok && process.env.MAIL_WEBHOOK_URL) console.error(`[email] send failed: ${m.error}`); });
  console.log(`[email] verification link for ${r.value.user.email}: ${link}  (connect an email service to send this automatically)`);
  res.status(201).json({ ok: true, verified: false, message: "Account created. Check your email to verify it.", ...(SHOW_EMAIL_TOKENS ? { devVerifyLink: link } : {}) });
});
app.get("/auth/verify-email", (req, res) => {
  const r = registry.verifyEmail(String(req.query.token ?? ""));
  if (r.ok) saveRegistry();
  res.status(r.ok ? 200 : 400).type("html").send(r.ok ? "<p>Email verified. You can now <a href=\"login.html\">sign in</a>.</p>" : "<p>That link is invalid or already used.</p>");
});
app.post("/auth/login", jsonOnly, async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!(await loginLimiter.allow(`${ipKey(req)}|${String(email ?? "").toLowerCase()}`, Date.now()))) return res.status(429).json({ error: "Too many login attempts. Wait a minute." });
  const r = registry.login(String(email ?? ""), String(password ?? ""));
  if (!r.ok) { saveRegistry(); return res.status(401).json({ error: r.error }); }
  startSession(res, r.value);
  res.json({ ok: true, role: r.value.role, email: r.value.email });
});
// Send the verification link again. The answer is always the same, so it cannot be used to find out who has an account.
app.post("/auth/resend", jsonOnly, async (req, res) => {
  if (!(await registerLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many requests. Try later." });
  const u = registry.users.find((x) => x.email === String(req.body?.email ?? "").trim().toLowerCase());
  if (u && !u.emailVerified && u.emailToken) {
    const link = `/auth/verify-email?token=${u.emailToken}`, origin = process.env.PUBLIC_URL ?? `${req.protocol}://${req.get("host")}`;
    sendMail(mailCfg, u.email, "Verify your Paywave account", `Open this link to verify your email:\n${origin}${link}\n\nIf you did not sign up, ignore this message.`).catch(() => {});
    console.log(`[email] verification link for ${u.email}: ${link}`);
    return res.json({ ok: true, message: "If that account needs verifying, a new link was sent.", ...(SHOW_EMAIL_TOKENS ? { devVerifyLink: link } : {}) });
  }
  res.json({ ok: true, message: "If that account needs verifying, a new link was sent." });
});
// Forgot password. The answer to /auth/forgot is always the same, so it cannot be used to find out who has an account.
const FORGOT_MSG = "If an account exists for that email, a reset link has been sent. It works once, for 30 minutes.";
app.post("/auth/forgot", jsonOnly, async (req, res) => {
  if (!(await forgotLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many requests. Try again in an hour." });
  const email = String(req.body?.email ?? "");
  if (email.length > 254) return res.json({ ok: true, message: FORGOT_MSG });
  const r = registry.requestReset(email);
  if (r.ok && r.value) {
    saveRegistry();
    const origin = resetOrigin(process.env, `${req.protocol}://${req.get("host")}`, PRODUCTION);
    if (!origin) console.error("[email] password reset not sent: set PUBLIC_URL (or deploy on Railway) so the link points at your site");
    else {
      const link = origin + resetLinkPath(r.value.token), minutes = RESET_TTL_MS / 60_000;
      sendMail(mailCfg, r.value.user.email, "Reset your Paywave password", resetMailText(link, minutes)).then((m) => { if (!m.ok && process.env.MAIL_WEBHOOK_URL) console.error(`[email] reset mail failed: ${m.error}`); });
      // Without an email service the operator is the only way to hand the link over: it is printed here, once, for the owner of this server.
      if (!process.env.MAIL_WEBHOOK_URL) console.log(`[email] password reset link for ${r.value.user.email}: ${link}  (connect an email service to send this automatically)`);
      if (SHOW_EMAIL_TOKENS) return res.json({ ok: true, message: FORGOT_MSG, devResetLink: resetLinkPath(r.value.token) });
    }
  }
  res.json({ ok: true, message: FORGOT_MSG });
});
// The reset page asks first, so an old link shows "expired" at once instead of after the person types a password.
app.post("/auth/reset-check", jsonOnly, async (req, res) => {
  if (!(await resetLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many attempts. Wait a few minutes." });
  res.json({ ok: registry.checkResetToken(String(req.body?.token ?? "")) });
});
app.post("/auth/reset", jsonOnly, async (req, res) => {
  if (!(await resetLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many attempts. Wait a few minutes." });
  const r = registry.resetPassword(String(req.body?.token ?? ""), String(req.body?.password ?? ""));
  if (!r.ok) return res.status(400).json({ error: r.error });
  saveRegistry();
  sendMail(mailCfg, r.value.email, "Your Paywave password was changed", resetDoneMailText()).catch(() => {});
  res.set("Set-Cookie", `pw_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${PRODUCTION ? "; Secure" : ""}`); // sign out here too; sign in with the new password
  res.json({ ok: true, message: "Password changed. Sign in with your new password." });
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
// ---------- Independent on-chain audit + provider trust (docs/TRUST-AND-PROOF.md) ----------
// The facilitator reports each settlement. Here the leader re-reads the chain for it and checks token, recipient and amount itself.
const auditor = new Auditor();
const auditRpcs = new Map<string, ReturnType<typeof makeRpc>>();
const auditRpc = (netId: string) => {
  if (!auditRpcs.has(netId)) {
    let rpcUrl: string;
    if (netId === NETWORK) {
      rpcUrl = process.env.RPC_URL || net.rpcDefault;
    } else {
      const n = EXTRA_EVM[netId];
      if (!n) throw new Error(`Unsupported audit network: ${netId}`);
      rpcUrl = rpcFor(n, process.env);
    }
    auditRpcs.set(netId, makeRpc(rpcUrl));
  }
  return auditRpcs.get(netId)!;
};
function auditDepsFor(netId: string): AuditDeps | null {
  const c = evmClientFor(netId); if (!c) return null;
  return {
    receiptFor: (tx) => fetchReceipt(auditRpc(netId), tx), token: c.token, sellerWallet: payTo as string,
    providerWallet: (id) => registry.published().find((a) => a.id === id)?.wallet ?? null,
    expectedMicro: (st) => {
      const rp = auditRoutePath(st.route), t = Date.parse(st.time), who = st.payer.toLowerCase();
      const hit = [...readLog()].reverse().find((p) => p.route === rp && p.buyer.toLowerCase() === who && Date.parse(p.time) <= t + 5000 && t - Date.parse(p.time) < 600_000);
      return hit ? hit.priceMicro : 1;
    },
  };
}
async function runAudit() {
  const byNet = new Map<string, ReturnType<typeof settlements.recent>>();
  for (const st of settlements.recent(100)) { if (!st.network.startsWith("eip155:")) continue; byNet.set(st.network, [...(byNet.get(st.network) ?? []), st]); }
  for (const [netId, list] of byNet) { const d = auditDepsFor(netId); if (d) await auditor.run(list.reverse(), d); }
}
if (process.env.ONCHAIN_AUDIT !== "off") setInterval(() => { if (runsJobs()) runAudit().catch(dbErr("onchain audit")); }, Number(process.env.AUDIT_SECONDS ?? 60) * 1000).unref();
app.get("/settlements/verification", (_req, res) => res.json({ summary: auditor.summary(), health: auditor.health(), rows: auditor.all().slice(0, 50) }));

// Provider trust: delivery-anchored and Sybil-resistant (src/provider-trust.ts). Built only from Paywave's own payment log, disputes and health checks.
let trustCache: { at: number; body: any } | null = null;
app.get("/trust", async (_req, res) => {
  if (!trustCache || Date.now() - trustCache.at > 30_000) {
    const apis = registry.published();
    const ids = new Set(apis.map((a) => a.id));
    const pays: TrustPayment[] = readLog().filter((p) => p.route.startsWith("/gw/") && ids.has(p.route.slice(4))).map((p) => ({ time: p.time, apiId: p.route.slice(4), buyer: p.buyer, amountMicro: p.priceMicro }));
    const disp = (await loadDisputes()).items.filter((d) => d.apiId && ids.has(d.apiId)).map((d) => ({ apiId: d.apiId as string, payer: d.payer, time: d.time, status: d.status }));
    const scores = rankTrust(computeTrust(pays, disp, apis.map((a) => ({ id: a.id, wallet: a.wallet, healthOk: a.lastHealth ? a.lastHealth.ok : null }))));
    const names = new Map(apis.map((a) => [a.id, a.name]));
    trustCache = { at: Date.now(), body: { generatedAt: new Date().toISOString(), disputes: disputeStats(disp), providers: scores.map((x) => ({ ...x, name: names.get(x.apiId) ?? x.apiId })) } };
  }
  res.json(trustCache.body);
});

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
    mw = paymentMiddleware(routes, resourceServer, { appName: "Paywave", testnet: true }, browserPaywall) as RequestHandler;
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
  const results: { id: string; ok: boolean; challengeOk: boolean }[] = [];
  for (const a of registry.published()) {
    const h = await safeGet(a.endpoint, netDeps, { allowHttp: ALLOW_HTTP_PROVIDERS, timeoutMs: 5000, maxBytes: 4096 });
    const c = await safeGet(safeChallengeUrl(a), netDeps, { allowHttp: ALLOW_HTTP_PROVIDERS, maxBytes: 2048, timeoutMs: 5000 });
    results.push({ id: a.id, ok: h.ok, challengeOk: c.ok && c.body.toString("utf8").trim() === a.challenge });
  }
  // The network checks above take a while, so the results are applied to the newest registry in one short locked step.
  await registryMutate((r) => {
    for (const x of results) {
      const a = r.apis.find((y) => y.id === x.id); if (!a) continue;
      a.lastHealth = { ok: x.ok, at: new Date().toISOString() };
      if (!x.challengeOk) r.suspendApi("system", a.id, true);
    }
  });
}
if (process.env.PROVIDER_CHECKS !== "off") setInterval(() => { if (runsJobs()) providerChecks().catch(() => {}); }, Number(process.env.PROVIDER_CHECK_MINUTES ?? 30) * 60_000).unref();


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
if (store) setInterval(() => { if (runsJobs()) reconcile(store!, checkOnChain).catch(dbErr("reconcile")); }, Number(process.env.RECONCILE_SECONDS ?? 60) * 1000).unref();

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

// ---------- Status page, alerts and tester feedback (docs/MONITORING.md, docs/USER-TESTING.md) ----------
async function runChecks(): Promise<Check[]> {
  const snap = await snapshot();
  const al = alerts(snap);
  const checks: Check[] = [
    { name: "server", state: "ok", detail: `up ${snap.uptimeSec}s`, critical: true },
    store ? await timed("database", async () => { await store!.getDoc("status-ping"); return true; }, { critical: true, downDetail: "database not answering" }) : { name: "database", state: "off", detail: "file storage" },
    await timed("chain", async () => { await publicClient.getBlockNumber(); return true; }, { downDetail: "chain RPC not answering" }),
    process.env.FACILITATOR_AUTH === "cdp" ? { name: "facilitator", state: "off", detail: "managed" } as Check
      : await timed("facilitator", async () => (await fetch(facilitatorUrl.replace(/\/$/, "") + "/supported", { signal: AbortSignal.timeout(3500) })).ok, { downDetail: "facilitator not answering" }),
    { name: "ledger", state: snap.ledgerValid ? "ok" : "down", detail: snap.ledgerValid ? `${snap.ledgerBlocks} blocks verify` : "hash chain broken", critical: true },
    { name: "payments", state: al.length ? "degraded" : "ok", detail: al.length ? al.map((a) => a.message).join(" ").slice(0, 160) : "no stuck or failed payments" },
  ];
  { const h = auditor.health(); checks.push({ name: "settlements", state: h.state, detail: h.detail }); }
  if (cluster) checks.push({ name: "cluster", state: "ok", detail: cluster.isLeader ? "this server is the leader" : "this server is a follower" });
  return checks;
}
let statusCache: { at: number; body: any } | null = null;
app.get("/status.json", async (_req, res) => {
  if (!statusCache || Date.now() - statusCache.at > 10_000) {
    const checks = await runChecks().catch(() => [{ name: "server", state: "down", detail: "status check failed", critical: true } as Check]);
    statusCache = { at: Date.now(), body: { status: overall(checks), checkedAt: new Date().toISOString(), network: net.name, checks, requests: reqStats.snapshot(), features: assistantContext().features } };
  }
  res.set("Cache-Control", "no-store").json(statusCache.body);
});
app.get("/status", (_req, res) => res.sendFile(path.resolve("public", "status.html")));

// Alerts to a webhook (Slack, Discord or any JSON endpoint). Off unless ALERT_WEBHOOK_URL is set. Only the leader checks; no e-mail is sent anywhere.
if (process.env.ALERT_WEBHOOK_URL) {
  const notifier = new AlertNotifier(webhookSender(process.env.ALERT_WEBHOOK_URL), { failAfter: Number(process.env.ALERT_FAIL_AFTER ?? 2) });
  setInterval(() => { if (runsJobs()) runChecks().then((c) => notifier.observe(c)).catch(() => {}); }, Number(process.env.ALERT_INTERVAL_SECONDS ?? 60) * 1000).unref();
  console.log("Alerts: webhook on (checks every", Number(process.env.ALERT_INTERVAL_SECONDS ?? 60), "s)");
}

const FEEDBACK_KEY = "feedback-v1", FEEDBACK_FILE = path.resolve(process.env.FEEDBACK_FILE ?? "feedback.json");
const feedbackLimiter = makeLimiter("feedback", 5, 3_600_000);
async function loadFeedback(): Promise<FeedbackItem[]> {
  try {
    const raw = store ? await store.getDoc(FEEDBACK_KEY) : fs.existsSync(FEEDBACK_FILE) ? fs.readFileSync(FEEDBACK_FILE, "utf8") : null;
    const d = raw ? JSON.parse(raw) : [];
    return Array.isArray(d) ? d : [];
  } catch { return []; }
}
async function saveFeedback(list: FeedbackItem[]): Promise<void> {
  if (store) await store.putDoc(FEEDBACK_KEY, JSON.stringify(list));
  else { fs.writeFileSync(FEEDBACK_FILE + ".tmp", JSON.stringify(list)); fs.renameSync(FEEDBACK_FILE + ".tmp", FEEDBACK_FILE); }
}
app.post("/feedback", async (req, res) => {
  if (!(await feedbackLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Thanks! You have sent several already. Try again in an hour." });
  const v = validateFeedback(req.body, randomBytes(8).toString("hex"));
  if (!v.ok) return res.status(400).json({ error: v.error });
  try {
    const add = async () => saveFeedback(addFeedback(await loadFeedback(), v.item));
    await (cluster ? cluster.withLock("feedback", add, { ttlMs: 10_000, waitMs: 8_000 }) : add());
    res.json({ ok: true, message: "Thank you! Your feedback was saved." });
  } catch { res.status(500).json({ error: "Could not save the feedback. Please try again." }); }
});
// Counts only, so the page can show "N testers so far". Comments are never public.
app.get("/feedback/summary", async (_req, res) => { const s = summarizeFeedback(await loadFeedback()); res.json({ responses: s.responses, testers: s.testers, avgRating: s.avgRating }); });
const bearerOk = (req: express.Request) => { // constant-time compare of the METRICS_TOKEN bearer
  const tok = process.env.METRICS_TOKEN, h = req.header("authorization") ?? "";
  if (!tok || !h.startsWith("Bearer ")) return false;
  const a = createHash("sha256").update(h.slice(7)).digest(), b = createHash("sha256").update(tok).digest();
  return timingSafeEqual(a, b);
};
// Paid-call log for the usage report. Wallet addresses are replaced by a short hash, so the report can count distinct wallets without publishing them.
app.get("/export/payments", (req, res) => {
  const s = sessionOf(req);
  const ok = bearerOk(req) || (s && (s.role === "admin" || s.role === "auditor"));
  if (!ok) return res.status(401).json({ error: "unauthorized" });
  res.json({ payments: readLog().map((p) => ({ time: p.time, route: p.route, priceMicro: p.priceMicro, tier: p.tier, buyer: "w_" + createHash("sha256").update(p.buyer.toLowerCase()).digest("hex").slice(0, 10) })) });
});
// Full export for the usage report: METRICS_TOKEN as a Bearer token, or an admin/auditor session.
app.get("/feedback/export", async (req, res) => {
  const s = sessionOf(req);
  const ok = bearerOk(req) || (s && (s.role === "admin" || s.role === "auditor"));
  if (!ok) return res.status(401).json({ error: "unauthorized" });
  const list = await loadFeedback();
  res.json({ summary: summarizeFeedback(list), feedback: list });
});

// ---------- Stats for the dashboard ----------


// ---------- Hosted public-to-public demo transfers (no Ubuntu dependency) ----------
const DEMO_TRANSFERS_KEY = "public-demo-transfers-v1";
type DemoTransfer = {
  id: string;
  sender: string;
  recipient: string;
  amountMicro: number;
  note: string;
  status: "completed";
  senderStatus: "paid";
  receiverStatus: "received";
  receiptId: string;
  simulated: true;
  createdAt: string;
};

const demoTransferLimiter = makeLimiter("public-demo-transfers", 10, 60_000);

async function mutateDemoTransfers<T>(fn: (items: DemoTransfer[]) => T): Promise<T> {
  if (!store) throw new Error("PostgreSQL is required for hosted demo transfers");
  const raw = await store.getDoc(DEMO_TRANSFERS_KEY);
  const doc: any = raw ? JSON.parse(raw) : { transfers: [] };
  if (!Array.isArray(doc.transfers)) throw new Error("Invalid demo-transfer storage");
  const result = fn(doc.transfers as DemoTransfer[]);
  await store.putDoc(DEMO_TRANSFERS_KEY, JSON.stringify(doc));
  return result;
}

function publicDemoTransfer(item: DemoTransfer) {
  return {
    id: item.id,
    sender: item.sender,
    recipient: item.recipient,
    amountUsd: (item.amountMicro / 1_000_000).toFixed(6),
    note: item.note,
    status: item.status,
    senderStatus: item.senderStatus,
    receiverStatus: item.receiverStatus,
    receiptId: item.receiptId,
    simulated: true,
    createdAt: item.createdAt
  };
}

function validDemoHandle(value: unknown): value is string {
  return typeof value === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(value);
}

// Public demo transfer: instantly records a simulated send/receive in Railway PostgreSQL.
// It never calls Ubuntu, Hardhat, a wallet, a facilitator, or a blockchain.
app.post("/demo-transfers", async (req, res) => {
  if (!DEMO_MODE) return res.status(404).json({ error: "Public demo transfers are disabled." });
  if (!store) return res.status(503).json({ error: "Demo transfer storage is unavailable." });
  if (!(await demoTransferLimiter.allow(ipKey(req), Date.now()))) {
    return res.status(429).json({ error: "Too many demo transfers. Try again later." });
  }

  const sender = String(req.body?.sender ?? "").trim();
  const recipient = String(req.body?.recipient ?? "").trim();
  const amount = Number(req.body?.amountUsd);
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";

  if (!validDemoHandle(sender) || !validDemoHandle(recipient)) {
    return res.status(400).json({ error: "Sender and receiver handles must be 3–32 characters (letters, numbers, dot, underscore or hyphen)." });
  }
  if (sender.toLowerCase() === recipient.toLowerCase()) {
    return res.status(400).json({ error: "Sender and receiver must be different." });
  }
  if (!Number.isFinite(amount) || amount < 0.001 || amount > 0.02) {
    return res.status(400).json({ error: "Demo amount must be between $0.001 and $0.02." });
  }
  if (note.length > 120 || /[\u0000-\u001f\u007f]/.test(note)) {
    return res.status(400).json({ error: "Note must be at most 120 characters." });
  }

  const amountMicro = Math.round(amount * 1_000_000);
  const id = newToken(12);
  const createdAt = new Date().toISOString();
  const item: DemoTransfer = {
    id, sender, recipient, amountMicro, note,
    status: "completed",
    senderStatus: "paid",
    receiverStatus: "received",
    receiptId: `PW-DEMO-${id.toUpperCase()}`,
    simulated: true,
    createdAt
  };

  try {
    await mutateDemoTransfers((items) => {
      items.push(item);
      if (items.length > 5000) items.splice(0, items.length - 5000);
    });
    return res.status(201).json({
      ok: true,
      message: "Demo payment sent and received successfully. No real money or blockchain was used.",
      transfer: publicDemoTransfer(item)
    });
  } catch (error) {
    console.error("[demo-transfers] Creation failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not save the demo transfer." });
  }
});

// Sender/receiver can look up a public demo receipt by transfer ID.
app.get("/demo-transfers/:id", async (req, res) => {
  if (!store) return res.status(503).json({ error: "Demo transfer storage is unavailable." });
  try {
    const item = await mutateDemoTransfers((items) => items.find((x) => x.id === req.params.id) ?? null);
    return item ? res.json({ transfer: publicDemoTransfer(item) }) : res.status(404).json({ error: "Demo transfer not found." });
  } catch (error) {
    console.error("[demo-transfers] Lookup failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not read the demo transfer." });
  }
});

// Sender history on Railway. This reads only Railway's own demo-transfer records.
app.get("/demo-sent", async (req, res) => {
  if (!store) return res.status(503).json({ error: "Demo transfer storage is unavailable." });
  const sender = String(req.query.handle ?? "").trim();
  if (!validDemoHandle(sender)) return res.status(400).json({ error: "Enter a valid sender handle." });
  try {
    const transfers = await mutateDemoTransfers((items) =>
      items.filter((x) => x.sender.toLowerCase() === sender.toLowerCase())
        .slice(-50).reverse().map(publicDemoTransfer)
    );
    return res.json({ ok: true, handle: sender, transfers, simulated: true });
  } catch (error) {
    console.error("[demo-sent] Lookup failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not load sent payment history." });
  }
});

// Receiver inbox on the public domain. Handles are demo identifiers, not verified accounts.
app.get("/demo-inbox", async (req, res) => {
  if (!store) return res.status(503).json({ error: "Demo transfer storage is unavailable." });
  const recipient = String(req.query.handle ?? "").trim();
  if (!validDemoHandle(recipient)) return res.status(400).json({ error: "Enter a valid receiver handle." });
  try {
    const transfers = await mutateDemoTransfers((items) =>
      items.filter((x) => x.recipient.toLowerCase() === recipient.toLowerCase())
        .slice(-50).reverse().map(publicDemoTransfer)
    );
    return res.json({ ok: true, handle: recipient, transfers, simulated: true });
  } catch (error) {
    console.error("[demo-inbox] Lookup failed:", (error as Error).message);
    return res.status(503).json({ error: "Could not load the receiver inbox." });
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
  const ledgerMicro = [...ledger.blocks.flatMap((b) => b.entries), ...ledger.pending].reduce((sum, e) => sum + e.priceMicro, 0);
  const cpList = chainPay ? await chainPay.recent(5000) : [];
  const cpSettled = cpList.filter((x) => x.status === "settled");
  const earnings = reconcileEarnings({
    logMicro: earnedMicro, ledgerMicro, verifiedMicro: store ? await store.revenueMicro() : null,
    chain: { settled: cpSettled.length, pending: cpList.filter((x) => x.status === "pending").length, failed: cpList.filter((x) => x.status === "failed").length, settledMicro: cpSettled.reduce((sum, x) => sum + x.amountMicro, 0) },
  });
  res.json({
    chainId: net.chainId, networkLocal: !!net.local, rpcUrl: net.local ? (process.env.LOCAL_RPC ?? net.rpcDefault) : net.rpcDefault,
    earnings,
    // The wallet panel and Pay Now must use the same chain. When ChainPay is on, that chain wins over the x402 network.
    walletNet: chainPayInfo ? { chainId: chainPayInfo.chainId, network: chainPayInfo.network, rpcUrl: chainPayRpcPublic || null, explorer: chainPayInfo.explorer, usdcAddress: chainPayInfo.token, local: chainPayInfo.chainId === 31338 } : null,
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


// Local direct Pay Now: queued and executed automatically on the local Hardhat network.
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
      status: "pending", localStatus: "queued",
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

// Local Ubuntu payment history. Reads only this Ubuntu instance's local request file.
app.get("/admin/local-payments", ...adminOnly("api:approve"), (_req, res) => {
  const file = path.resolve("data/railway-payment-requests.json");
  try {
    const requests = JSON.parse(fs.readFileSync(file, "utf8"));
    const payments = (Array.isArray(requests) ? requests : [])
      .filter((x: any) => x.source === "local")
      .slice(-50).reverse()
      .map((x: any) => ({
        id: x.id,
        path: x.path,
        amountMicro: x.amountMicro,
        amountUsd: x.amountUsd,
        status: x.localStatus || x.status,
        transactionHash: x.transactionHash || null,
        createdAt: x.createdAt,
        message: x.message || null
      }));
    return res.json({ ok: true, payments, network: "Ubuntu local chain 31338" });
  } catch {
    return res.json({ ok: true, payments: [], network: "Ubuntu local chain 31338" });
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

// ---------- Railway Pay Now on a real chain (test tokens only) ----------
// CHAIN_PAY=on plus: CHAIN_PAY_RPC, CHAIN_PAY_CHAIN_ID, CHAIN_PAY_TOKEN (test USDC), CHAIN_PAY_SENDER (public address).
// Private chain (the Railway "chain" service, internal URL only): CHAIN_PAY_MODE=unlocked, no key needed.
// Public testnet (Base Sepolia): CHAIN_PAY_MODE=key and CHAIN_PAY_PRIVATE_KEY of a THROWAWAY test wallet (Railway secret, never committed).
// Mainnet chain ids are refused. A payment is "paid" only after a successful receipt AND the receiver balance rising by the amount.
let chainPay: ChainPay | null = null;
let chainPayMode = "unlocked"; let chainPayAuto = false; let chainPayMM = false; let chainPayReceiver = ""; let chainPayRpcPublic = "";
let chainPayInfo: { chainId: number; network: string; token: string; sender: string; explorer: string } | null = null;
if (process.env.CHAIN_PAY === "on") {
  try {
    const mode = (["key", "metamask"].includes(String(process.env.CHAIN_PAY_MODE)) ? process.env.CHAIN_PAY_MODE : "unlocked") as "key" | "unlocked" | "metamask";
    const receiver = String(process.env.CHAIN_PAY_RECEIVER || process.env.SELLER_ADDRESS || "").toLowerCase();
    const chainId = Number(process.env.CHAIN_PAY_CHAIN_ID);
    const rpcUrl = String(process.env.CHAIN_PAY_RPC || "");
    const token = String(process.env.CHAIN_PAY_TOKEN || "");
    let sender = String(process.env.CHAIN_PAY_SENDER || "");
    if (!Number.isInteger(chainId) || !rpcUrl || !/^0x[0-9a-fA-F]{40}$/.test(token)) throw new Error("CHAIN_PAY_CHAIN_ID, CHAIN_PAY_RPC and CHAIN_PAY_TOKEN are required");
    checkChainAllowed(chainId, mode === "unlocked" ? "unlocked" : "key");
    const rpc = async (method: string, params: unknown[] = []) => {
      const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
      const j: any = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
    };
    let send: (to: string, data: string) => Promise<string>;
    if (mode === "metamask") {
      // MetaMask mode: the user's own wallet signs and sends the token transfer. This server holds NO key and only verifies on chain.
      if (!/^0x[0-9a-f]{40}$/.test(receiver)) throw new Error("CHAIN_PAY_RECEIVER (or SELLER_ADDRESS) is required in metamask mode");
      sender = "0x0000000000000000000000000000000000000001";
      send = async () => { throw new Error("metamask mode: the wallet sends the payment"); };
    } else if (mode === "key") {
      const pk = String(process.env.CHAIN_PAY_PRIVATE_KEY || "");
      if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new Error("CHAIN_PAY_PRIVATE_KEY (throwaway test wallet) is required in key mode");
      if (process.env.SELLER_ADDRESS && privateKeyToAccount(pk as `0x${string}`).address.toLowerCase() === process.env.SELLER_ADDRESS.toLowerCase()) throw new Error("CHAIN_PAY_PRIVATE_KEY must not be the payTo wallet");
      const account = privateKeyToAccount(pk as `0x${string}`); sender = account.address;
      const chainDef = defineChain({ id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
      const wallet = createWalletClient({ account, chain: chainDef, transport: http(rpcUrl) });
      send = (to, data) => wallet.sendTransaction({ to: to as `0x${string}`, data: data as `0x${string}` });
    } else {
      if (!/^0x[0-9a-fA-F]{40}$/.test(sender)) throw new Error("CHAIN_PAY_SENDER is required in unlocked mode");
      send = (to, data) => rpc("eth_sendTransaction", [{ from: sender, to, data, gas: "0x30000" }]);
    }
    const mmOn = mode === "metamask" || process.env.CHAIN_PAY_METAMASK === "on";
    if (mmOn && !/^0x[0-9a-f]{40}$/.test(receiver)) throw new Error("CHAIN_PAY_RECEIVER (or SELLER_ADDRESS) is required for MetaMask payments");
    if (mmOn && (process.env.CHAIN_PAY_PUBLIC_RPC || "") === "" && !PUBLIC_TESTNET_CHAIN_IDS.has(chainId)) console.warn("[chain-pay] MetaMask on a private chain needs CHAIN_PAY_PUBLIC_RPC that the user's browser can reach");
    chainPayAuto = mode !== "metamask"; chainPayMM = mmOn;
    const live = Number(BigInt(await rpc("eth_chainId")));
    if (live !== chainId) throw new Error(`RPC reports chain ${live}, expected ${chainId}`);
    const chain = makeRpcChain({ rpc, chainId, token, sender, send, timeoutMs: 90_000 });
    const storage = {
      async load() { try { const raw = store ? await store.getDoc("chain-payments-v1") : fs.existsSync("data/chain-payments.json") ? fs.readFileSync("data/chain-payments.json", "utf8") : null; const d = raw ? JSON.parse(raw) : { payments: [] }; return Array.isArray(d.payments) ? d : { payments: [] }; } catch { return { payments: [] }; } },
      async save(doc: { payments: ChainPayment[] }) { if (store) await store.putDoc("chain-payments-v1", JSON.stringify(doc)); else { fs.mkdirSync("data", { recursive: true }); fs.writeFileSync("data/chain-payments.json", JSON.stringify(doc)); } },
    };
    chainPay = new ChainPay(chain, storage, (p) => {
      const time = p.settledAt ?? new Date().toISOString();
      // Same audit trail as every API payment: Merkle ledger entry (needed for disputes and refunds) + settlement log. Once per tx hash.
      if (p.txHash) {
        const tx = p.txHash;
        ledgerMutate((l) => settlementsMutate((st) => {
          const rec = recordChainPayment(l, st, { ...p, txHash: tx }, time);
          return rec.duplicate ? null : l.pending.length >= SEAL_EVERY ? l.seal(new Date().toISOString()) : null;
        })).then(announceBlock).catch(dbErr("chain-pay ledger"));
      }

      if (store && p.txHash) {
        void (async () => {
          const saved = await store!.recordPayment({
            idemKey: `chain-pay:${p.key}`,
            apiId: null,
            route: "/chain-pay",
            buyer: p.sender,
            providerWallet: p.to,
            amountMicro: p.amountMicro,
            token: chainPayInfo!.token,
            network: `eip155:${p.chainId}`,
            tier: "normal"
          });

          const linked = await store!.attachTransaction(
            p.txHash!, `eip155:${p.chainId}`, p.sender,
            "/chain-pay", chainPayInfo!.token
          );

          if (!saved.duplicate && linked !== saved.id) {
            throw new Error("Could not link ChainPay transaction to its payment record");
          }

          await store!.markVerified(p.txHash!, true, {
            source: "chain-pay",
            method: p.method,
            chainId: p.chainId,
            sender: p.sender,
            receiver: p.to,
            amountMicro: p.amountMicro,
            block: p.block
          });

          await store!.setStatus(saved.id, "settled");
        })().catch(dbErr("ChainPay PostgreSQL settlement"));
      }

      appendLog({
        time, route: "/chain-pay",
        priceMicro: p.amountMicro, tier: "normal", buyer: p.sender
      });
      hub.broadcast("payment", {
        time, route: "/chain-pay",
        priceMicro: p.amountMicro, tier: "normal", buyer: p.sender
      });
    }, { minMicro: 1000, maxMicro: 20000, dailyCapMicro: Number(process.env.CHAIN_PAY_DAILY_CAP_MICRO || 100000) }, undefined,
      // With several servers only one may pay (or reconcile) at a time: the daily cap, the duplicate check and the wallet nonce must be exclusive across all of them.
      cluster ? (fn) => cluster!.withLock("chain-pay", fn, { ttlMs: 150_000, waitMs: 120_000 }) : undefined);
    const known: Record<number, { name: string; explorer: string }> = { 84532: { name: "Base Sepolia (test)", explorer: "https://sepolia.basescan.org" }, 11155111: { name: "Ethereum Sepolia (test)", explorer: "https://sepolia.etherscan.io" } };
    chainPayMode = mode; chainPayReceiver = receiver; chainPayRpcPublic = process.env.CHAIN_PAY_PUBLIC_RPC || ""; chainPayInfo = { chainId, network: known[chainId]?.name ?? `Private chain ${chainId}`, token, sender, explorer: process.env.CHAIN_PAY_EXPLORER || known[chainId]?.explorer || "" };
    if (runsJobs()) chainPay.reconcile().then((n) => n && console.log(`[chain-pay] reconciled ${n} pending payment(s)`)).catch(() => {});
    setInterval(() => { if (runsJobs()) chainPay?.reconcile().catch(() => {}); }, 60_000).unref(); // a payment whose confirmation was late is settled (or failed) here, never lost
    // Payments that settled before they were linked to the audit ledger are added now (idempotent: nothing is added twice).
    chainPay.recent(5000).then((all) => {
      if (!runsJobs()) return;
      return ledgerMutate((l) => settlementsMutate((st) => {
        const n = backfillChainPayments(l, st, all.filter((x) => x.txHash).map((x) => ({ ...x, txHash: x.txHash! })), new Date().toISOString());
        if (n) console.log(`[chain-pay] linked ${n} earlier payment(s) to the audit ledger`);
        return n && l.pending.length >= SEAL_EVERY ? l.seal(new Date().toISOString()) : null;
      })).then(announceBlock);
    }).catch(() => {});
    console.log(`[chain-pay] on: ${chainPayInfo.network}, sender ${sender}, mode ${mode}`);
  } catch (e) { console.error("[chain-pay] disabled:", (e as Error).message); chainPay = null; }
}
// ---------- AI assistant (Groq / Gemini free keys or Anthropic; the key stays on the server) ----------
// Which AI services to use, in order. The first answers; the next ones are used only if it fails (rate limit, error, timeout).
//   AI_PROVIDERS=groq,gemini   exactly this list and order
//   AI_PROVIDER=groq           this one first, then any other provider that has a key
//   (neither set)              Groq, then Gemini, then Anthropic, whichever have keys
const aiProviders = ((): ProviderCfg[] => {
  const keys: Record<string, string | undefined> = { groq: process.env.GROQ_API_KEY, gemini: process.env.GEMINI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY };
  const asList = (v?: string) => (v || "").toLowerCase().split(",").map((x) => x.trim()).filter((x) => x in keys);
  const exact = asList(process.env.AI_PROVIDERS);
  const order = (exact.length ? exact : [...asList(process.env.AI_PROVIDER), "groq", "gemini", "anthropic"]).filter((p, i, all) => all.indexOf(p) === i && !!keys[p]);
  return order.map((p, i) => ({ provider: p as ProviderCfg["provider"], apiKey: keys[p]!, model: process.env[p.toUpperCase() + "_MODEL"] || (i === 0 ? process.env.AI_MODEL : "") || undefined }));
})();
const assistant = new Assistant({
  providers: aiProviders,
  dailyCalls: Number(process.env.ASSISTANT_DAILY_CALLS) || undefined,
  imageUrl: process.env.IMAGE_API_URL, imageKey: process.env.IMAGE_API_KEY, imageModel: process.env.IMAGE_MODEL,
});
const assistantLimiter = makeLimiter("assistant", 10, 60_000);
function assistantContext() {
  const c = chainPayInfo ? { network: String(chainPayInfo.network), chainId: Number(chainPayInfo.chainId), local: Number(chainPayInfo.chainId) === 31338 } : { network: String(net.name), chainId: undefined, local: false };
  return { ...c, features: { anchorBlocks: ANCHOR, onchainReceipts: !!receiptsEnabled, chainPay: !!chainPay, signedReceipts: process.env.SIGNED_RECEIPTS === "on", database: !!store, cluster: !!cluster } };
}
const assistantRoute = (fn: (body: any) => Promise<unknown>): RequestHandler => async (req, res) => {
  if (!(await assistantLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
  try { return res.json(await fn(req.body ?? {})); }
  catch (e) { if (e instanceof AssistantError) return res.status(e.status).json({ error: e.message }); console.error("[assistant]", (e as Error).message); return res.status(500).json({ error: "The assistant had a problem. Try again." }); }
};
app.get("/assistant/config", (_req, res) => res.json(assistant.config()));
app.post("/assistant/chat", jsonOnly, assistantRoute((b) => assistant.chat(b.messages, assistantContext())));
app.post("/assistant/illustrate", jsonOnly, assistantRoute((b) => assistant.illustrate(b.prompt)));
app.post("/assistant/image", jsonOnly, assistantRoute((b) => assistant.image(b.prompt)));

const chainPayLimiter = makeLimiter("chain-pay", 5, 60_000);
const chainVerifyLimiter = makeLimiter("chain-verify", 30, 60_000); // read-only re-check, separate so it can never block payments
const ledgerLink = (p: ChainPayment) => {
  if (p.status !== "settled" || !p.txHash) return null;
  const r = chainReceipt({ ...p, txHash: p.txHash });
  const e = findByCommitment(ledger, r.commitment);
  return { entryId: e ? e.id : null, commitment: r.commitment, nonce: r.nonce, body: r.body, sealed: !!(e && ledger.proofFor(e.id)) };
};
const publicChainPay = (p: ChainPayment) => ({ method: p.method, ledger: ledgerLink(p), id: p.id, status: p.status, to: p.to, sender: p.sender, amountUsd: (p.amountMicro / 1e6).toFixed(6), txHash: p.txHash, block: p.block, chainId: p.chainId, error: p.error, createdAt: p.createdAt, settledAt: p.settledAt, explorerUrl: p.txHash && chainPayInfo?.explorer ? `${chainPayInfo.explorer}/tx/${p.txHash}` : null });

app.get("/chain-pay/config", async (_req, res) => {
  if (!chainPay || !chainPayInfo) return res.json({ enabled: false });
  let balanceUsd: string | null = null;
  if (chainPayAuto) { try { balanceUsd = (Number(await (chainPay as any).chain.balanceOf(chainPayInfo.sender)) / 1e6).toFixed(6); } catch {} }
  const methods = { metamask: chainPayMM ? { chainIdHex: "0x" + chainPayInfo.chainId.toString(16), token: chainPayInfo.token, receiver: chainPayReceiver, rpcUrl: chainPayRpcPublic, explorer: chainPayInfo.explorer } : null,
                    auto: chainPayAuto ? { sender: chainPayInfo.sender, senderBalanceUsd: balanceUsd } : null };
  res.json({ enabled: true, network: chainPayInfo.network, chainId: chainPayInfo.chainId, minUsd: 0.001, maxUsd: 0.02, testTokensOnly: true, defaultMethod: chainPayMM ? "metamask" : "auto", ...methods });
});
app.get("/chain-pay", async (_req, res) => {
  if (!chainPay) return res.status(404).json({ error: "Chain payments are not enabled." });
  res.json({ payments: (await chainPay.recent(20)).map(publicChainPay) });
});
app.get("/chain-pay/:id", async (req, res) => {
  if (!chainPay) return res.status(404).json({ error: "Chain payments are not enabled." });
  const p = await chainPay.get(String(req.params.id));
  return p ? res.json({ payment: publicChainPay(p) }) : res.status(404).json({ error: "Payment not found." });
});
app.get("/chain-pay/:id/verify", async (req, res) => {
  if (!chainPay) return res.status(404).json({ error: "Chain payments are not enabled." });
  if (!(await chainVerifyLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
  try { return res.json(await chainPay.verifyOnChain(String(req.params.id))); }
  catch (e) { if (e instanceof ChainPayError) return res.status(e.status).json({ error: e.message }); return res.status(500).json({ error: "Could not verify." }); }
});
app.post("/chain-pay/verify", jsonOnly, async (req, res) => {
  if (!chainPay || !chainPayMM) return res.status(404).json({ error: "MetaMask verification is not enabled." });
  if (!(await chainPayLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
  try {
    const { payment, duplicate } = await chainPay.recordTransfer({ txHash: String(req.body?.txHash ?? ""), expectedTo: chainPayReceiver });
    return res.status(duplicate ? 200 : 201).json({ ok: true, duplicate, payment: publicChainPay(payment) });
  } catch (e) {
    if (e instanceof ChainPayError) return res.status(e.status).json({ error: e.message });
    console.error("[chain-pay/verify]", (e as Error).message); return res.status(500).json({ error: "Could not verify the transaction." });
  }
});
app.post("/chain-pay", jsonOnly, async (req, res) => {
  if (!chainPay || !chainPayAuto) return res.status(404).json({ error: "Automatic wallet payments are not enabled." });
  if (!(await chainPayLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many payments. Try again in a minute." });
  const key = String(req.get("Idempotency-Key") || req.body?.key || "");
  const amountMicro = Math.round(Number(req.body?.amountUsd) * 1_000_000);
  try {
    const { payment, duplicate } = await chainPay.pay({ key, to: String(req.body?.to ?? "").trim(), amountMicro });
    const body = { ok: payment.status === "settled", duplicate, payment: publicChainPay(payment) };
    return res.status(payment.status === "settled" ? (duplicate ? 200 : 201) : payment.status === "pending" ? 202 : 502).json(body);
  } catch (e) {
    if (e instanceof ChainPayError) return res.status(e.status).json({ error: e.message });
    console.error("[chain-pay]", (e as Error).message); return res.status(500).json({ error: "Could not process the payment." });
  }
});


// ---- QR payment requests (invoices) -------------------------------------------------------------------------------
// The receiver makes an invoice on the Receive page; the payer scans its QR, opens pay.html and pays from a wallet (MetaMask).
// Needs CHAIN_PAY=on (the server then checks the transfer on chain). Marked PAID only after the chain confirms the exact amount.
const invoiceStore = {
  async load(): Promise<{ invoices: Invoice[] }> {
    const raw = store ? await store.getDoc("invoices-v1") : fs.existsSync("data/invoices.json") ? fs.readFileSync("data/invoices.json", "utf8") : null;
    const d = raw ? JSON.parse(raw) : { invoices: [] }; // a damaged file throws: better an error than silently starting empty
    return Array.isArray(d.invoices) ? d : { invoices: [] };
  },
  async save(doc: { invoices: Invoice[] }) { if (store) await store.putDoc("invoices-v1", JSON.stringify(doc)); else { fs.mkdirSync("data", { recursive: true }); fs.writeFileSync("data/invoices.json", JSON.stringify(doc)); } },
};
const invoices = chainPay && chainPayInfo ? new Invoices(invoiceStore, { chainId: chainPayInfo.chainId, token: chainPayInfo.token }, undefined,
  cluster ? (fn) => cluster!.withLock("invoices", fn, { ttlMs: 150_000, waitMs: 120_000 }) : undefined) : null;
const invoiceCreateLimiter = makeLimiter("invoice-create", 10, 60_000);
const invoiceClaimLimiter = makeLimiter("invoice-claim", 30, 60_000);
const invoicePublic = (i: Invoice) => ({ now: new Date().toISOString(), id: i.id, status: i.status, payee: i.payee, amountMicro: i.amountMicro, amountUsd: (i.amountMicro / 1e6).toFixed(6), label: i.label, createdAt: i.createdAt, expiresAt: i.expiresAt,
  paidTx: i.paidTx ?? null, paidBy: i.paidBy ?? null, paidAt: i.paidAt ?? null, block: i.block ?? null, explorerUrl: i.paidTx && chainPayInfo?.explorer ? `${chainPayInfo.explorer}/tx/${i.paidTx}` : null });
const invoiceChain = () => ({ chainId: chainPayInfo!.chainId, chainIdHex: "0x" + chainPayInfo!.chainId.toString(16), network: chainPayInfo!.network, token: chainPayInfo!.token, rpcUrl: chainPayRpcPublic || null, explorer: chainPayInfo!.explorer || null });
const verifyForInvoice: Verify = async (tx, payee) => {
  try { const { payment } = await chainPay!.recordTransfer({ txHash: tx, expectedTo: payee }); return { id: payment.id, amountMicro: payment.amountMicro, sender: payment.sender, to: payment.to, txHash: payment.txHash ?? null, block: payment.block ?? null }; }
  catch (e) { if (e instanceof ChainPayError) throw new InvoiceError(e.status, e.message); throw e; }
};
const invoiceFail = (res: express.Response, e: unknown, what: string) => {
  if (e instanceof InvoiceError || e instanceof ChainPayError) return res.status(e.status).json({ error: e.message });
  console.error(`[invoices] ${what}:`, (e as Error).message); return res.status(500).json({ error: "Could not process the request." });
};
app.get("/invoices/config", (_req, res) => {
  if (!invoices || !chainPayInfo) return res.json({ enabled: false, reason: "QR payments need CHAIN_PAY=on on this server." });
  res.json({ enabled: true, ...invoiceChain(), minUsd: 0.001, maxUsd: 0.02, defaultPayee: chainPayReceiver || "", publicUrl: process.env.PUBLIC_URL || "" });
});
app.post("/invoices", jsonOnly, async (req, res) => {
  if (!invoices) return res.status(404).json({ error: "QR payments are not enabled on this server." });
  if (!(await invoiceCreateLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
  try {
    const inv = await invoices.create({ payee: String(req.body?.payee || chainPayReceiver || "").trim(), amountMicro: Math.round(Number(req.body?.amountUsd) * 1_000_000), label: String(req.body?.label ?? ""), ttlMin: req.body?.ttlMin === undefined ? undefined : Number(req.body.ttlMin) });
    res.status(201).json({ invoice: invoicePublic(inv), chain: invoiceChain() });
  } catch (e) { invoiceFail(res, e, "create"); }
});
app.get("/invoices/:id", async (req, res) => {
  if (!invoices) return res.status(404).json({ error: "QR payments are not enabled on this server." });
  try { const i = await invoices.get(String(req.params.id)); return i ? res.json({ invoice: invoicePublic(i), chain: invoiceChain() }) : res.status(404).json({ error: "Invoice not found." }); }
  catch (e) { invoiceFail(res, e, "get"); }
});
app.post("/invoices/:id/claim", jsonOnly, async (req, res) => {
  if (!invoices) return res.status(404).json({ error: "QR payments are not enabled on this server." });
  if (!(await invoiceClaimLimiter.allow(ipKey(req), Date.now()))) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
  try { const r = await invoices.claim(String(req.params.id), String(req.body?.txHash ?? ""), verifyForInvoice); res.status(r.duplicate ? 200 : 201).json({ ok: true, duplicate: r.duplicate, invoice: invoicePublic(r.invoice) }); }
  catch (e) { invoiceFail(res, e, "claim"); }
});

// Sign-in gate (only when AUTH_GATE=on): HTML pages redirect to the sign-in page. Everything else is unchanged.
app.use((req, res, next) => (req.method === "GET" && needsLogin(req.path, !!sessionOf(req), AUTH_GATE) ? res.redirect(302, loginUrl(req.path)) : next()));
app.use(express.static(path.resolve("public")));

app.listen(PORT, BIND_HOST, () => {
  console.log(`Paywave universal seller [${net.name}]: http://localhost:${PORT}   (dashboard at /)`);
  console.log(`Dynamic pricing: ${DYNAMIC ? "on" : "off"}   On-chain receipts: ${receiptsEnabled ? "on" : "off"}`);
  for (const p of priceTable(currentTier())) console.log(`  GET ${p.path}  ${formatUsd(p.micro)}`);
});
