import test from "node:test";
import assert from "node:assert/strict";
import { planIntent } from "../src/intent.ts";
import { checkStep, parsePolicy } from "../src/policy.ts";
import { verificationLevel, reputation, EvidenceTracker } from "../src/trust.ts";
import { makeSigner, verifyReceipt, canonical } from "../src/delivery.ts";
import { runTask } from "../src/orchestrator.ts";
import { describeService, validateDescriptor } from "../src/descriptor.ts";
import { BASE_SERVICES, SERVICES, tracker } from "../src/catalog.ts";
import { makePlanner, sanitizePlan, planWithLlm, extractJson } from "../src/llm-planner.ts";
import { receiptDigest } from "../src/delivery.ts";
import { TierError } from "../src/orchestrator.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const signer = makeSigner({});
const svc = (p: string) => BASE_SERVICES.find((s) => s.path === p)!;

test("planner: distance chains geocode, geocode, distance with references", () => {
  const p = planIntent("How far is Bengaluru from Delhi?", BASE_SERVICES);
  assert.deepEqual(p.steps.map((s) => s.service), ["/v1/maps/geocode", "/v1/maps/geocode", "/v1/maps/distance"]);
  assert.deepEqual(p.steps[2].params.lat1, { ref: "s1.lat" });
});
test("planner: currency, stats, validation, translation, weather", () => {
  assert.equal(planIntent("convert 100 USD to EUR", BASE_SERVICES).steps[0].service, "/v1/finance/convert");
  assert.equal(planIntent("give me statistics of 4,8,15,16", BASE_SERVICES).steps[0].params.values, "4,8,15,16");
  assert.equal(planIntent("please validate email ada@example.com", BASE_SERVICES).steps[0].params.type, "email");
  assert.deepEqual(planIntent('translate "Thank you" to Spanish', BASE_SERVICES).steps[0].params, { text: "Thank you", to: "es", from: "en" });
  assert.equal(planIntent("weather in Paris", BASE_SERVICES).steps[0].service, "/v1/weather/current");
});
test("planner: unknown request invents nothing and suggests close services", () => {
  const p = planIntent("write me a poem about statistics of galaxies", BASE_SERVICES);
  assert.equal(p.unmatched, true); assert.equal(p.steps.length, 0);
  assert.ok(planIntent("blorp zzz", BASE_SERVICES).suggestions.length === 0);
});
test("planner respects the step limit", () => {
  assert.equal(planIntent("distance between Bengaluru and Delhi", BASE_SERVICES, 2).steps.length, 2);
});

test("policy: budget, per-call, steps, categories, services, approval", () => {
  const g = svc("/v1/data/stats");
  assert.equal(checkStep({}, { spentMicro: 0, steps: 0 }, g, 3000).ok, true);
  assert.equal((checkStep({ maxBudgetMicro: 4000 }, { spentMicro: 2000, steps: 1 }, g, 3000) as any).code, "budget");
  assert.equal((checkStep({ maxPerCallMicro: 2000 }, { spentMicro: 0, steps: 0 }, g, 3000) as any).code, "per_call");
  assert.equal((checkStep({ maxSteps: 1 }, { spentMicro: 0, steps: 1 }, g, 1000) as any).code, "steps");
  assert.equal((checkStep({ blockedCategories: ["data"] }, { spentMicro: 0, steps: 0 }, g, 1000) as any).code, "category");
  assert.equal((checkStep({ allowedCategories: ["maps"] }, { spentMicro: 0, steps: 0 }, g, 1000) as any).code, "category");
  assert.equal((checkStep({ allowedServices: ["/v1/maps/distance"] }, { spentMicro: 0, steps: 0 }, g, 1000) as any).code, "service");
  assert.equal((checkStep({ approvalAboveMicro: 1000 }, { spentMicro: 0, steps: 0 }, g, 3000) as any).code, "needs_approval");
  assert.equal(checkStep({ approvalAboveMicro: 1000, approved: true }, { spentMicro: 0, steps: 0 }, g, 3000).ok, true);
});
test("policy parsing from query, rejects bad numbers", () => {
  assert.deepEqual((parsePolicy({ maxBudgetUsd: "0.05", maxSteps: "3", blockCategories: "finance,healthcare" }) as any).policy, { maxBudgetMicro: 50000, maxSteps: 3, blockedCategories: ["finance", "healthcare"], approved: false });
  assert.ok("error" in parsePolicy({ maxBudgetUsd: "abc" }));
  assert.ok("error" in parsePolicy({ maxSteps: "-1" }));
});

test("verification levels need every lower level", () => {
  const e = { httpsResponds: true, ownershipProven: false, schemaValidated: true, functionalTestsPassed: true, paidExecutions: 5 };
  assert.equal(verificationLevel(e).level, 1);
  assert.equal(verificationLevel({ ...e, ownershipProven: true }).level, 5);
  assert.equal(verificationLevel({ ...e, httpsResponds: false }).level, 0);
});
test("reputation: evidence decides, cheap-but-unreliable does not outrank reliable, little data stays near neutral", () => {
  const good = { requests: 200, successes: 198, avgLatencyMs: 250, tasksCompleted: 95, tasksAttempted: 100, settlementsOk: 100, settlementsTotal: 100, ratings: [5, 4, 5], level: 5 };
  const bad = { ...good, successes: 120, avgLatencyMs: 4000, tasksCompleted: 50, level: 2 };
  assert.ok(reputation(good).score > reputation(bad).score);
  assert.ok(Math.abs(reputation({ ...good, requests: 1, successes: 1 }).score - 0.5) < 0.1);
  assert.ok(!("price" in reputation(good).parts));
});

test("receipt: signed, verifiable, tamper-evident, key order does not matter", () => {
  const r = signer.sign({ version: 1, taskId: "t", intentHash: "h", steps: [], totalMicro: 5, paymentTx: null, issuedAt: "2026-01-01T00:00:00Z", verificationLevel: 3 });
  assert.equal(verifyReceipt(r, signer.publicKeyPem), true);
  assert.equal(verifyReceipt({ ...r, body: { ...r.body, totalMicro: 1 } }, signer.publicKeyPem), false);
  assert.equal(verifyReceipt(r, makeSigner({}).publicKeyPem), false);
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test("orchestrator runs a multi-service task end to end with real handlers and a verifiable receipt", async () => {
  const r = await runTask({ intent: "distance between Bengaluru and Delhi", services: BASE_SERVICES, policy: { maxBudgetMicro: 50000 }, signer, tracker: new EvidenceTracker() });
  assert.equal(r.status, "completed"); assert.equal(r.steps.length, 3);
  assert.equal(r.spentMicro, 6000); assert.equal(r.deliverables.delivered, 3);
  const dist = (r.steps[2] as any).result.distanceKm; assert.ok(dist > 1600 && dist < 1800, String(dist));
  assert.ok(r.summary[2].includes("km"));
  assert.equal(verifyReceipt(r.receipt, signer.publicKeyPem), true);
  assert.equal(JSON.stringify(r.receipt).includes("Bengaluru"), false); // receipt holds hashes, not user data
  assert.equal(r.receipt.body.steps.every((s) => /^[0-9a-f]{64}$/.test(s.responseHash!)), true);
});
test("orchestrator: budget blocks later steps and they cost nothing; approval halts with the reason", async () => {
  const r = await runTask({ intent: "distance between Bengaluru and Delhi", services: BASE_SERVICES, policy: { maxBudgetMicro: 5000 }, signer });
  assert.equal(r.status, "halted"); assert.equal(r.deliverables.delivered, 2); assert.equal(r.steps[2].status, "blocked"); assert.match(r.steps[2].reason!, /budget/);
  assert.ok(r.spentMicro <= 5000); assert.equal(r.steps.filter((s) => s.status === "blocked")[0].priceMicro, 0);
  const a = await runTask({ intent: "statistics of 4,8,15", services: BASE_SERVICES, policy: { approvalAboveMicro: 1000 }, signer });
  assert.equal(a.status, "halted"); assert.match(a.needsApproval!, /approval required/); assert.equal(a.spentMicro, 0);
  const b = await runTask({ intent: "statistics of 4,8,15", services: BASE_SERVICES, policy: { approvalAboveMicro: 1000, approved: true }, signer });
  assert.equal(b.status, "completed");
});
test("orchestrator: a failing step stops the task, is recorded, and is not charged", async () => {
  const boom = { ...svc("/v1/maps/distance"), handler: () => { throw new Error("upstream down"); } };
  const services = BASE_SERVICES.map((s) => (s.path === boom.path ? boom : s));
  const t = new EvidenceTracker();
  const r = await runTask({ intent: "distance between Bengaluru and Delhi", services, policy: {}, signer, tracker: t });
  assert.equal(r.status, "partial"); assert.equal(r.steps[2].status, "failed"); assert.equal(r.spentMicro, 4000);
  assert.equal(t.metrics("/v1/maps/distance", 3).successes, 0); assert.equal(t.metrics("/v1/maps/geocode", 3).successes, 2);
});
test("orchestrator: no plan gives no_plan and no receipt charges", async () => {
  const r = await runTask({ intent: "tell me a joke please", services: BASE_SERVICES, policy: {}, signer });
  assert.equal(r.status, "no_plan"); assert.equal(r.spentMicro, 0);
});

test("task service: validated before payment, 502-style error when nothing delivered, success returns receipt", async () => {
  const t = SERVICES.find((s) => s.path === "/v1/tasks/run")!, big = SERVICES.find((s) => s.path === "/v1/tasks/large")!;
  assert.equal(t.validate(t.example), null);
  assert.match(t.validate({ intent: "tell me a joke please" })!, /no plan found/);
  assert.match(t.validate({ intent: "x" })!, /required/);
  assert.match(t.validate({ intent: "weather in Paris", maxBudgetUsd: "abc" })!, /number/);
  await assert.rejects(async () => t.handler({ intent: "statistics of 4,8,15", approvalAboveUsd: "0.000001" }), /not completed/);
  const ok: any = await t.handler({ intent: "convert 100 USD to EUR" });
  assert.equal(ok.status, "completed"); assert.equal(ok.orchestrationFeeMicro, 10000); assert.equal(ok.tier, "/v1/tasks/run");
  assert.equal(big.baseMicro, 20000); assert.equal(t.baseMicro, 10000);
});

test("service descriptor: common format, validation of provider descriptions", () => {
  const d = describeService(svc("/v1/maps/distance"), ["eip155:84532"]);
  assert.equal(d.protocol, "rest"); assert.equal(d.pricing.perCallMicro, 2000); assert.ok(d.inputSchema.lat1); assert.equal(d.verification.level, 3); // owned + contract valid, not yet functionally tested
  assert.equal(validateDescriptor({ name: "X Service", protocol: "mcp", industry: "health", capabilities: ["a"], inputSchema: {}, pricing: { perCallMicro: 10 }, networks: ["eip155:84532"] }), null);
  assert.match(validateDescriptor({ name: "X Service", protocol: "soap" })!, /protocol/);
});

test("free task routes (fake express): plan preview, pubkey, verify, trust, descriptors", async () => {
  const { registerTaskRoutes } = await import("../src/tasks-routes.ts");
  const routes: Record<string, (req: any, res: any) => void> = {};
  const app: any = { get: (p: string, h: any) => (routes["GET " + p] = h), post: (p: string, h: any) => (routes["POST " + p] = h) };
  registerTaskRoutes(app, BASE_SERVICES, signer, new EvidenceTracker(), ["eip155:84532"], makePlanner(BASE_SERVICES));
  const callA = async (k: string, req: any) => { let out: any, code = 200; const res: any = { status: (c: number) => ((code = c), res), json: (b: any) => ((out = b), res) }; await routes[k](req, res); return { code, out }; };
  const call = (k: string, req: any) => { let out: any, code = 200; const res: any = { status: (c: number) => ((code = c), res), json: (b: any) => ((out = b), res) }; routes[k](req, res); return { code, out }; };
  const p = await callA("GET /tasks/plan", { query: { intent: "distance between Mumbai and London" } });
  assert.equal(p.out.steps.length, 3); assert.equal(p.out.meteredMicro, 6000); assert.equal(p.out.free, true); assert.equal(p.out.tier.route, "/v1/tasks/run"); assert.equal(p.out.freeLanguage, false);
  assert.equal((await callA("GET /tasks/plan", { query: { intent: "x" } })).code, 400);
  assert.match(call("GET /tasks/pubkey", { query: {} }).out.publicKeyPem, /BEGIN PUBLIC KEY/);
  const r = await runTask({ intent: "convert 5 USD to INR", services: BASE_SERVICES, policy: {}, signer });
  assert.equal(call("POST /tasks/verify", { body: r.receipt }).out.valid, true);
  assert.equal(call("POST /tasks/verify", { body: { ...r.receipt, body: { ...r.receipt.body, totalMicro: 999 } } }).out.valid, false);
  assert.equal(call("POST /tasks/verify", { body: {} }).code, 400);
  const t = call("GET /trust", { query: {} }).out.services; assert.equal(t.length, 13); assert.equal(t[0].reputation.score, 0.5);
  assert.equal(call("GET /descriptors", { query: {} }).out.descriptors.length, 13);
});

// ---------- free-language planner, tiers, key persistence, escrow digest ----------
const llmReply = (obj: unknown, ok = true) => async () => ({ ok, json: async () => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj) }] }) }) as any;
const cfgWith = (fetch: any, perMinute = 30) => ({ apiKey: "test-key", model: "m", fetch, perMinute });
const goodPlan = { steps: [{ service: "/v1/maps/geocode", why: "a", params: { q: "Mumbai" } }, { service: "/v1/maps/geocode", why: "b", params: { q: "London" } }, { service: "/v1/maps/distance", why: "c", params: { lat1: { ref: "s1.lat" }, lng1: { ref: "s1.lng" }, lat2: { ref: "s2.lat" }, lng2: { ref: "s2.lng" } } }] };

test("LLM plan is accepted when it matches the catalog, and runs end to end", async () => {
  const calls: any[] = [];
  const planner = makePlanner(BASE_SERVICES, cfgWith(async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body), headers: init.headers }); return llmReply("Here you go:\n" + JSON.stringify(goodPlan))(); }));
  const r = await runTask({ intent: "I'm flying out of Mumbai next week, how much distance is London from there", services: BASE_SERVICES, policy: {}, signer, planner });
  assert.equal(r.planSource, "llm"); assert.equal(r.status, "completed"); assert.ok((r.steps[2] as any).result.distanceKm > 7000);
  assert.equal(calls[0].headers["x-api-key"], "test-key"); assert.match(calls[0].body.system, /\/v1\/maps\/distance/); assert.doesNotMatch(calls[0].body.system, /\/v1\/tasks\//);
  assert.match(calls[0].body.messages[0].content, /^<intent>/);
});
test("LLM output is untrusted: unknown service, recursion, bad params, forward refs, too many steps all rejected", () => {
  const ok = (steps: any[]) => sanitizePlan({ steps }, "x", BASE_SERVICES, 6);
  assert.ok(ok(goodPlan.steps));
  assert.equal(ok([{ service: "/v1/evil/drain", params: {} }]), null);
  assert.equal(ok([{ service: "/v1/tasks/run", params: { intent: "again" } }]), null);
  assert.equal(ok([{ service: "/v1/maps/geocode", params: { q: "Delhi", callback: "http://evil" } }]), null);
  assert.equal(ok([{ service: "/v1/maps/geocode", params: { q: { ref: "s1.lat" } } }]), null);   // refers to itself
  assert.equal(ok([{ service: "/v1/maps/geocode", params: { q: { ref: "s5.lat" } } }]), null);   // forward
  assert.equal(ok([{ service: "/v1/maps/geocode", params: { q: { ref: "../x" } } }]), null);
  assert.equal(ok([{ service: "/v1/maps/geocode", params: { q: ["a"] } }]), null);
  assert.equal(sanitizePlan({ steps: Array(7).fill(goodPlan.steps[0]) }, "x", BASE_SERVICES, 6), null);
  assert.equal(sanitizePlan("nope", "x", BASE_SERVICES, 6), null);
  assert.deepEqual(extractJson('noise {"steps":[]} tail'), { steps: [] });
  assert.equal(extractJson("no json"), null);
});
test("planner falls back to rules when the LLM is down, replies junk, or hits the per-minute cap", async () => {
  const down = makePlanner(BASE_SERVICES, cfgWith(async () => { throw new Error("network"); }));
  const p1 = await down("distance between Bengaluru and Delhi", 6); assert.equal(p1.source, "rules-fallback"); assert.equal(p1.steps.length, 3);
  const junk = makePlanner(BASE_SERVICES, cfgWith(llmReply("I cannot help")));
  assert.equal((await junk("convert 5 USD to INR", 6)).source, "rules-fallback");
  const http500 = makePlanner(BASE_SERVICES, cfgWith(llmReply({}, false)));
  assert.equal((await http500("convert 5 USD to INR", 6)).source, "rules-fallback");
  let n = 0; const capped = makePlanner(BASE_SERVICES, cfgWith(async () => { n++; return llmReply(goodPlan)(); }, 2));
  await capped("question one about cities", 6); await capped("question two about cities", 6); const third = await capped("question three about cities", 6);
  assert.equal(n, 2); assert.equal(third.source, "rules-fallback");
});
test("planner caches identical intents (no repeat LLM bill)", async () => {
  let n = 0; const planner = makePlanner(BASE_SERVICES, cfgWith(async () => { n++; return llmReply(goodPlan)(); }));
  await planner("same words here please", 6); await planner("same words here please", 6); assert.equal(n, 1);
});
test("when the LLM finds nothing and rules agree, there is no plan and nothing is charged", async () => {
  const planner = makePlanner(BASE_SERVICES, cfgWith(llmReply({ steps: [] })));
  const r = await runTask({ intent: "tell me a joke please", services: BASE_SERVICES, policy: {}, signer, planner });
  assert.equal(r.status, "no_plan");
});
test("free-language task service: handler plans after payment; unplannable intent is refused (not charged)", async () => {
  const { makeTaskServices } = await import("../src/services-tasks.ts");
  const planner = makePlanner(BASE_SERVICES, cfgWith(llmReply(goodPlan)));
  const [run] = makeTaskServices(BASE_SERVICES, signer, new EvidenceTracker(), planner);
  assert.equal(run.validate({ intent: "tell me a joke please" }), null); // LLM mode: cannot pre-judge
  const ok: any = await run.handler({ intent: "how far is London from Mumbai if I fly" }); assert.equal(ok.planSource, "llm");
  const none = makeTaskServices(BASE_SERVICES, signer, new EvidenceTracker(), makePlanner(BASE_SERVICES, cfgWith(llmReply({ steps: [] }))))[0];
  await assert.rejects(async () => none.handler({ intent: "tell me a joke please" }), /no plan/);
});
test("tiers: 3-step request fits /run, a 4-step plan needs /large and is refused (not charged) on /run", async () => {
  const four = { steps: [...goodPlan.steps, { service: "/v1/finance/convert", why: "d", params: { amount: "1", from: "USD", to: "EUR" } }] };
  const { makeTaskServices, tierFor } = await import("../src/services-tasks.ts");
  assert.equal(tierFor(3)!.path, "/v1/tasks/run"); assert.equal(tierFor(4)!.path, "/v1/tasks/large"); assert.equal(tierFor(7), null);
  const planner = makePlanner(BASE_SERVICES, cfgWith(llmReply(four)));
  const [run, large] = makeTaskServices(BASE_SERVICES, signer, new EvidenceTracker(), planner);
  await assert.rejects(async () => run.handler({ intent: "distance Mumbai London and also convert one dollar" }), /needs 4 steps.*\/v1\/tasks\/large/);
  const ok: any = await large.handler({ intent: "distance Mumbai London and also convert one dollar" }); assert.equal(ok.deliverables.delivered, 4); assert.equal(ok.orchestrationFeeMicro, 20000);
  await assert.rejects(() => runTask({ intent: "distance Mumbai London and also convert one dollar", services: BASE_SERVICES, policy: {}, signer, planner, tierMaxSteps: 3 }), TierError);
  // rule mode refuses before payment
  const rules = makeTaskServices(BASE_SERVICES, signer, new EvidenceTracker(), makePlanner(BASE_SERVICES))[0];
  assert.equal(rules.validate({ intent: "distance between Bengaluru and Delhi, weather in Delhi, convert 5 USD to INR" })!.includes("/v1/tasks/large"), true);
});

test("signing key: file key persists across restarts, production demands an env key, receipts verify across instances", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pw-key-")), ".delivery-key");
  const a = makeSigner({}, { keyFile: f }), b = makeSigner({}, { keyFile: f });
  assert.equal(a.source, "file"); assert.equal(a.keyId, b.keyId); assert.equal(a.ephemeral, false);
  assert.equal((fs.statSync(f).mode & 0o077), 0); // owner-only file
  const r = a.sign({ version: 1, taskId: "t", intentHash: "h", steps: [], totalMicro: 0, paymentTx: null, issuedAt: "x", verificationLevel: 1 });
  assert.equal(verifyReceipt(r, b.publicKeyPem), true);
  assert.throws(() => makeSigner({}, { keyFile: f, production: true }), /required in production/);
  assert.equal(makeSigner({}).source, "ephemeral");
});
test("receiptDigest is the stable bytes32 the escrow contract stores", () => {
  const body = { version: 1 as const, taskId: "t", intentHash: "h", steps: [], totalMicro: 5, paymentTx: null, issuedAt: "x", verificationLevel: 2 };
  const r = signer.sign(body);
  assert.match(receiptDigest(r), /^0x[0-9a-f]{64}$/);
  assert.equal(receiptDigest(r), receiptDigest(signer.sign({ ...body })));
  assert.notEqual(receiptDigest(r), receiptDigest(signer.sign({ ...body, totalMicro: 6 })));
});
