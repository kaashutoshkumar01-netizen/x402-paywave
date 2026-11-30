// Runs a plan: policy check -> validate -> call -> record evidence -> sign a delivery receipt. Failed or blocked steps cost nothing.
import { planIntent, type Plan, type PlanStep } from "./intent.ts";
import type { Planner } from "./llm-planner.ts";
import { checkStep, type Policy, type SpendState } from "./policy.ts";
import { canonical, sha256, newTaskId, type Signer, type SignedReceipt, type StepRecord } from "./delivery.ts";
import { verificationLevel, type EvidenceTracker } from "./trust.ts";
import type { Service } from "./services.ts";

export type TaskResult = {
  taskId: string; planSource?: string; intent: string; status: "completed" | "partial" | "halted" | "no_plan";
  spentMicro: number; plannedMicro: number; steps: (StepRecord & { result?: unknown })[];
  summary: string[]; needsApproval?: string; receipt: SignedReceipt; deliverables: { total: number; delivered: number };
};

const resolve = (params: PlanStep["params"], results: Map<string, any>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === "string") { out[k] = v; continue; }
    const [sid, field] = v.ref.split(".");
    const val = results.get(sid)?.[field];
    if (val === undefined) throw new Error(`step ${sid} did not return ${field}`);
    out[k] = String(val);
  }
  return out;
};

export function priceOf(s: Service) { return s.baseMicro; }
export function plannedCost(plan: Plan, services: Service[]) { return plan.steps.reduce((t, st) => t + (services.find((s) => s.path === st.service)?.baseMicro ?? 0), 0); }

function summarise(path: string, r: any): string {
  switch (path) {
    case "/v1/maps/geocode": return `${r.match}: ${r.lat}, ${r.lng}`;
    case "/v1/maps/distance": return `distance ${r.distanceKm} km, bearing ${r.bearingDegrees}°`;
    case "/v1/finance/convert": return `${r.amount ?? ""} ${r.from ?? ""} = ${r.result ?? r.converted ?? JSON.stringify(r)} ${r.to ?? ""}`.trim();
    case "/v1/data/stats": return `n=${r.count}, mean=${r.mean}, median=${r.median}`;
    case "/v1/data/validate": return `${r.type} is ${r.valid ? "valid" : "NOT valid"}`;
    case "/v1/weather/current": return `weather: ${JSON.stringify(r).slice(0, 120)}`;
    default: return JSON.stringify(r).slice(0, 140);
  }
}

export class TierError extends Error {
  needed: number; cap: number;
  constructor(needed: number, cap: number) { super(`this request needs ${needed} steps but this tier allows ${cap}`); this.needed = needed; this.cap = cap; }
}

export async function runTask(opts: { intent: string; services: Service[]; policy: Policy; signer: Signer; tracker?: EvidenceTracker; paymentTx?: string | null; now?: () => number; planner?: Planner; tierMaxSteps?: number; escrowId?: string | null }): Promise<TaskResult> {
  const now = opts.now ?? Date.now;
  const cap = Math.min(opts.tierMaxSteps ?? 6, opts.policy.maxSteps ?? 6);
  // Ask the planner for one step more than the cap so an oversized plan is detected instead of silently cut short.
  const plan = opts.planner ? await opts.planner(opts.intent, cap + 1) : planIntent(opts.intent, opts.services, cap + 1);
  if (plan.steps.length > cap) throw new TierError(plan.steps.length, cap);
  const taskId = newTaskId(), spend: SpendState = { spentMicro: 0, steps: 0 };
  const results = new Map<string, any>(), records: (StepRecord & { result?: unknown })[] = [];
  let status: TaskResult["status"] = plan.steps.length ? "completed" : "no_plan", needsApproval: string | undefined, halted = false;

  for (const st of plan.steps) {
    const svc = opts.services.find((s) => s.path === st.service)!;
    const base = { id: st.id, service: st.service, provider: "paywave-builtin", priceMicro: 0 };
    if (halted) { records.push({ ...base, requestHash: sha256(canonical(st.params)), responseHash: null, status: "skipped", ms: 0 }); continue; }
    const price = priceOf(svc);
    const d = checkStep(opts.policy, spend, svc, price);
    if (!d.ok) {
      records.push({ ...base, requestHash: sha256(canonical(st.params)), responseHash: null, status: "blocked", reason: d.reason, ms: 0 });
      if (d.code === "needs_approval") needsApproval = d.reason;
      halted = true; status = "halted"; continue;
    }
    const t0 = now();
    try {
      const q = resolve(st.params, results);
      const bad = svc.validate(q);
      if (bad) throw new Error(`invalid request: ${bad}`);
      const out = await svc.handler(q);
      const ms = now() - t0;
      results.set(st.id, out); spend.spentMicro += price; spend.steps++;
      opts.tracker?.record(st.service, true, ms);
      records.push({ ...base, priceMicro: price, requestHash: sha256(canonical(q)), responseHash: sha256(canonical(out)), status: "ok", ms, result: out });
    } catch (e) {
      const ms = now() - t0;
      opts.tracker?.record(st.service, false, ms);
      records.push({ ...base, requestHash: sha256(canonical(st.params)), responseHash: null, status: "failed", reason: (e as Error).message, ms });
      halted = true; if (status === "completed") status = "partial";
    }
  }
  if (status === "completed" && records.some((r) => r.status !== "ok")) status = "partial";
  const delivered = records.filter((r) => r.status === "ok").length;
  if (status === "partial" && delivered === 0) status = "halted";
  const lvl = verificationLevel({ httpsResponds: true, ownershipProven: true, schemaValidated: true, functionalTestsPassed: true, paidExecutions: delivered });
  const body = { version: 1 as const, taskId, intentHash: sha256(plan.intent), steps: records.map(({ result: _r, ...rest }) => rest), totalMicro: spend.spentMicro, paymentTx: opts.paymentTx ?? null, escrowId: opts.escrowId ?? null, issuedAt: new Date(now()).toISOString(), verificationLevel: lvl.level };
  return {
    taskId, planSource: plan.source, intent: plan.intent, status, spentMicro: spend.spentMicro, plannedMicro: plannedCost(plan, opts.services), steps: records,
    summary: records.filter((r) => r.status === "ok").map((r) => summarise(r.service, r.result)), needsApproval,
    receipt: opts.signer.sign(body), deliverables: { total: plan.steps.length, delivered },
  };
}
