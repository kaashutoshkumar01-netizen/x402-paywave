// Independent on-chain audit of settlements.
// The facilitator says "settled, here is the transaction". Paywave does not take that on trust: for every reported settlement it
// re-reads the chain and checks token, recipient (the seller wallet, or the provider's wallet for /gw/<id> routes) and amount.
// States: verified | mismatch (mined but wrong) | reverted | not_found (yet) | error (RPC down: state unchanged).
import { checkTransfer, type Receipt, type TxCheck } from "./verifytx.ts";
import type { Settlement } from "./settlements.ts";

export type AuditState = "verified" | "mismatch" | "reverted" | "not_found" | "error";
export type AuditRow = { transaction: string; route: string; payer: string; state: AuditState; recipient: string; expectedMicro: number; paidMicro: number | null; checkedAt: string; detail: string };

export type AuditDeps = {
  receiptFor: (tx: string) => Promise<Receipt | null>; // throws if the RPC fails
  token: string;
  sellerWallet: string;
  providerWallet: (apiId: string) => string | null;
  expectedMicro: (s: Settlement) => number; // from Paywave's own payment log; 1 if unknown
  now?: () => number;
};

// Which wallet should have been paid for this route?
export function routePath(route: string): string { try { return new URL(route).pathname; } catch { return route.startsWith("/") ? route : ""; } }
export function recipientFor(route: string, d: Pick<AuditDeps, "sellerWallet" | "providerWallet">): string {
  const m = /^\/gw\/([^/?#]+)/.exec(routePath(route));
  return (m && d.providerWallet(decodeURIComponent(m[1]))) || d.sellerWallet;
}

export async function auditOne(s: Settlement, d: AuditDeps): Promise<AuditRow> {
  const checkedAt = new Date((d.now ?? Date.now)()).toISOString();
  const recipient = recipientFor(s.route, d), expectedMicro = Math.max(1, d.expectedMicro(s));
  const base = { transaction: s.transaction, route: routePath(s.route) || s.route, payer: s.payer, recipient, expectedMicro, paidMicro: null as number | null, checkedAt };
  let r: Receipt | null;
  try { r = await d.receiptFor(s.transaction); } catch (e) { return { ...base, state: "error", detail: `chain RPC failed: ${(e as Error).message}` }; }
  const c: TxCheck = checkTransfer(r, { token: d.token, to: recipient, minMicro: expectedMicro });
  if (!r) return { ...base, state: "not_found", detail: "no receipt on this chain yet" };
  if (r.status !== "success") return { ...base, state: "reverted", detail: `transaction ${r.status}` };
  const bad = c.checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`);
  return { ...base, paidMicro: c.amountMicro, state: c.ok ? "verified" : "mismatch", detail: c.ok ? "token, recipient and amount match the chain" : bad.join("; ") };
}

// Keeps the latest result per transaction. Verified rows are final (chain history does not change); other states are re-checked.
export class Auditor {
  private rows = new Map<string, AuditRow>();
  private readonly max: number;
  constructor(max = 500) { this.max = max; }
  async run(list: Settlement[], d: AuditDeps, opts: { maxPerRun?: number } = {}): Promise<{ checked: number }> {
    let checked = 0;
    for (const s of list) {
      const key = s.transaction.toLowerCase();
      if (this.rows.get(key)?.state === "verified") continue;
      if (checked >= (opts.maxPerRun ?? 25)) break;
      this.rows.set(key, await auditOne(s, d)); checked++;
    }
    if (this.rows.size > this.max) for (const k of [...this.rows.keys()].slice(0, this.rows.size - this.max)) this.rows.delete(k);
    return { checked };
  }
  all(): AuditRow[] { return [...this.rows.values()].reverse(); }
  summary() {
    const c = { verified: 0, mismatch: 0, reverted: 0, not_found: 0, error: 0 };
    for (const r of this.rows.values()) c[r.state]++;
    return { ...c, total: this.rows.size };
  }
  // "degraded" only for real contradictions between the facilitator and the chain.
  health(): { state: "ok" | "degraded" | "off"; detail: string } {
    const s = this.summary();
    if (!s.total) return { state: "off", detail: "no settlements to audit yet" };
    if (s.mismatch || s.reverted) return { state: "degraded", detail: `${s.mismatch + s.reverted} settlement(s) do not match the chain` };
    return { state: "ok", detail: `${s.verified}/${s.total} settlements re-verified on-chain${s.not_found ? `, ${s.not_found} not mined yet` : ""}` };
  }
}
