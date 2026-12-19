// DEMO MODE: shows the whole dashboard WITHOUT wallets, USDC or a blockchain connection.
//   npm run demo     then open http://localhost:4021
// Payments here are SIMULATED (fake buyers, fake transaction hashes). Use it to rehearse or to show the pages;
// use `npm run seller` for the real x402 flow on Base Sepolia.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { SERVICES, CATEGORIES } from "./src/catalog.ts";
import { txUrl } from "./src/networks.ts";
import { countRecent, formatUsd, priceFor, tierFor } from "./src/pricing.ts";
import { EventHub } from "./src/events.ts";
import { leaderboard, perMinute } from "./src/leaderboard.ts";
import { makeCommitment } from "./src/commit.ts";
import { Ledger } from "./src/ledger.ts";
import { overall, RequestStats, type Check } from "./src/status.ts";
import { validateFeedback, addFeedback, summarizeFeedback, type FeedbackItem } from "./src/feedback.ts";

const PORT = Number(process.env.PORT ?? 4021);
const PUB = path.resolve("public");
const hub = new EventHub();
const ledger = new Ledger();
const fakeAddr = (seed: string) => "0x" + createHash("sha256").update(seed).digest("hex").slice(0, 40);
const buyers = ["ana", "bo", "chitra", "dev", "esha", "farid", "gita", "hari", "isha", "jay", "kavya", "lee"].map(fakeAddr);
const SELLER = fakeAddr("seller");
type Pay = { time: string; route: string; priceMicro: number; tier: string; buyer: string };
const log: Pay[] = [];
const settled: { time: string; transaction: string; payer: string; network: string; route: string }[] = [];
const receipts: { index: number; time: string; route: string; buyer: string; amountMicro: number; commitment: string }[] = [];
const DEMO_PROVIDER_APIS = [
  { id: "api_demo1", builtIn: false, name: "City Weather Lite (sample provider)", description: "Sample third-party API shown in demo mode only.", category: "weather", priceUsd: 0.002, route: "/gw/api_demo1", provider: fakeAddr("provider1"), calls: 41, health: { ok: true, at: new Date().toISOString() } },
  { id: "api_demo2", builtIn: false, name: "Lab Reference Ranges (sample provider)", description: "Sample reference data; real health data needs privacy safeguards.", category: "healthcare", priceUsd: 0.005, route: "/gw/api_demo2", provider: fakeAddr("provider2"), calls: 12, health: { ok: true, at: new Date().toISOString() } },
];
const tierNow = () => tierFor(countRecent(log.map((p) => Date.parse(p.time)), Date.now()));

function pay(at = Date.now(), live = true) {
  const r = SERVICES[Math.floor(Math.random() * (SERVICES.length))];
  const buyer = buyers[Math.floor(Math.random() * buyers.length)];
  const t = live ? tierNow() : tierFor(Math.floor(Math.random() * 35));
  const micro = priceFor(r.baseMicro, t);
  const time = new Date(at).toISOString();
  const p = { time, route: r.path, priceMicro: micro, tier: t.name, buyer };
  log.push(p);
  const c = makeCommitment(JSON.stringify({ r: r.path, at }));
  ledger.add({ time, route: r.path, priceMicro: micro, buyer, commitment: c.commitment, tier: t.name });
  const tx = "0x" + randomBytes(32).toString("hex");
  settled.push({ time, transaction: tx, payer: buyer, network: "eip155:84532", route: r.path });
  receipts.push({ index: receipts.length, time, route: r.path, buyer, amountMicro: micro, commitment: c.commitment });
  if (ledger.pending.length >= 5) { const b = ledger.seal(time); if (b && live) hub.broadcast("block", { height: b.height }); }
  if (live) { hub.broadcast("payment", p); hub.broadcast("settled", settled[settled.length - 1]); }
}

// history: ~15 minutes with a rising then falling demand curve
const now = Date.now();
const curve = [1, 1, 2, 2, 3, 4, 5, 7, 9, 7, 5, 3, 2, 2, 1];
curve.forEach((n, m) => { for (let i = 0; i < n; i++) pay(now - (14 - m) * 60_000 + i * 4000, false); });
setInterval(() => pay(), 2500).unref();

const stats = new RequestStats();
let feedback: FeedbackItem[] = []; // memory only in the demo
const readBody = (req: http.IncomingMessage) => new Promise<any>((ok) => { let b = ""; req.on("data", (c) => { b += c; if (b.length > 20000) req.destroy(); }); req.on("end", () => { try { ok(JSON.parse(b)); } catch { ok(null); } }); });
const json = (res: http.ServerResponse, body: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" }); res.end(JSON.stringify(body)); };
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };

http.createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const p = u.pathname;
  const q = u.searchParams;
  if (p === "/events") { res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" }); res.write("event: hello\ndata: {}\n\n"); hub.add(res); req.on("close", () => hub.remove(res)); return; }
  const t0 = Date.now(); res.on("finish", () => stats.record(res.statusCode, Date.now() - t0));
  if (p === "/health") return json(res, { ok: true, demo: true });
  if (p === "/status") { res.writeHead(200, { "content-type": "text/html" }); return res.end(fs.readFileSync(path.join(PUB, "status.html"), "utf8")); }
  if (p === "/status.json") { const checks: Check[] = [{ name: "server", state: "ok", detail: "demo server", critical: true }, { name: "ledger", state: ledger.firstBroken() === -1 ? "ok" : "down", detail: ledger.blocks.length + " blocks verify", critical: true }, { name: "database", state: "off", detail: "demo has no database" }, { name: "chain", state: "off", detail: "demo has no blockchain" }]; return json(res, { status: overall(checks), checkedAt: new Date().toISOString(), network: "Demo (simulated)", checks, requests: stats.snapshot() }); }
  if (p === "/feedback" && req.method === "POST") { const v = validateFeedback(await readBody(req), randomBytes(6).toString("hex")); if (!v.ok) return json(res, { error: v.error }, 400); feedback = addFeedback(feedback, v.item); return json(res, { ok: true, message: "Thank you! Your feedback was saved (demo: kept in memory)." }); }
  if (p === "/feedback/summary") { const x = summarizeFeedback(feedback); return json(res, { responses: x.responses, testers: x.testers, avgRating: x.avgRating }); }
  if (p === "/price") { const t = tierNow(); return json(res, { tier: t.name, multiplierPct: t.multiplierPct, facilitatorFeeMicro: 0, prices: SERVICES.map((r) => ({ path: r.path, micro: priceFor(r.baseMicro, t), netMicro: priceFor(r.baseMicro, t) })) }); }
  if (p === "/stats") {
    const byRoute: Record<string, { calls: number; earnedMicro: number }> = {};
    let earned = 0;
    for (const x of log) { byRoute[x.route] ??= { calls: 0, earnedMicro: 0 }; byRoute[x.route].calls++; byRoute[x.route].earnedMicro += x.priceMicro; earned += x.priceMicro; }
    const t = tierNow();
    return json(res, { seller: SELLER, usdcAddress: "demo", network: "Base Sepolia (demo)", totalCalls: log.length, totalEarnedUsd: earned / 1e6, byRoute, usdcBalance: (earned / 1e6).toFixed(6), tier: t.name, multiplierPct: t.multiplierPct, prices: SERVICES.map((r) => ({ path: r.path, usd: priceFor(r.baseMicro, t) / 1e6, netUsd: priceFor(r.baseMicro, t) / 1e6 })), facilitatorFeeUsd: 0, receiptsEnabled: true, onChainReceipts: receipts.length, recent: log.slice(-10).reverse(), demo: true });
  }
  if (p === "/leaderboard") return json(res, { top: leaderboard(log, 5), perMinute: perMinute(log, Date.now(), 15) });
  if (p === "/settlements") return json(res, { settlements: settled.slice(-20).reverse().map((x) => ({ ...x, explorerUrl: txUrl(x.network, x.transaction) })) });
  if (p === "/refunds") return json(res, { refunds: [] });
  if (p === "/receipts") { const off = Math.max(0, Number(q.get("offset") ?? 0)), lim = Math.min(50, Math.max(1, Number(q.get("limit") ?? 10))); return json(res, { enabled: true, total: receipts.length, offset: off, receipts: receipts.slice(off, off + lim) }); }
  if (p === "/verify") return json(res, { error: "Demo mode: use the real seller to verify receipts" }, 501);
  if (p === "/ledger") return json(res, { blocks: ledger.blocks, pending: ledger.pending, valid: ledger.firstBroken() === -1, sealEvery: 5, sealSeconds: 30 });
  if (p.startsWith("/ledger/proof/")) { const f = ledger.proofFor(Number(p.split("/").pop())); return f ? json(res, f) : json(res, { error: "Entry not found or not sealed yet" }, 404); }
  if (p === "/ledger/seal") { ledger.seal(new Date().toISOString()); return json(res, { blocks: ledger.blocks.length }); }
  if (p === "/marketplace") { const t = tierNow(); return json(res, { network: "Base Sepolia (demo)", categories: CATEGORIES, apis: [...SERVICES.map((x) => ({ id: x.path, builtIn: true, name: x.name, description: x.description, category: x.category, priceUsd: priceFor(x.baseMicro, t) / 1e6, route: x.path, example: x.example, provider: SELLER })), ...DEMO_PROVIDER_APIS] }); }
  if (p === "/auth/me") return json(res, { loggedIn: false, demo: true });
  if (p === "/auth/config") return json(res, { gate: false, emailVerify: false, emailService: false, canReset: false, roles: ["buyer", "provider"] });
  if (p.startsWith("/auth/") || p.startsWith("/provider/") || p.startsWith("/admin/")) return json(res, { error: "Demo mode has no accounts. Run npm run seller for provider registration." }, 501);
  const cr = SERVICES.find((r) => r.path === p);
  if (cr) { const problem = cr.validate(Object.fromEntries(q)); if (problem) return json(res, { error: problem, example: cr.example }, 400); const t = tierNow(); let out: object; try { out = (await cr.handler(Object.fromEntries(q))) as object; } catch (e) { return json(res, { error: `${(e as Error).message}. (demo mode: no upstream access)` }, 502); } return json(res, { ...out, paid: true, demo: true, pricedAt: formatUsd(priceFor(cr.baseMicro, t)), tier: t.name }); }
  // static files
  const file = path.join(PUB, p === "/" ? "index.html" : p);
  if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("Not found"); }
  const ext = path.extname(file);
  res.writeHead(200, { "content-type": types[ext] ?? "application/octet-stream" });
  if (ext === ".html") return void res.end(fs.readFileSync(file, "utf8"));
  res.end(fs.readFileSync(file));
}).listen(PORT, () => console.log(`Demo server on http://localhost:${PORT}  (simulated payments, no blockchain)`));
