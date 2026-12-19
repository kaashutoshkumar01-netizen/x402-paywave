// A TraceRank-STYLE baseline, used only to compare against Paywave's trust score in simulations (scripts/trust-compare.ts).
// Written from the idea in the TraceRank abstract (Shi et al. 2025): payments are endorsements, reputation is seeded and PROPAGATED through
// payment flows, weighted by value and recency. This is OUR re-implementation of that idea, not the authors' code or exact algorithm,
// so numbers from it say how "propagation of seeded reputation" behaves here, not how TraceRank itself performs.
import type { PaymentRec, ProviderRec } from "./provider-trust.ts";

const DAY = 86_400_000;
const lc = (s: string) => s.toLowerCase();

export type TraceConfig = {
  now?: number; halfLifeDays?: number; damping?: number; iterations?: number;
  // Which wallets start with reputation. "uniform": every wallet equally. "mature": only wallets with enough age and real spend
  // (a proxy for "precomputed reputation metrics"). A seed function may also be passed in.
  seed?: "uniform" | "mature" | ((wallet: string, ageDays: number, spendMicro: number) => number);
  matureDays?: number; matureSpendMicro?: number;
};

/** Returns provider ids ordered best first, with the reputation value of each provider wallet. */
export function traceRank(payments: PaymentRec[], providers: ProviderRec[], cfg: TraceConfig = {}): { id: string; rep: number }[] {
  const now = cfg.now ?? Date.now(), half = cfg.halfLifeDays ?? 45, d = cfg.damping ?? 0.85, iters = cfg.iterations ?? 30;
  const matureDays = cfg.matureDays ?? 14, matureSpend = cfg.matureSpendMicro ?? 40_000;
  const walletOf = new Map(providers.map((p) => [p.id, lc(p.wallet)]));
  const decay = (iso: string) => Math.pow(0.5, Math.max(0, now - Date.parse(iso)) / DAY / half);

  const first = new Map<string, number>(), spend = new Map<string, number>();
  const edges = new Map<string, Map<string, number>>(); // payer -> payee wallet -> weight
  for (const p of payments) {
    const from = lc(p.buyer), to = walletOf.get(p.apiId); if (!to || from === to || /^0x0+$/.test(from)) continue;
    first.set(from, Math.min(first.get(from) ?? Infinity, Date.parse(p.time)));
    spend.set(from, (spend.get(from) ?? 0) + p.amountMicro);
    const m = edges.get(from) ?? edges.set(from, new Map()).get(from)!;
    m.set(to, (m.get(to) ?? 0) + (p.amountMicro / 1e6) * decay(p.time));
  }
  const nodes = new Set<string>([...walletOf.values()]); for (const [a, m] of edges) { nodes.add(a); for (const b of m.keys()) nodes.add(b); }
  const seedFn = typeof cfg.seed === "function" ? cfg.seed
    : cfg.seed === "mature" ? (_w: string, age: number, sp: number) => (age >= matureDays && sp >= matureSpend ? 1 : 0)
    : () => 1;
  const seed = new Map<string, number>(); let total = 0;
  for (const n of nodes) { const age = first.has(n) ? (now - first.get(n)!) / DAY : 0; const s = seedFn(n, age, spend.get(n) ?? 0); seed.set(n, s); total += s; }
  if (total <= 0) return providers.map((p) => ({ id: p.id, rep: 0 }));
  for (const [n, s] of seed) seed.set(n, s / total);
  let r = new Map(seed);
  for (let i = 0; i < iters; i++) {
    const next = new Map<string, number>(); for (const n of nodes) next.set(n, (1 - d) * (seed.get(n) ?? 0));
    for (const [from, m] of edges) {
      const out = [...m.values()].reduce((a, b) => a + b, 0); if (!out) continue;
      for (const [to, w] of m) next.set(to, (next.get(to) ?? 0) + d * (r.get(from) ?? 0) * (w / out));
    }
    r = next;
  }
  return providers.map((p) => ({ id: p.id, rep: r.get(walletOf.get(p.id)!) ?? 0 })).sort((a, b) => b.rep - a.rep || a.id.localeCompare(b.id));
}
