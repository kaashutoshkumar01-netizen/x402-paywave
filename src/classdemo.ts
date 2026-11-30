// Helpers for the multi-wallet class demo (pure, so they can be tested without a network).
// Idea: one funder wallet gives every demo wallet a small USDC balance; each demo wallet then pays for calls by itself.

export type DemoWallet = { name: string; address: `0x${string}`; privateKey: `0x${string}` };

// How much to send each wallet, and whether the funder can afford it. USDC has 6 decimals (micro-USD).
export function fundingPlan(wallets: number, perWalletMicro: number, funderBalanceMicro: number): { ok: boolean; totalMicro: number; reason: string } {
  const totalMicro = wallets * perWalletMicro;
  if (wallets < 1 || wallets > 100) return { ok: false, totalMicro, reason: "Use between 1 and 100 wallets." };
  if (perWalletMicro < 1000) return { ok: false, totalMicro, reason: "Give each wallet at least $0.001." };
  if (funderBalanceMicro < totalMicro) return { ok: false, totalMicro, reason: `Funder has ${(funderBalanceMicro / 1e6).toFixed(3)} USDC but ${(totalMicro / 1e6).toFixed(3)} is needed.` };
  return { ok: true, totalMicro, reason: "ok" };
}

// Pick a route with a repeatable random number generator (seeded), so a demo can be replayed.
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickRoute(routes: string[], rng: () => number): string {
  return routes[Math.floor(rng() * routes.length)];
}

export type CallResult = { wallet: string; route: string; ok: boolean; paidMicro?: number; error?: string };

export function summarize(results: CallResult[]): { calls: number; paid: number; failed: number; spentMicro: number; wallets: number } {
  const ok = results.filter((r) => r.ok);
  return {
    calls: results.length,
    paid: ok.length,
    failed: results.length - ok.length,
    spentMicro: ok.reduce((s, r) => s + (r.paidMicro ?? 0), 0),
    wallets: new Set(results.map((r) => r.wallet)).size,
  };
}

// Run tasks with at most `limit` running at once (so 60 wallets do not hammer the RPC or facilitator together).
export async function runLimited<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  async function worker() {
    while (next < tasks.length) {
      const i = next++;
      out[i] = await tasks[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return out;
}
