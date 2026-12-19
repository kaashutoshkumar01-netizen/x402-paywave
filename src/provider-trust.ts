// Delivery-anchored trust score for API providers. Pure, deterministic, no I/O: pass the records in, get scores out.
//
// What it uses (all of it is settlement-grounded: a record exists only because a real paid call was logged):
//   paid calls (buyer, provider, amount, time), dispute outcomes decided by an admin, provider health.
// Design rules, each one answers a known failure of payment-based reputation:
//   1. Count and volume are NOT trust. A wallet's weight comes from its OWN history (age, spend, independent providers it paid), never
//      from who it paid or who paid it, so influence is not propagated through a graph that an attacker can fill (no recursion).
//   2. Unproven wallets (weight < 0.35) share ONE small pool of influence per provider: 10,000 fresh wallets count like a handful.
//   3. One wallet's influence per provider is capped (saturating), so wash trading by a few wallets stays bounded.
//   4. Self-payments and reciprocal payments (A pays B, B pays A) are excluded. Payers that only ever pay providers with near-identical
//      buyer sets (a ring) get no credit for those providers as "independent breadth".
//   5. A refund approved by an admin is strong negative evidence. Disputes the admin REJECTED never hurt the provider; they lower the
//      weight of the payer who filed them (frivolous disputes).
//   6. The score is a conservative lower bound (Beta posterior), so little evidence cannot look like a great score. New providers get a
//      small, capped exploration bonus in rank() so they can still be found.
// Limits (said plainly): an attacker who really spends money across several independent providers for weeks CAN still buy influence;
// the design makes that cost real money and time, it does not make it impossible. Tested with the attack simulations in test/trust.test.ts.

export type PaymentRec = { time: string; apiId: string; buyer: string; amountMicro: number };
export type DisputeRec = { apiId: string; payer: string; time: string; status: "open" | "provider_responded" | "refund_approved" | "rejected" };
export type ProviderRec = { id: string; wallet: string; healthOk?: boolean | null };
export type TrustLevel = "new" | "building" | "established" | "flagged";
export type TrustScore = {
  apiId: string; trust: number; mean: number; evidence: number; level: TrustLevel;
  buyers: number; provenBuyers: number; unprovenBuyers: number; repeatBuyers: number;
  refunds: number; pendingDisputes: number; excluded: { self: number; reciprocal: number };
  explanation: string[];
};
export type TrustConfig = { now?: number; halfLifeDays?: number; unprovenPoolCap?: number; perBuyerCap?: number; provenAt?: number; explore?: number; ringMinBuyers?: number };
const DAY = 86_400_000;
const lc = (s: string) => s.toLowerCase();
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function computeTrust(payments: PaymentRec[], disputes: DisputeRec[], providers: ProviderRec[], cfg: TrustConfig = {}): TrustScore[] {
  const now = cfg.now ?? Date.now(), half = cfg.halfLifeDays ?? 45, poolCap = cfg.unprovenPoolCap ?? 3, perBuyerCap = cfg.perBuyerCap ?? 2, provenAt = cfg.provenAt ?? 0.35, ringMin = cfg.ringMinBuyers ?? 20; // ring detection needs a population big enough for overlap to be suspicious
  const wallets = new Map(providers.map((p) => [p.id, lc(p.wallet)]));
  const walletOwner = new Map(providers.map((p) => [lc(p.wallet), p.id]));
  const decay = (iso: string) => Math.pow(0.5, Math.max(0, now - Date.parse(iso)) / DAY / half);

  // who paid whom (per provider), and each wallet's own history
  const buyersOf = new Map<string, Set<string>>();
  const byBuyer = new Map<string, PaymentRec[]>();
  for (const p of payments) {
    const b = lc(p.buyer); if (!b || /^0x0+$/.test(b)) continue;
    (buyersOf.get(p.apiId) ?? buyersOf.set(p.apiId, new Set()).get(p.apiId)!).add(b);
    (byBuyer.get(b) ?? byBuyer.set(b, []).get(b)!).push(p);
  }
  const rejectedBy = new Map<string, number>();
  for (const d of disputes) if (d.status === "rejected") rejectedBy.set(lc(d.payer), (rejectedBy.get(lc(d.payer)) ?? 0) + 1);
  const jaccard = (a: Set<string>, b: Set<string>) => { let i = 0; for (const x of a) if (b.has(x)) i++; const u = a.size + b.size - i; return u ? i / u : 0; };

  function weight(b: string, target: string): number {
    const mine = byBuyer.get(b) ?? [];
    if (!mine.length) return 0;
    const ageDays = (now - Math.min(...mine.map((p) => Date.parse(p.time)))) / DAY;
    const total = mine.reduce((s, p) => s + p.amountMicro, 0);
    const T = buyersOf.get(target) ?? new Set<string>();
    const independent = new Set<string>();
    for (const p of mine) {
      if (p.apiId === target) continue;
      const q = buyersOf.get(p.apiId); if (!q) continue;
      if (T.size >= ringMin && q.size >= ringMin && jaccard(T, q) >= 0.5) continue; // a provider with a near-identical buyer set: possibly the same ring
      independent.add(p.apiId);
    }
    const age = clamp01(ageDays / 14), breadth = clamp01(independent.size / 3), spend = clamp01(total / 100_000); // $0.10 of real spend
    // Breadth (independent providers) gates the weight: age and spend alone can be bought by a ring that pays only itself.
    let w = (0.25 + 0.75 * breadth) * (0.5 * age + 0.5 * spend);
    w /= 1 + (rejectedBy.get(b) ?? 0); // frivolous disputes
    if (walletOwner.has(b) && walletOwner.get(b) !== target) w = Math.min(w, 0.3); // a provider's own wallet paying others
    return clamp01(w);
  }

  const out: TrustScore[] = [];
  for (const prov of providers) {
    const wallet = wallets.get(prov.id)!;
    const myPays = payments.filter((p) => p.apiId === prov.id);
    const excluded = { self: 0, reciprocal: 0 };
    const perBuyer = new Map<string, PaymentRec[]>();
    for (const p of myPays) {
      const b = lc(p.buyer); if (!b || /^0x0+$/.test(b)) continue;
      if (b === wallet) { excluded.self++; continue; }
      const theirId = walletOwner.get(b); // buyer is another provider's wallet: does that provider's buyer side pay me back?
      if (theirId && (byBuyer.get(wallet) ?? []).some((q) => q.apiId === theirId)) { excluded.reciprocal++; continue; }
      (perBuyer.get(b) ?? perBuyer.set(b, []).get(b)!).push(p);
    }
    let provenGood = 0, unprovenGood = 0, proven = 0, unproven = 0, repeat = 0;
    for (const [b, ps] of perBuyer) {
      const w = weight(b, prov.id);
      const v = ps.reduce((s, p) => s + decay(p.time) * (Math.log1p(p.amountMicro / 100) / Math.log1p(10_000)), 0);
      const c = w * (1 - Math.exp(-v / 3)) * perBuyerCap; // saturating: one wallet can never dominate
      const days = new Set(ps.map((p) => p.time.slice(0, 10)));
      const retained = days.size >= 2 ? 0.5 * w : 0;
      if (days.size >= 2) repeat++;
      if (w >= provenAt) { provenGood += c + retained; proven++; } else { unprovenGood += c + retained; unproven++; }
    }
    const good = provenGood + Math.min(unprovenGood, poolCap);
    let bad = 0, refunds = 0, pending = 0;
    for (const d of disputes) {
      if (d.apiId !== prov.id) continue;
      const dw = decay(d.time);
      if (d.status === "refund_approved") { bad += 4 * Math.max(weight(lc(d.payer), prov.id), 0.5) * dw; refunds++; }
      else if (d.status === "open" || d.status === "provider_responded") { bad += 0.5 * Math.max(weight(lc(d.payer), prov.id), 0.3) * dw; pending++; }
    }
    if (prov.healthOk === false) bad += 1;
    const a = 1 + good, b = 1 + bad, n = a + b, mean = a / n, sd = Math.sqrt((a * b) / (n * n * (n + 1)));
    const lower = clamp01(mean - 1.28 * sd), evidence = good + bad;
    const level: TrustLevel = mean < 0.5 && evidence >= 3 ? "flagged" : evidence < 2 ? "new" : evidence < 8 ? "building" : "established";
    const explanation = [
      `${proven} proven and ${unproven} unproven paying wallets (unproven wallets share one small influence pool).`,
      `${repeat} wallets came back on another day.`,
      refunds ? `${refunds} refund(s) approved by an admin.` : "No approved refunds.",
      ...(excluded.self || excluded.reciprocal ? [`Ignored ${excluded.self} self-payment(s) and ${excluded.reciprocal} reciprocal payment(s).`] : []),
      ...(prov.healthOk === false ? ["The last health check failed."] : []),
    ];
    out.push({ apiId: prov.id, trust: Math.round(lower * 100), mean: Math.round(mean * 1000) / 1000, evidence: Math.round(evidence * 100) / 100, level, buyers: perBuyer.size, provenBuyers: proven, unprovenBuyers: unproven, repeatBuyers: repeat, refunds, pendingDisputes: pending, excluded, explanation });
  }
  return out;
}

/** Order for the marketplace. Conservative score plus a small, capped bonus for providers with little evidence, so newcomers are still seen. */
export function rank(scores: TrustScore[], cfg: { explore?: number } = {}): TrustScore[] {
  const bonus = cfg.explore ?? 12;
  const key = (s: TrustScore) => s.trust + (s.level === "flagged" ? -50 : s.evidence < 8 ? bonus * (1 - s.evidence / 8) : 0);
  return [...scores].sort((x, y) => key(y) - key(x) || y.evidence - x.evidence || x.apiId.localeCompare(y.apiId));
}

/** The naive rankings that papers show are easy to attack. Kept here only so tests and the demo can compare. */
export const naiveRank = (payments: PaymentRec[], by: "count" | "volume") => {
  const m = new Map<string, number>();
  for (const p of payments) m.set(p.apiId, (m.get(p.apiId) ?? 0) + (by === "count" ? 1 : p.amountMicro));
  return [...m].sort((a, b) => b[1] - a[1]).map(([id]) => id);
};

/** Counts only, for the /trust page and the pilot report. */
export function disputeStats(disputes: DisputeRec[]) {
  const c = { total: disputes.length, approved: 0, rejected: 0, pending: 0 };
  for (const d of disputes) { if (d.status === "refund_approved") c.approved++; else if (d.status === "rejected") c.rejected++; else c.pending++; }
  const decided = c.approved + c.rejected;
  return { ...c, approvedShareOfDecided: decided ? Math.round((c.approved / decided) * 1000) / 10 : null };
}
