// Buyer leaderboard (course: Player records power the leaderboard with no extra server).
export type LogRow = { buyer: string; priceMicro: number; route: string; time: string };
export type Entry = { buyer: string; calls: number; spentMicro: number; lastRoute: string; lastTime: string };

const ZERO = "0x0000000000000000000000000000000000000000";

export function leaderboard(log: LogRow[], top = 5): Entry[] {
  const m = new Map<string, Entry>();
  for (const p of log) {
    const key = (p.buyer || ZERO).toLowerCase();
    const e = m.get(key) ?? { buyer: key, calls: 0, spentMicro: 0, lastRoute: p.route, lastTime: p.time };
    e.calls += 1;
    e.spentMicro += p.priceMicro;
    if (p.time >= e.lastTime) { e.lastRoute = p.route; e.lastTime = p.time; }
    m.set(key, e);
  }
  return [...m.values()].sort((a, b) => b.spentMicro - a.spentMicro || b.calls - a.calls).slice(0, top);
}

// Calls per minute for the last `minutes` minutes (oldest first) - feeds the dashboard chart.
export function perMinute(log: LogRow[], nowMs: number, minutes = 15): number[] {
  const buckets = new Array(minutes).fill(0);
  for (const p of log) {
    const age = Math.floor((nowMs - Date.parse(p.time)) / 60000);
    if (age >= 0 && age < minutes) buckets[minutes - 1 - age] += 1;
  }
  return buckets;
}
