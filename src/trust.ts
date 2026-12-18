// Evidence-based trust: verification levels and a reputation score. Nothing here accepts payment or price as an input.
export type Evidence = {
  httpsResponds: boolean;        // L1
  ownershipProven: boolean;      // L2 (challenge file + wallet signature, or built in)
  schemaValidated: boolean;      // L3 (input/output contract checked)
  functionalTestsPassed: boolean;// L4 (known inputs give known outputs)
  paidExecutions: number;        // L5 (real paid calls completed)
};
export const LEVEL_NAMES = ["unverified", "endpoint responds", "ownership proven", "contract validated", "functionally tested", "paid execution completed"] as const;

// A level counts only when every lower level is met.
export function verificationLevel(e: Evidence): { level: 0 | 1 | 2 | 3 | 4 | 5; name: string } {
  const steps = [e.httpsResponds, e.ownershipProven, e.schemaValidated, e.functionalTestsPassed, e.paidExecutions > 0];
  let level = 0; for (const ok of steps) { if (!ok) break; level++; }
  return { level: level as 0 | 1 | 2 | 3 | 4 | 5, name: LEVEL_NAMES[level] };
}

export type Metrics = {
  requests: number; successes: number;     // availability / error rate
  avgLatencyMs: number;
  tasksCompleted: number; tasksAttempted: number; // delivery success
  settlementsOk: number; settlementsTotal: number;
  ratings: number[];                       // verified buyer ratings 1..5
  level: number;                           // verification level 0..5
};
const ratio = (a: number, b: number) => (b > 0 ? a / b : 0.5);
const latencyScore = (ms: number) => (ms <= 300 ? 1 : ms >= 5000 ? 0 : 1 - (ms - 300) / 4700);
const CONF_K = 10; // confidence = n / (n + 10): little evidence pulls the score toward neutral 0.5

export const WEIGHTS = { availability: 0.3, latency: 0.15, delivery: 0.2, verification: 0.15, settlement: 0.1, feedback: 0.1 } as const;

export function reputation(m: Metrics): { score: number; confidence: number; parts: Record<string, number> } {
  const parts = {
    availability: ratio(m.successes, m.requests),
    latency: m.requests > 0 ? latencyScore(m.avgLatencyMs) : 0.5,
    delivery: ratio(m.tasksCompleted, m.tasksAttempted),
    verification: m.level / 5,
    settlement: ratio(m.settlementsOk, m.settlementsTotal),
    feedback: m.ratings.length ? (m.ratings.reduce((a, b) => a + b, 0) / m.ratings.length - 1) / 4 : 0.5,
  };
  const raw = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).reduce((s, k) => s + WEIGHTS[k] * parts[k], 0);
  const confidence = m.requests / (m.requests + CONF_K);
  const score = 0.5 + (raw - 0.5) * confidence;
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { score: r(score), confidence: r(confidence), parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r(v)])) };
}

// Live evidence for services this server runs itself.
export class EvidenceTracker {
  private m = new Map<string, { requests: number; successes: number; latencySum: number; attempted: number; completed: number }>();
  record(id: string, ok: boolean, ms: number, taskStep = true) {
    const x = this.m.get(id) ?? { requests: 0, successes: 0, latencySum: 0, attempted: 0, completed: 0 };
    x.requests++; if (ok) x.successes++; x.latencySum += ms;
    if (taskStep) { x.attempted++; if (ok) x.completed++; }
    this.m.set(id, x);
  }
  metrics(id: string, level: number): Metrics {
    const x = this.m.get(id);
    return { requests: x?.requests ?? 0, successes: x?.successes ?? 0, avgLatencyMs: x && x.requests ? x.latencySum / x.requests : 0, tasksCompleted: x?.completed ?? 0, tasksAttempted: x?.attempted ?? 0, settlementsOk: 0, settlementsTotal: 0, ratings: [], level };
  }
  paid(id: string) { return this.m.get(id)?.successes ?? 0; }
}
