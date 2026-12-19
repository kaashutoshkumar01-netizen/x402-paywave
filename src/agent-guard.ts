// Safety rules for an AUTONOMOUS buyer (an AI agent that pays by itself).
// 1. validateChallenge: a 402 is just text from a server. Before signing, check network, token, recipient, amount, timeout, scheme against a policy.
// 2. HostBudget: a daily cap PER HOST, so one hostile or buggy server cannot spend the whole budget.
// 3. AttemptTracker: if a payment was signed but the answer never arrived, the state is "unknown". The agent must look at the chain
//    (or ask the seller) and NEVER pay the same thing again automatically.
export type Requirements = { scheme?: string; network?: string; asset?: string; amount?: string | number; payTo?: string; maxTimeoutSeconds?: number };
export type AgentPolicy = {
  allowedNetworks?: string[]; // e.g. ["eip155:84532"]; empty/undefined = any
  allowedAssets?: string[];   // token addresses (case-insensitive)
  allowedPayTo?: string[];    // recipient wallets you trust; empty/undefined = any (the seller may use provider wallets)
  maxAmountMicro?: number;
  maxTimeoutSeconds?: number; // refuse authorizations that stay valid for a long time
  allowedSchemes?: string[];  // default ["exact"]
};
export type Verdict = { ok: true } | { ok: false; reason: string };

const lc = (a?: string[]) => (a ?? []).map((x) => x.toLowerCase());
export function validateChallenge(r: Requirements, p: AgentPolicy): Verdict {
  const schemes = p.allowedSchemes?.length ? p.allowedSchemes : ["exact"];
  if (!r.scheme || !schemes.includes(r.scheme)) return { ok: false, reason: `scheme "${r.scheme}" is not allowed` };
  if (p.allowedNetworks?.length && !p.allowedNetworks.includes(String(r.network))) return { ok: false, reason: `network "${r.network}" is not on your allow-list` };
  if (p.allowedAssets?.length && !lc(p.allowedAssets).includes(String(r.asset ?? "").toLowerCase())) return { ok: false, reason: `token ${r.asset} is not on your allow-list` };
  if (p.allowedPayTo?.length && !lc(p.allowedPayTo).includes(String(r.payTo ?? "").toLowerCase())) return { ok: false, reason: `recipient ${r.payTo} is not on your allow-list` };
  const amt = Number(r.amount);
  if (!Number.isFinite(amt) || amt < 0) return { ok: false, reason: "amount is missing or invalid" };
  if (p.maxAmountMicro !== undefined && amt > p.maxAmountMicro) return { ok: false, reason: `amount ${amt} is above your cap of ${p.maxAmountMicro}` };
  if (p.maxTimeoutSeconds !== undefined && Number(r.maxTimeoutSeconds ?? 0) > p.maxTimeoutSeconds) return { ok: false, reason: `authorization stays valid for ${r.maxTimeoutSeconds}s (your limit is ${p.maxTimeoutSeconds}s)` };
  return { ok: true };
}

export function policyFromEnv(env: Record<string, string | undefined>, maxPerCallUsd: string): AgentPolicy {
  const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return {
    allowedNetworks: list(env.AGENT_ALLOWED_NETWORKS), allowedAssets: list(env.AGENT_ALLOWED_ASSETS), allowedPayTo: list(env.AGENT_ALLOWED_PAYTO),
    maxAmountMicro: Math.floor(Number(maxPerCallUsd) * 1_000_000), maxTimeoutSeconds: Number(env.AGENT_MAX_TIMEOUT_SECONDS ?? 600),
  };
}

export class HostBudget {
  private spent = new Map<string, { day: string; micro: number }>();
  private readonly capMicro: number; private readonly today: () => string;
  constructor(capMicro: number, today: () => string = () => new Date().toISOString().slice(0, 10)) { this.capMicro = capMicro; this.today = today; }
  check(host: string, micro: number): Verdict {
    const s = this.spent.get(host);
    const used = s && s.day === this.today() ? s.micro : 0;
    return used + micro > this.capMicro ? { ok: false, reason: `host ${host} would exceed its daily cap (${used + micro} > ${this.capMicro} micro-USD)` } : { ok: true };
  }
  record(host: string, micro: number) {
    const day = this.today(), s = this.spent.get(host);
    this.spent.set(host, { day, micro: (s && s.day === day ? s.micro : 0) + micro });
  }
}

export type AttemptState = "signed" | "completed" | "unknown";
export class AttemptTracker {
  private items = new Map<string, { state: AttemptState; at: number }>();
  // key identifies the thing being bought (method + URL). A new attempt is refused while an earlier one is "unknown".
  begin(key: string, now = Date.now()): Verdict {
    if (this.items.get(key)?.state === "unknown") return { ok: false, reason: "an earlier payment for this request may have gone through (no answer was received). Check the chain or ask the seller before paying again" };
    this.items.set(key, { state: "signed", at: now }); return { ok: true };
  }
  complete(key: string) { this.items.set(key, { state: "completed", at: Date.now() }); }
  // The payment was signed but the answer never arrived.
  lost(key: string) { if (this.items.get(key)?.state === "signed") this.items.set(key, { state: "unknown", at: Date.now() }); }
  resolve(key: string) { this.items.delete(key); } // the human (or a chain check) settled the question
  state(key: string): AttemptState | undefined { return this.items.get(key)?.state; }
  unknown(): string[] { return [...this.items].filter(([, v]) => v.state === "unknown").map(([k]) => k); }
}
