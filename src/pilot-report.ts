// Pilot report for the classmates test: usage + tester feedback (src/usage-report.ts) + disputes and provider trust.
// Pure. It only reports what is in the records. With no records it says so; it never invents numbers.
import { buildReport, type PaidCall } from "./usage-report.ts";
import type { FeedbackItem } from "./feedback.ts";
import { computeTrust, rank, disputeStats, type DisputeRec } from "./provider-trust.ts";

export type PilotProvider = { id: string; name: string; wallet: string };
export function buildPilotReport(o: { payments: PaidCall[]; feedback: FeedbackItem[]; disputes: DisputeRec[]; providers: PilotProvider[]; now?: number; generatedAt?: string }): string {
  const L: string[] = [buildReport({ payments: o.payments, feedback: o.feedback, title: "Paywave pilot report (students and developers)", generatedAt: o.generatedAt }).trimEnd(), ""];
  const gw = o.payments.filter((p) => p.route.startsWith("/gw/")).map((p) => ({ time: p.time, apiId: p.route.slice(4), buyer: p.buyer, amountMicro: p.priceMicro }));
  const ds = disputeStats(o.disputes);
  L.push("## Disputes and refunds", "");
  if (!o.disputes.length) L.push(gw.length ? `No disputes were filed in ${gw.length} provider-API calls.` : "No provider-API calls and no disputes yet.", "");
  else {
    L.push("| Measure | Value |", "|---|---|", `| Disputes filed | ${ds.total} |`, `| Refund approved | ${ds.approved} |`, `| Rejected | ${ds.rejected} |`, `| Still open | ${ds.pending} |`,
      `| Approved share of decided disputes | ${ds.approvedShareOfDecided === null ? "-" : ds.approvedShareOfDecided + "%"} |`, `| Disputes per 100 provider-API calls | ${gw.length ? (ds.total / gw.length * 100).toFixed(1) : "-"} |`, "");
  }
  L.push("## Provider trust (from this pilot's records)", "");
  if (!o.providers.length) L.push("No published provider APIs.", "");
  else {
    const names = new Map(o.providers.map((p) => [p.id, p.name]));
    const sc = rank(computeTrust(gw, o.disputes, o.providers.map((p) => ({ id: p.id, wallet: p.wallet })), { now: o.now }));
    L.push("| Provider | Trust | Level | Proven / unproven buyers | Refunds | Open disputes |", "|---|---|---|---|---|---|");
    for (const s of sc) L.push(`| ${names.get(s.apiId) ?? s.apiId} | ${s.trust} | ${s.level} | ${s.provenBuyers} / ${s.unprovenBuyers} | ${s.refunds} | ${s.pendingDisputes} |`);
    L.push("", "A pilot of a few classmates over a few days gives mostly `new` or `building` levels. That is expected: the score needs wallet age and spend, so it cannot look confident on a short, small test.", "");
  }
  L.push("## What this report does not show", "", "- It is a small pilot on a test network with test money. It does not show how the system behaves at scale or with strangers.", "- Testers are classmates and may be more forgiving than real users.", "");
  return L.join("\n");
}
