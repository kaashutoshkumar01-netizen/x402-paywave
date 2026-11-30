// Demand-based pricing. Pure functions, no dependencies, easy to test and to explain.
// Money is kept in micro-USD (1 USD = 1_000_000) so there are no floating-point errors.
// USDC has 6 decimals, so micro-USD maps 1:1 to the smallest USDC unit.

export type Tier = { name: "normal" | "busy" | "surge"; multiplierPct: number };

export const WINDOW_MS = 60_000; // look at the last 60 seconds of paid calls

export function tierFor(callsInWindow: number): Tier {
  if (callsInWindow >= 30) return { name: "surge", multiplierPct: 200 };
  if (callsInWindow >= 10) return { name: "busy", multiplierPct: 150 };
  return { name: "normal", multiplierPct: 100 };
}

export function priceFor(baseMicro: number, tier: Tier): number {
  return Math.round((baseMicro * tier.multiplierPct) / 100);
}

// x402 price strings look like "$0.001500".
export function formatUsd(micro: number): string {
  return "$" + (micro / 1_000_000).toFixed(6);
}

export function parseUsd(price: string): number {
  return Math.round(Number(price.replace("$", "")) * 1_000_000);
}

export function countRecent(times: number[], now: number, windowMs = WINDOW_MS): number {
  return times.filter((t) => now - t <= windowMs).length;
}

// ---- Tier cache -------------------------------------------------------------------------------
// With the official dynamic price function the price is computed on the unpaid 402 round AND again on the
// paid retry. If the tier flipped in between, the signed amount would no longer match. Caching the tier for a
// few seconds keeps both rounds on the same price almost always.
export class TierCache {
  private at = -Infinity;
  private tier: Tier = tierFor(0);
  private readonly ttlMs: number;
  constructor(ttlMs = 5000) { this.ttlMs = ttlMs; }
  get(nowMs: number, compute: () => Tier): Tier {
    if (nowMs - this.at >= this.ttlMs) { this.tier = compute(); this.at = nowMs; }
    return this.tier;
  }
}

// ---- Economics ---------------------------------------------------------------------------------
// A production facilitator may charge per settlement (the CDP facilitator: first 1,000 settlements per month
// free, then $0.001 each; verification and failed settles are not billed). Net revenue per call = price - fee.
export function netAfterFee(priceMicro: number, feeMicro: number): number {
  return priceMicro - feeMicro;
}

export function monthlyFeeMicro(settlements: number, freePerMonth = 1000, feePerCallMicro = 1000): number {
  return Math.max(0, settlements - freePerMonth) * feePerCallMicro;
}

// Cheapest price (micro-USD) at which a call earns anything once the free tier is used up.
export function breakEvenMicro(feePerCallMicro = 1000): number {
  return feePerCallMicro + 1;
}
