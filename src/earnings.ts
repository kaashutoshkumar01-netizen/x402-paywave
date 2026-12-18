// One honest answer to "how much did we earn?". The dashboard used to show a total from the payment LOG and a
// separate "verified revenue" from the database, and they could disagree. This compares every source we have and
// says which one is shown and why any gap exists. Pure, testable.
export type EarningsInput = {
  logMicro: number;              // sum of the payment log (what the dashboard counted before)
  ledgerMicro: number;           // sum of the Merkle audit ledger (blocks + pending)
  verifiedMicro: number | null;  // revenue the database marked as verified on chain (null when no database)
  failedMicro?: number;          // failed payment attempts retained in the audit trail, excluded from earnings
  chain: { settled: number; pending: number; failed: number; settledMicro: number };
};
export type EarningsView = {
  primaryMicro: number; primarySource: "verified" | "ledger";
  logUsd: number; ledgerUsd: number; verifiedUsd: number | null;
  chainPay: { settled: number; pending: number; failed: number; settledUsd: number };
  ok: boolean; notes: string[];
};
const usd = (m: number) => "$" + (m / 1e6).toFixed(4);

export function reconcileEarnings(i: EarningsInput): EarningsView {
  const failedMicro = Math.max(0, i.failedMicro ?? 0);
  const eligibleLogMicro = Math.max(0, i.logMicro - failedMicro);
  const eligibleLedgerMicro = Math.max(0, i.ledgerMicro - failedMicro);
  const primarySource = i.verifiedMicro !== null ? "verified" : "ledger";
  const primaryMicro = i.verifiedMicro ?? eligibleLedgerMicro;
  const figures = [eligibleLogMicro, eligibleLedgerMicro, ...(i.verifiedMicro !== null ? [i.verifiedMicro] : [])];
  const ok = figures.every((f) => f === figures[0]) && i.chain.pending === 0;
  const notes: string[] = [];
  if (failedMicro) notes.push(`${usd(failedMicro)} from failed payment attempts is excluded from earnings; original payment and audit records are retained.`);
  if (eligibleLogMicro > eligibleLedgerMicro) notes.push(`The payment log has ${usd(eligibleLogMicro - eligibleLedgerMicro)} more than the audit ledger: older payments, simulated demo transfers or synced records that were never sealed into the ledger.`);
  if (eligibleLedgerMicro > eligibleLogMicro) notes.push(`The audit ledger has ${usd(eligibleLedgerMicro - eligibleLogMicro)} more than the payment log.`);
  if (i.verifiedMicro !== null && i.verifiedMicro < eligibleLedgerMicro) notes.push(`${usd(eligibleLedgerMicro - i.verifiedMicro)} in the ledger is not verified on chain yet.`);
  if (i.verifiedMicro !== null && i.verifiedMicro > eligibleLedgerMicro) notes.push(`${usd(i.verifiedMicro - eligibleLedgerMicro)} is verified in the database but missing from the eligible ledger.`);
  if (i.chain.pending) notes.push(`${i.chain.pending} wallet payment(s) are waiting for chain confirmation and are not counted yet.`);
  if (i.chain.failed) notes.push(`${i.chain.failed} wallet payment(s) failed and are not counted.`);
  return { primaryMicro, primarySource, logUsd: eligibleLogMicro / 1e6, ledgerUsd: eligibleLedgerMicro / 1e6, verifiedUsd: i.verifiedMicro === null ? null : i.verifiedMicro / 1e6,
    chainPay: { settled: i.chain.settled, pending: i.chain.pending, failed: i.chain.failed, settledUsd: i.chain.settledMicro / 1e6 }, ok, notes };
}
