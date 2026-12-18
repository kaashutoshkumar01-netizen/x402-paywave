// Monitoring: Prometheus text metrics and simple alert rules. Pure functions so they are unit-tested.
export type Snapshot = {
  paidCalls: number; verifiedRevenueMicro: number | null; paymentsByStatus: Record<string, number>;
  publishedApis: number; providers: number; apisUnhealthy: number; oldestPendingMs: number;
  ledgerBlocks: number; ledgerValid: boolean; uptimeSec: number;
};

export function renderMetrics(s: Snapshot): string {
  const g = (name: string, help: string, v: number, labels = "") => `# HELP ${name} ${help}\n# TYPE ${name} gauge\n${name}${labels} ${v}\n`;
  let out = g("paywave_paid_calls", "Paid calls since start or since the log began", s.paidCalls);
  if (s.verifiedRevenueMicro !== null) out += g("paywave_verified_revenue_micro_usd", "Revenue from settled and on-chain verified payments", s.verifiedRevenueMicro);
  out += "# HELP paywave_payments Payments by settlement status\n# TYPE paywave_payments gauge\n";
  for (const [k, v] of Object.entries(s.paymentsByStatus)) out += `paywave_payments{status="${k.replace(/[^a-z_]/g, "")}"} ${v}\n`;
  out += g("paywave_published_apis", "Published provider APIs", s.publishedApis);
  out += g("paywave_providers", "Providers with a published API", s.providers);
  out += g("paywave_apis_unhealthy", "Published APIs failing their last health check", s.apisUnhealthy);
  out += g("paywave_oldest_pending_payment_ms", "Age of the oldest unsettled payment", s.oldestPendingMs);
  out += g("paywave_ledger_blocks", "Sealed audit-ledger blocks", s.ledgerBlocks);
  out += g("paywave_ledger_valid", "1 when the hash chain verifies", s.ledgerValid ? 1 : 0);
  out += g("paywave_uptime_seconds", "Process uptime", s.uptimeSec);
  return out;
}

export type Alert = { level: "critical" | "warning"; message: string };
export function alerts(s: Snapshot): Alert[] {
  const a: Alert[] = [];
  if (!s.ledgerValid) a.push({ level: "critical", message: "Audit ledger hash chain is BROKEN. Stop and investigate." });
  if ((s.paymentsByStatus.failed ?? 0) > 0) a.push({ level: "critical", message: `${s.paymentsByStatus.failed} payment(s) failed on-chain verification (wrong token, recipient or amount, or reverted).` });
  if (s.oldestPendingMs > 10 * 60_000) a.push({ level: "warning", message: `A payment has been unsettled for ${Math.round(s.oldestPendingMs / 60000)} minutes. Check the facilitator and RPC.` });
  if (s.apisUnhealthy > 0) a.push({ level: "warning", message: `${s.apisUnhealthy} published API(s) are failing health checks.` });
  return a;
}
