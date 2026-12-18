// Tiny in-memory rate limiter for the FREE routes (so nobody can hammer /places or /verify).
// Paid routes are protected by payment itself. Pure and testable: time is passed in.
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  allow(key: string, nowMs: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => nowMs - t < this.windowMs);
    if (recent.length >= this.max) { this.hits.set(key, recent); return false; }
    recent.push(nowMs);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) this.hits.clear(); // memory guard
    return true;
  }
}
