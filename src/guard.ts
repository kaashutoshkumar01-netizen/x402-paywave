// Spending guard for the buyer / agent: a per-call cap and a daily budget.
// Pure logic with an injectable clock, so it can be unit-tested.

export type GuardDecision = { ok: boolean; reason: string };

export class SpendingGuard {
  private spentMicro = 0;
  private day: string;
  private readonly perCallMicro: number;
  private readonly dailyMicro: number;
  private readonly now: () => Date;

  // (Plain fields instead of constructor parameter properties, so Node can run this file directly.)
  constructor(perCallMicro: number, dailyMicro: number, now: () => Date = () => new Date()) {
    this.perCallMicro = perCallMicro;
    this.dailyMicro = dailyMicro;
    this.now = now;
    this.day = this.today();
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10);
  }

  private rollDay() {
    if (this.today() !== this.day) {
      this.day = this.today();
      this.spentMicro = 0;
    }
  }

  check(priceMicro: number): GuardDecision {
    this.rollDay();
    if (priceMicro > this.perCallMicro) {
      return { ok: false, reason: `price ${priceMicro} is above the per-call cap ${this.perCallMicro}` };
    }
    if (this.spentMicro + priceMicro > this.dailyMicro) {
      return { ok: false, reason: `would exceed the daily budget ${this.dailyMicro} (spent ${this.spentMicro})` };
    }
    return { ok: true, reason: "within limits" };
  }

  record(priceMicro: number) {
    this.rollDay();
    this.spentMicro += priceMicro;
  }

  get spent(): number {
    this.rollDay();
    return this.spentMicro;
  }

  get remaining(): number {
    return Math.max(0, this.dailyMicro - this.spent);
  }
}
