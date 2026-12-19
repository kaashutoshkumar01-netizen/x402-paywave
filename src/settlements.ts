// Settlement log: the real on-chain transfer behind each payment, reported by the facilitator.
// The seller fills it from the x402 lifecycle hook onAfterSettle (docs.x402.org/advanced-concepts/lifecycle-hooks):
// ctx.result carries { success, transaction, payer, network }. Pure and testable.
export type Settlement = { time: string; transaction: string; payer: string; network: string; route: string };

export class SettlementLog {
  private items: Settlement[] = [];
  private readonly max: number;
  constructor(max = 200) { this.max = max; }
  add(s: Settlement) {
    this.items.push(s);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
  }
  recent(n = 10): Settlement[] { return this.items.slice(-n).reverse(); }
  has(tx: string) { const t = tx.toLowerCase(); return this.items.some((x) => x.transaction.toLowerCase() === t); }
  get size() { return this.items.length; }
  // Shared between servers: dump() / adopt() let the log live in the database (see src/cluster.ts).
  dump(): string { return JSON.stringify(this.items); }
  adopt(raw: string): void { const d = JSON.parse(raw); this.items = Array.isArray(d) ? d.slice(-this.max) : []; }
}

// Pull what we need out of a hook context without trusting its exact shape.
export function settlementFromHook(ctx: any, nowIso: string): Settlement | null {
  const r = ctx?.result;
  if (!r || r.success === false || !r.transaction) return null;
  return {
    time: nowIso,
    transaction: String(r.transaction),
    payer: String(r.payer ?? "unknown"),
    network: String(r.network ?? "eip155:84532"),
    route: String(ctx?.requirements?.resource ?? ctx?.paymentPayload?.resource?.url ?? ""),
  };
}

// Comma-separated payer blocklist from .env (BLOCKED_PAYERS), compared case-insensitively.
export function parseBlocklist(raw: string | undefined): Set<string> {
  return new Set((raw ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
}
