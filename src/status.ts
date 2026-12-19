// Health checks, request statistics and alert notifications. Pure (no I/O of its own except the injected fetch), so it is unit-tested.
export type CheckState = "ok" | "degraded" | "down" | "off";
export type Check = { name: string; state: CheckState; ms?: number; detail?: string; critical?: boolean };

/** Overall state: "down" when a critical check is down, "degraded" when anything is down/degraded, else "ok". "off" checks are ignored. */
export function overall(checks: Check[]): "ok" | "degraded" | "down" {
  let worst: "ok" | "degraded" | "down" = "ok";
  for (const c of checks) {
    if (c.state === "off" || c.state === "ok") continue;
    if (c.state === "down" && c.critical) return "down";
    worst = "degraded";
  }
  return worst;
}

/** Runs one check with a time limit. A throw or a timeout is "down". `detail` is a fixed short text, never an error message with URLs or keys. */
export async function timed(name: string, fn: () => Promise<boolean | { ok: boolean; detail?: string }>, opt: { timeoutMs?: number; critical?: boolean; downDetail?: string } = {}): Promise<Check> {
  const t0 = Date.now();
  try {
    const r = await Promise.race([fn(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), opt.timeoutMs ?? 4000))]);
    const ok = typeof r === "boolean" ? r : r.ok;
    const detail = typeof r === "boolean" ? undefined : r.detail;
    return { name, state: ok ? "ok" : "down", ms: Date.now() - t0, detail: ok ? detail : (detail ?? opt.downDetail ?? "check failed"), critical: opt.critical };
  } catch (e) {
    return { name, state: "down", ms: Date.now() - t0, detail: (e as Error).message === "timeout" ? "timed out" : (opt.downDetail ?? "unreachable"), critical: opt.critical };
  }
}

/** Rolling window of recent requests: error rate and latency percentiles. */
export class RequestStats {
  private ring: { t: number; status: number; ms: number }[] = [];
  private readonly max: number;
  constructor(max = 2000) { this.max = max; }
  record(status: number, ms: number, now = Date.now()): void {
    this.ring.push({ t: now, status, ms });
    if (this.ring.length > this.max) this.ring.splice(0, this.ring.length - this.max);
  }
  snapshot(windowMs = 5 * 60_000, now = Date.now()) {
    const rows = this.ring.filter((r) => now - r.t <= windowMs);
    const lat = rows.map((r) => r.ms).sort((a, b) => a - b);
    const pct = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : 0);
    const e5 = rows.filter((r) => r.status >= 500).length;
    return {
      windowSec: Math.round(windowMs / 1000), total: rows.length,
      ok: rows.filter((r) => r.status < 400).length, client4xx: rows.filter((r) => r.status >= 400 && r.status < 500).length,
      paymentRequired402: rows.filter((r) => r.status === 402).length, server5xx: e5,
      errorRate: rows.length ? Math.round((e5 / rows.length) * 1000) / 1000 : 0, p50ms: pct(0.5), p95ms: pct(0.95),
    };
  }
}

export type Send = (text: string) => Promise<void>;
/** Sends an alert when a check has been bad for `failAfter` observations in a row, and one message when it recovers. */
export class AlertNotifier {
  private bad = new Map<string, number>();
  private alerted = new Map<string, number>(); // name -> time of the alert
  private readonly send: Send;
  private readonly o: { failAfter?: number; cooldownMs?: number };
  constructor(send: Send, o: { failAfter?: number; cooldownMs?: number } = {}) { this.send = send; this.o = o; }
  async observe(checks: Check[], now = Date.now()): Promise<string[]> {
    const sent: string[] = [];
    const failAfter = this.o.failAfter ?? 2, cooldown = this.o.cooldownMs ?? 5 * 60_000;
    for (const c of checks) {
      if (c.state === "off") continue;
      if (c.state === "ok") {
        this.bad.set(c.name, 0);
        if (this.alerted.has(c.name)) { this.alerted.delete(c.name); sent.push(`RECOVERED: ${c.name} is ok again.`); }
        continue;
      }
      const n = (this.bad.get(c.name) ?? 0) + 1; this.bad.set(c.name, n);
      const last = this.alerted.get(c.name);
      if (n >= failAfter && last === undefined) { this.alerted.set(c.name, now); sent.push(`ALERT: ${c.name} is ${c.state}${c.detail ? " (" + c.detail + ")" : ""}.`); }
      else if (n >= failAfter && last !== undefined && now - last >= cooldown * 12) { this.alerted.set(c.name, now); sent.push(`STILL ${c.state.toUpperCase()}: ${c.name}${c.detail ? " (" + c.detail + ")" : ""}.`); }
    }
    for (const m of sent) { try { await this.send(`[Paywave] ${m}`); } catch { /* an alert failure must never break the server */ } }
    return sent;
  }
}

/** Webhook sender for Slack, Discord or any JSON endpoint. https only (plain http only for localhost). Sends {text, content}. */
export function webhookSender(url: string, fetchImpl: typeof fetch = fetch): Send {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error("ALERT_WEBHOOK_URL is not a valid URL"); }
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new Error("ALERT_WEBHOOK_URL must be https (http only for localhost)");
  return async (text) => {
    const r = await fetchImpl(u.toString(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`webhook answered ${r.status}`);
  };
}
