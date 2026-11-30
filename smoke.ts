// Smoke test for a RUNNING seller. Start it first (npm run seller), then: npm run smoke [http://localhost:4021]
// Checks the real express + x402 stack: free routes, validation before payment, the 402 challenge, and the task routes.
const base = (process.argv[2] ?? "http://localhost:4021").replace(/\/$/, "");
type R = { name: string; ok: boolean; detail: string };
const results: R[] = [];
const check = async (name: string, fn: () => Promise<string | true>) => { try { const r = await fn(); results.push({ name, ok: r === true, detail: r === true ? "" : r }); } catch (e) { results.push({ name, ok: false, detail: (e as Error).message }); } };
const get = (p: string, init?: RequestInit) => fetch(base + p, { ...init, signal: AbortSignal.timeout(15000) });

await check("GET /health", async () => { const r = await get("/health"); return r.status === 200 || `status ${r.status}`; });
await check("invalid request is 400, not 402 (nobody pays for a bad request)", async () => { const r = await get("/v1/data/stats?values=abc"); return r.status === 400 || `status ${r.status}`; });
await check("valid request without payment is 402 with a payment requirement", async () => {
  const r = await get("/v1/data/stats?values=1,2,3"); if (r.status !== 402) return `status ${r.status}`;
  const h = r.headers.get("payment-required"); if (!h) return "no PAYMENT-REQUIRED header";
  const j = JSON.parse(Buffer.from(h, "base64").toString("utf8")); const a = j.accepts?.[0];
  return a && /^eip155:|^solana:/.test(a.network) && a.payTo ? true : `unexpected requirement: ${JSON.stringify(j).slice(0, 200)}`;
});
await check("task route is 402 with a valid intent, 400 with a bad one", async () => {
  const ok = await get("/v1/tasks/run?intent=" + encodeURIComponent("distance between Bengaluru and Delhi")); if (ok.status !== 402) return `valid intent: status ${ok.status}`;
  const bad = await get("/v1/tasks/run?intent=x"); return bad.status === 400 || `bad intent: status ${bad.status}`;
});
await check("GET /tasks/plan returns a 3-step plan and the right tier", async () => {
  const r = await get("/tasks/plan?intent=" + encodeURIComponent("distance between Mumbai and London")); const j: any = await r.json();
  return r.status === 200 && j.steps?.length === 3 && j.tier?.route === "/v1/tasks/run" ? true : `status ${r.status}, steps ${j.steps?.length}, tier ${j.tier?.route}`;
});
await check("GET /tasks/pubkey and receipt verification rejects junk", async () => {
  const k: any = await (await get("/tasks/pubkey")).json(); if (!/BEGIN PUBLIC KEY/.test(k.publicKeyPem ?? "")) return "no public key";
  const v = await get("/tasks/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: { x: 1 }, signature: "AAAA" }) });
  const j: any = await v.json(); return v.status === 200 && j.valid === false ? true : `status ${v.status}, valid ${j.valid}`;
});
await check("GET /marketplace lists services incl. both task tiers", async () => { const j: any = await (await get("/marketplace")).json(); const ids = (j.apis ?? []).map((a: any) => a.id); return ids.includes("/v1/tasks/run") && ids.includes("/v1/tasks/large") ? true : `ids: ${ids.length}`; });
await check("GET /trust and /descriptors", async () => { const t: any = await (await get("/trust")).json(); const d: any = await (await get("/descriptors")).json(); return t.services?.length >= 13 && d.descriptors?.length >= 13 ? true : "missing services"; });
await check("GET /price and /stats", async () => { const a = await get("/price"), b = await get("/stats"); return a.status === 200 && b.status === 200 ? true : `price ${a.status}, stats ${b.status}`; });
await check("dashboard page served", async () => { const r = await get("/tasks.html"); return r.status === 200 && (await r.text()).includes("Describe the outcome") ? true : `status ${r.status}`; });

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "\n        " + r.detail : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} of ${results.length} failed. Copy this output to Claude.` : `\nAll ${results.length} smoke checks passed against ${base}. Paid calls still need a funded test wallet: npm run buyer.`);
process.exit(failed ? 1 : 0);
