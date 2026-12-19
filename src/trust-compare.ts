// Comparison harness: the same market and the same attacks, ranked by five methods. Pure and deterministic (no randomness, no I/O).
// Synthetic data. It shows how each RANKING RULE behaves under a stated attacker model; it is not a measurement of real users.
import { computeTrust, rank, naiveRank, type PaymentRec, type DisputeRec, type ProviderRec } from "./provider-trust.ts";
import { traceRank } from "./trace-baseline.ts";

export const NOW = Date.parse("2026-12-13T00:00:00Z");
const DAY = 86_400_000;
export const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
export const addr = (p: string, i: number) => "0x" + (p + i.toString(16)).padStart(40, "0");
export const METHODS = ["calls", "volume", "trace-uniform", "trace-mature", "paywave-trust"] as const;
export type Method = (typeof METHODS)[number];

export type Market = { providers: ProviderRec[]; payments: PaymentRec[]; disputes: DisputeRec[] };

/** Honest market: LEGIT (50 buyers, 20 calls each) and three other providers that share a few buyers with LEGIT and have their own audiences. */
export function honestMarket(extraProviders: string[] = []): Market {
  const ids = ["LEGIT", "O1", "O2", "O3", ...extraProviders];
  const providers = ids.map((id, i) => ({ id, wallet: addr("a", i), healthOk: true as boolean | null }));
  const payments: PaymentRec[] = [];
  for (let i = 0; i < 50; i++) {
    const b = addr("1", i);
    for (let j = 0; j < 20; j++) payments.push({ time: iso(20 - j), apiId: "LEGIT", buyer: b, amountMicro: 5000 });
    for (const o of ["O1", "O2", "O3"]) for (let j = 0; j < 6; j++) payments.push({ time: iso(19 - j * 3), apiId: o, buyer: b, amountMicro: 5000 });
  }
  for (const o of ["O1", "O2", "O3"]) for (let i = 0; i < 60; i++) for (let j = 0; j < 3; j++) payments.push({ time: iso(15 - j * 4), apiId: o, buyer: addr("2" + o.slice(1), i), amountMicro: 5000 });
  return { providers, payments, disputes: [] };
}

/** Rank providers with one method. Best first. */
export function rankWith(m: Method, mk: Market): string[] {
  if (m === "calls") return naiveRank(mk.payments, "count");
  if (m === "volume") return naiveRank(mk.payments, "volume");
  if (m === "paywave-trust") return rank(computeTrust(mk.payments, mk.disputes, mk.providers, { now: NOW })).map((s) => s.apiId);
  return traceRank(mk.payments, mk.providers, { now: NOW, seed: m === "trace-uniform" ? "uniform" : "mature" }).map((x) => x.id);
}
export const position = (order: string[], id: string) => { const i = order.indexOf(id); return i < 0 ? order.length + 1 : i + 1; };

/** Attack 1: n fresh wallets each pay SPAM once, today. */
export function withFreshSpam(mk: Market, n: number, micro = 1000): Market {
  const providers = [...mk.providers, { id: "SPAM", wallet: addr("a", 99), healthOk: true as boolean | null }];
  const payments = [...mk.payments]; for (let i = 0; i < n; i++) payments.push({ time: iso(0), apiId: "SPAM", buyer: addr("5", i), amountMicro: micro });
  return { providers, payments, disputes: mk.disputes };
}

/**
 * Attack 2 (adaptive): the attacker waits `ageDays`, then each of k wallets pays SPAM `perWalletMicro` and also pays one honest, independent
 * independent honest provider `perWalletMicro` (spread round-robin over O1, O2 and O3, so no single provider's buyer list overlaps with SPAM's) to look like a normal buyer. Cost to the attacker = k * 2 * perWalletMicro in real payments (plus the waiting time).
 */
export function withAdaptiveAttacker(mk: Market, k: number, ageDays = 20, perWalletMicro = 40_000): Market {
  const providers = [...mk.providers, { id: "SPAM", wallet: addr("a", 99), healthOk: true as boolean | null }];
  const payments = [...mk.payments];
  for (let i = 0; i < k; i++) {
    const b = addr("6", i);
    payments.push({ time: iso(ageDays), apiId: ["O1", "O2", "O3"][i % 3], buyer: b, amountMicro: perWalletMicro });
    payments.push({ time: iso(ageDays - 1), apiId: "SPAM", buyer: b, amountMicro: perWalletMicro });
  }
  return { providers, payments, disputes: mk.disputes };
}

/** Smallest attacker budget (in micro-USD) at which SPAM ranks above LEGIT, or null if not reached within maxWallets. */
export function costToOutrank(m: Method, opts: { maxWallets?: number; perWalletMicro?: number; ageDays?: number } = {}): { wallets: number; costMicro: number } | null {
  const max = opts.maxWallets ?? 3000, per = opts.perWalletMicro ?? 40_000, base = honestMarket();
  const beats = (k: number) => { const o = rankWith(m, withAdaptiveAttacker(base, k, opts.ageDays ?? 20, per)); return position(o, "SPAM") < position(o, "LEGIT"); };
  if (!beats(max)) return null;
  let lo = 0, hi = max; while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (beats(mid)) hi = mid; else lo = mid; }
  return { wallets: hi, costMicro: hi * 2 * per };
}

/** Cold start: NEW is an honest provider with `buyers` genuine, aged buyers (who also use other providers). */
export function withNewHonest(mk: Market, buyers = 5): Market {
  const providers = [...mk.providers, { id: "NEW", wallet: addr("a", 98), healthOk: true as boolean | null }];
  const payments = [...mk.payments]; for (let i = 0; i < buyers; i++) for (let j = 0; j < 3; j++) payments.push({ time: iso(10 - j * 3), apiId: "NEW", buyer: addr("1", i), amountMicro: 5000 });
  return { providers, payments, disputes: mk.disputes };
}

/**
 * Bad provider: BAD has the same number of good-looking, established buyers as LEGIT, but `badShare` of them were given a wrong answer
 * and got an admin-approved refund. Frivolous: FRIV is a good provider hit by `rejected` disputes that the admin rejected.
 */
export function withBadAndFrivolous(mk: Market, badShare = 0.3): Market {
  const providers = [...mk.providers, { id: "BAD", wallet: addr("a", 97), healthOk: true as boolean | null }, { id: "FRIV", wallet: addr("a", 96), healthOk: true as boolean | null }];
  const payments = [...mk.payments], disputes: DisputeRec[] = [];
  for (const id of ["BAD", "FRIV"]) for (let i = 0; i < 50; i++) { const b = addr("1", i); for (let j = 0; j < 20; j++) payments.push({ time: iso(20 - j), apiId: id, buyer: b, amountMicro: 5000 }); }
  for (let i = 0; i < Math.round(50 * badShare); i++) disputes.push({ apiId: "BAD", payer: addr("1", i), time: iso(3), status: "refund_approved" });
  for (let i = 0; i < 15; i++) disputes.push({ apiId: "FRIV", payer: addr("1", 30 + i), time: iso(3), status: "rejected" });
  return { providers, payments, disputes };
}
