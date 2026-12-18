// Paid task routes. x402 route prices here are static, so the fee is tiered by the number of steps the plan needs:
//   /v1/tasks/run    up to 3 steps  $0.01
//   /v1/tasks/large  up to 6 steps  $0.02
// Use the free GET /tasks/plan first: it says which tier a request needs. A request that does not fit its tier is refused BEFORE payment when the
// rule planner can tell, otherwise answered 502 (not charged). Metered step value is reported in the receipt.
import { UpstreamError, str, type Service } from "./services.ts";
import { parsePolicy } from "./policy.ts";
import { runTask, plannedCost, TierError } from "./orchestrator.ts";
import { planIntent } from "./intent.ts";
import type { Signer } from "./delivery.ts";
import type { EvidenceTracker } from "./trust.ts";
import type { Planner } from "./llm-planner.ts";
import { isEscrowId, checkEscrowForTask, type EscrowConfig } from "./escrow.ts";
import { receiptDigest } from "./delivery.ts";

export const TIERS = [
  { path: "/v1/tasks/run", name: "Intent Task (up to 3 steps)", maxSteps: 3, feeMicro: 10_000 },
  { path: "/v1/tasks/large", name: "Intent Task (up to 6 steps)", maxSteps: 6, feeMicro: 20_000 },
] as const;
export const tierFor = (steps: number) => TIERS.find((t) => steps <= t.maxSteps) ?? null;
export const TASK_FEE_MICRO = TIERS[0].feeMicro;

export const TASK_EXAMPLES = {
  distance: "distance between Mumbai and London",
  weather: "weather in Paris",
  convert: "convert 100 USD to EUR",
  stats: "statistics of 4,8,15,16,23,42",
  validate: "validate email ada@example.com",
  translate: 'translate "Thank you" to Spanish',
};

export function makeTaskServices(base: Service[], signer: Signer, tracker: EvidenceTracker, planner: Planner & { llmEnabled: boolean }, getEscrow: () => EscrowConfig | undefined = () => undefined): Service[] {
  return TIERS.map((tier) => ({
    path: tier.path, category: "automation" as const, name: tier.name, baseMicro: tier.feeMicro,
    description: "Describe what you need in plain words; Paywave plans, runs several services and returns a result with a signed delivery receipt",
    example: { intent: "distance between Bengaluru and Delhi", maxBudgetUsd: "0.05" },
    validate: (q: Record<string, unknown>) => {
      const intent = str(q.intent, 1000).trim();
      if (intent.length < 5) return "intent is required (5 to 1000 characters)";
      const p = parsePolicy(q); if ("error" in p) return p.error;
      const eid = str(q.escrowId, 80); if (eid && !isEscrowId(eid)) return "escrowId must be 32 bytes (0x + 64 hex)";
      if (planner.llmEnabled) return null; // free-language planning happens after payment verification; a failed plan is not charged
      const plan = planIntent(intent, base, tier.maxSteps + 1);
      if (plan.unmatched) return `no plan found for this request. Closest services: ${plan.suggestions.map((s) => s.service).join(", ") || "none"}. Try: ${Object.values(TASK_EXAMPLES).join(" | ")}`;
      if (plan.steps.length > tier.maxSteps) return `this request needs ${plan.steps.length} steps; use ${tierFor(plan.steps.length)?.path ?? "a smaller request"}`;
      return null;
    },
    handler: async (q: Record<string, unknown>) => {
      const p = parsePolicy(q) as { policy: any };
      // Optional escrow: checked on-chain BEFORE running, so a bad escrow is refused (502, fee not settled) instead of wasting a task.
      const eid = str(q.escrowId, 80) || null, esc = getEscrow();
      if (eid) {
        if (!esc) throw new UpstreamError("this server has no escrow configured (ESCROW_ADDRESS)");
        let bad: string | null;
        try { bad = checkEscrowForTask(await esc.chain.getTask(eid), { provider: esc.provider, token: esc.token, minAmount: 1n, nowSec: Math.floor((esc.now ?? Date.now)() / 1000) }); }
        catch (e) { throw new UpstreamError(`could not read the escrow: ${(e as Error).message}`); }
        if (bad) throw new UpstreamError(`escrow refused: ${bad}`);
      }
      let r;
      try { r = await runTask({ intent: str(q.intent, 1000), services: base, policy: p.policy, signer, tracker, planner, tierMaxSteps: tier.maxSteps, escrowId: eid }); }
      catch (e) {
        if (e instanceof TierError) throw new UpstreamError(`${e.message}${tierFor(e.needed) ? `; use ${tierFor(e.needed)!.path}` : ""}`);
        throw e;
      }
      if (r.status === "no_plan") throw new UpstreamError("no plan found for this request");
      if (r.deliverables.delivered === 0) throw new UpstreamError(`task not completed (${r.steps.find((s) => s.reason)?.reason ?? "no step could run"})`); // 502: x402 does not settle
      // Confirm delivery on-chain only for a fully completed task; partial or halted tasks leave the escrow Open (buyer can refund after the deadline).
      let escrow: Record<string, unknown> | undefined;
      if (eid && esc) {
        const digest = receiptDigest(r.receipt);
        if (r.status === "completed") {
          try { escrow = { id: eid, digest, confirmTx: await esc.chain.confirmDelivery(eid, digest) }; }
          catch (e) { escrow = { id: eid, digest, error: `confirmation failed: ${(e as Error).message}. Retry with POST /tasks/escrow/confirm.` }; }
        } else escrow = { id: eid, digest, note: `task ${r.status}: delivery NOT confirmed, escrow stays Open (refund after deadline)` };
      }
      return { ...r, escrow, tier: tier.path, orchestrationFeeMicro: tier.feeMicro, note: "spentMicro is the metered value of the services used; you pay the tier fee. Verify the receipt at /tasks/verify." };
    },
  }));
}
export { plannedCost };
