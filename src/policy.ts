// Spending-policy engine: every paid step is checked BEFORE it runs. Deny by default for anything outside the policy.
import type { Service } from "./services.ts";

export type Policy = {
  maxBudgetMicro?: number;      // total for one task
  maxPerCallMicro?: number;     // price limit per step
  maxSteps?: number;            // number of paid steps per task
  allowedCategories?: string[]; // if set, only these
  blockedCategories?: string[];
  allowedServices?: string[];   // if set, only these paths
  approvalAboveMicro?: number;  // steps above this need `approved: true`
  approved?: boolean;           // the user's explicit approval for this task
};
export type SpendState = { spentMicro: number; steps: number };
export type Decision = { ok: true } | { ok: false; code: "budget" | "per_call" | "steps" | "category" | "service" | "needs_approval"; reason: string };

export const DEFAULT_POLICY: Required<Pick<Policy, "maxBudgetMicro" | "maxPerCallMicro" | "maxSteps">> = { maxBudgetMicro: 50_000, maxPerCallMicro: 20_000, maxSteps: 6 }; // $0.05 / $0.02 / 6

const usd = (m: number) => `$${(m / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, ".0")}`;

export function checkStep(p: Policy, st: SpendState, svc: Pick<Service, "path" | "category">, priceMicro: number): Decision {
  const pol = { ...DEFAULT_POLICY, ...p };
  if (st.steps + 1 > pol.maxSteps) return { ok: false, code: "steps", reason: `step limit reached (${pol.maxSteps})` };
  if (p.allowedServices && !p.allowedServices.includes(svc.path)) return { ok: false, code: "service", reason: `${svc.path} is not on the approved list` };
  if (p.allowedCategories && !p.allowedCategories.includes(svc.category)) return { ok: false, code: "category", reason: `category ${svc.category} is not allowed` };
  if (p.blockedCategories?.includes(svc.category)) return { ok: false, code: "category", reason: `category ${svc.category} is blocked` };
  if (priceMicro > pol.maxPerCallMicro) return { ok: false, code: "per_call", reason: `price ${usd(priceMicro)} is above the per-call limit ${usd(pol.maxPerCallMicro)}` };
  if (st.spentMicro + priceMicro > pol.maxBudgetMicro) return { ok: false, code: "budget", reason: `would exceed the budget ${usd(pol.maxBudgetMicro)} (spent ${usd(st.spentMicro)})` };
  if (p.approvalAboveMicro !== undefined && priceMicro > p.approvalAboveMicro && !p.approved) return { ok: false, code: "needs_approval", reason: `step costs ${usd(priceMicro)}, above ${usd(p.approvalAboveMicro)}: user approval required` };
  return { ok: true };
}

const intOr = (v: unknown) => (v === undefined || v === "" ? undefined : Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : NaN);
const list = (v: unknown) => (v === undefined || v === "" ? undefined : String(v).split(",").map((x) => x.trim()).filter(Boolean));
// Parse a policy from query parameters (USD amounts, e.g. maxBudgetUsd=0.05). Returns an error text for bad values.
export function parsePolicy(q: Record<string, unknown>): { policy: Policy } | { error: string } {
  const usdMicro = (v: unknown) => { const n = intOr(v === undefined || v === "" ? undefined : Number(v) * 1e6); return n; };
  const p: Policy = { maxBudgetMicro: usdMicro(q.maxBudgetUsd), maxPerCallMicro: usdMicro(q.maxPerCallUsd), maxSteps: intOr(q.maxSteps), approvalAboveMicro: usdMicro(q.approvalAboveUsd), allowedCategories: list(q.allowCategories), blockedCategories: list(q.blockCategories), allowedServices: list(q.allowServices), approved: q.approved === "yes" };
  for (const k of ["maxBudgetMicro", "maxPerCallMicro", "maxSteps", "approvalAboveMicro"] as const) if (Number.isNaN(p[k])) return { error: `${k.replace("Micro", "Usd")} must be a number >= 0` };
  for (const k of Object.keys(p) as (keyof Policy)[]) if (p[k] === undefined) delete p[k];
  return { policy: p };
}
