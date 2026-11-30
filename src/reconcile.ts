// Settlement reconciliation. A timeout from the facilitator must NEVER trigger a second payment:
// we look at the chain for the ORIGINAL transaction instead. Pure decision + a runner over the store.
import type { PendingPayment, PgStore } from "./store.ts";
import type { TxCheck } from "./verifytx.ts";

export const RECONCILING_AFTER_MS = 2 * 60_000;
export const FAIL_AFTER_MS = 30 * 60_000;

export type Decision = { status: "settled" | "failed" | "reconciling" | "pending"; verified?: boolean };

// check: null = the chain could not be queried (leave it alone); otherwise the result of checkTransfer.
export function decide(p: { txHash: string | null; ageMs: number }, check: TxCheck | null): Decision {
  if (!p.txHash) {
    if (p.ageMs >= FAIL_AFTER_MS) return { status: "failed" };
    if (p.ageMs >= RECONCILING_AFTER_MS) return { status: "reconciling" };
    return { status: "pending" };
  }
  if (check === null) return { status: "pending" };
  if (check.ok) return { status: "settled", verified: true };
  const missing = check.checks.find((c) => c.name === "Transaction exists");
  if (missing && !missing.ok) return p.ageMs >= FAIL_AFTER_MS ? { status: "failed", verified: false } : { status: "reconciling" }; // not mined yet
  return { status: "failed", verified: false }; // mined but wrong token/recipient/amount or reverted
}

export async function reconcile(store: PgStore, checkFor: (p: PendingPayment) => Promise<TxCheck | null>): Promise<{ settled: number; failed: number; waiting: number }> {
  const out = { settled: 0, failed: 0, waiting: 0 };
  for (const p of await store.pending()) {
    const check = p.txHash ? await checkFor(p).catch(() => null) : null;
    const d = decide(p, check);
    if (p.txHash && d.verified !== undefined) await store.markVerified(p.txHash, d.verified, check);
    if (d.status !== "pending") await store.setStatus(p.id, d.status);
    if (d.status === "settled") out.settled++; else if (d.status === "failed") out.failed++; else out.waiting++;
  }
  return out;
}
