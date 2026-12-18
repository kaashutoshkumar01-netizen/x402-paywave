// Disputes between a payer and a provider. The payer proves who they are by signing (same idea as refunds);
// the provider may respond; an admin decides. Approving a dispute creates a refund request the owner pays with
// `npm run refund -- pay <id>`. Pure logic, no network.
export type DisputeStatus = "open" | "provider_responded" | "refund_approved" | "rejected";
export type Dispute = {
  id: number; entryId: number; route: string; apiId: string | null; payer: string; amountMicro: number; reason: string; time: string;
  status: DisputeStatus; providerResponse?: string; providerAt?: string; decisionNote?: string; decidedBy?: string; decidedAt?: string;
};
export const DISPUTE_WINDOW_DAYS = 30;
const ZERO = "0x0000000000000000000000000000000000000000";
export const disputeMessage = (entryId: number, commitment: string) => `paywave-dispute:${entryId}:${commitment}`;
type R<T> = { ok: true; value: T } | { ok: false; error: string };

export class DisputeBook {
  items: Dispute[] = [];
  static load(raw: string | null): DisputeBook { const b = new DisputeBook(); if (raw) b.items = (JSON.parse(raw) as { items: Dispute[] }).items ?? []; return b; }
  dump(): string { return JSON.stringify({ items: this.items }); }
  get(id: number) { return this.items.find((d) => d.id === id); }

  open(entry: { id: number; buyer: string; priceMicro: number; route: string; time: string }, apiId: string | null, reason: string, nowIso: string): R<Dispute> {
    if (!entry.buyer || entry.buyer.toLowerCase() === ZERO) return { ok: false, error: "The payer of this call is unknown." };
    if (!(entry.priceMicro > 0)) return { ok: false, error: "Nothing was paid for this call." };
    const ageDays = (Date.parse(nowIso) - Date.parse(entry.time)) / 86_400_000;
    if (ageDays > DISPUTE_WINDOW_DAYS) return { ok: false, error: `Disputes must be opened within ${DISPUTE_WINDOW_DAYS} days.` };
    const clean = reason.trim();
    if (clean.length < 10 || clean.length > 500) return { ok: false, error: "Describe the problem in 10 to 500 characters." };
    if (this.items.some((d) => d.entryId === entry.id && d.status !== "rejected")) return { ok: false, error: "A dispute for this call already exists." };
    const d: Dispute = { id: this.items.length, entryId: entry.id, route: entry.route, apiId, payer: entry.buyer, amountMicro: entry.priceMicro, reason: clean, time: nowIso, status: "open" };
    this.items.push(d);
    return { ok: true, value: d };
  }
  respond(id: number, text: string, nowIso: string): R<Dispute> {
    const d = this.get(id);
    if (!d) return { ok: false, error: "Unknown dispute." };
    if (d.status !== "open") return { ok: false, error: "This dispute can no longer be answered." };
    const t = text.trim();
    if (t.length < 5 || t.length > 500) return { ok: false, error: "Response must be 5 to 500 characters." };
    d.providerResponse = t; d.providerAt = nowIso; d.status = "provider_responded";
    return { ok: true, value: d };
  }
  decide(id: number, approve: boolean, adminId: string, note: string, nowIso: string): R<Dispute> {
    const d = this.get(id);
    if (!d) return { ok: false, error: "Unknown dispute." };
    if (d.status === "refund_approved" || d.status === "rejected") return { ok: false, error: "Already decided." };
    d.status = approve ? "refund_approved" : "rejected"; d.decisionNote = note.trim().slice(0, 300); d.decidedBy = adminId; d.decidedAt = nowIso;
    return { ok: true, value: d };
  }
  forApis(apiIds: Set<string>) { return this.items.filter((d) => d.apiId && apiIds.has(d.apiId)); }
  // Public view: the payer address is shortened.
  static publicView(d: Dispute) { return { id: d.id, entryId: d.entryId, route: d.route, amountUsd: d.amountMicro / 1e6, payer: d.payer.slice(0, 6) + "..." + d.payer.slice(-4), reason: d.reason, time: d.time, status: d.status, providerResponse: d.providerResponse, decisionNote: d.decisionNote }; }
}
