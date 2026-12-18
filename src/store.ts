// PostgreSQL persistence. Works with any client that has query(text, params) -> { rows }, e.g. `pg`'s Pool.
// Revenue is computed ONLY from payments that are settled AND whose on-chain transaction was verified.
// SQL is tested against a real PostgreSQL 16 in test/store.test.ts.
export interface Db { query(text: string, params?: unknown[]): Promise<{ rows: any[] }> }

export type NewPayment = { idemKey: string; apiId: string | null; route: string; buyer: string; providerWallet: string; amountMicro: number; token: string; network: string; tier: string };
export type PendingPayment = { id: number; route: string; buyer: string; providerWallet: string; amountMicro: number; token: string; network: string; ageMs: number; txHash: string | null };

export class PgStore {
  private db: Db;
  constructor(db: Db) { this.db = db; }

  async getDoc(key: string): Promise<string | null> {
    const r = await this.db.query("SELECT value::text AS v FROM documents WHERE key = $1", [key]);
    return r.rows[0]?.v ?? null;
  }
  async putDoc(key: string, json: string): Promise<void> {
    await this.db.query("INSERT INTO documents(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [key, json]);
  }

  // A retried or replayed request has the same idempotency key, so it can never be counted twice.
  async recordPayment(p: NewPayment): Promise<{ id: number; duplicate: boolean }> {
    const ins = await this.db.query(
      `INSERT INTO payments(idempotency_key, api_id, route, buyer, provider_wallet, amount_micro, token, network, tier, settlement_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending') ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [p.idemKey, p.apiId, p.route, p.buyer, p.providerWallet, p.amountMicro, p.token, p.network, p.tier]);
    if (ins.rows[0]) return { id: Number(ins.rows[0].id), duplicate: false };
    const ex = await this.db.query("SELECT id FROM payments WHERE idempotency_key = $1", [p.idemKey]);
    return { id: Number(ex.rows[0].id), duplicate: true };
  }

  // The facilitator reported a transaction: link it to the oldest matching payment that has no transaction yet.
  async attachTransaction(txHash: string, network: string, buyer: string, route: string, token?: string | null): Promise<number | null> {
    const r = await this.db.query(
      `WITH p AS (
         SELECT id FROM payments WHERE settlement_status IN ('pending','reconciling') AND lower(buyer) = lower($1) AND ($2 = '' OR route = $2)
           AND id NOT IN (SELECT payment_id FROM transactions WHERE payment_id IS NOT NULL) ORDER BY id LIMIT 1)
       INSERT INTO transactions(tx_hash, payment_id, network) SELECT $3, id, $4 FROM p ON CONFLICT (tx_hash) DO NOTHING RETURNING payment_id`,
      [buyer, route, txHash, network]);
    const id = r.rows[0] ? Number(r.rows[0].payment_id) : null;
    // The buyer may have paid on another network than the default one: record the real network and token.
    if (id !== null) await this.db.query("UPDATE payments SET network = $2, token = COALESCE($3, token) WHERE id = $1", [id, network, token ?? null]);
    return id;
  }

  async pending(): Promise<PendingPayment[]> {
    const r = await this.db.query(
      `SELECT p.id, p.route, p.buyer, p.provider_wallet, p.amount_micro, p.token, p.network, t.tx_hash,
              (extract(epoch FROM (now() - p.paid_at)) * 1000)::bigint AS age_ms
         FROM payments p LEFT JOIN transactions t ON t.payment_id = p.id
        WHERE p.settlement_status IN ('pending','reconciling') ORDER BY p.id LIMIT 200`);
    return r.rows.map((x) => ({ id: Number(x.id), route: x.route, buyer: x.buyer, providerWallet: x.provider_wallet, amountMicro: Number(x.amount_micro), token: x.token, network: x.network, ageMs: Number(x.age_ms), txHash: x.tx_hash ?? null }));
  }
  // Newest payments (oldest first) so the dashboard and demand tier survive a restart.
  async recentPayments(limit: number): Promise<{ time: string; route: string; priceMicro: number; tier: string; buyer: string }[]> {
    const r = await this.db.query("SELECT to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS t, route, amount_micro, tier, buyer FROM (SELECT * FROM payments ORDER BY id DESC LIMIT $1) x ORDER BY id", [limit]);
    return r.rows.map((x) => ({ time: x.t, route: x.route, priceMicro: Number(x.amount_micro), tier: x.tier ?? "normal", buyer: x.buyer }));
  }
  async setStatus(id: number, status: "pending" | "settled" | "failed" | "reconciling"): Promise<void> {
    await this.db.query("UPDATE payments SET settlement_status = $2 WHERE id = $1", [id, status]);
  }
  async markVerified(txHash: string, ok: boolean, detail: unknown): Promise<void> {
    await this.db.query("UPDATE transactions SET verified = $2, verified_at = now(), detail = $3::jsonb WHERE tx_hash = $1", [txHash, ok, JSON.stringify(detail)]);
  }
  // Verified revenue only. Optional filter by API id.
  async revenueMicro(apiId?: string): Promise<number> {
    const r = await this.db.query(
      `SELECT COALESCE(sum(p.amount_micro),0)::bigint AS s FROM payments p JOIN transactions t ON t.payment_id = p.id
        WHERE p.settlement_status = 'settled' AND t.verified AND ($1::text IS NULL OR p.api_id = $1)`, [apiId ?? null]);
    return Number(r.rows[0].s);
  }
  async failedRevenueMicro(): Promise<number> {
    const r = await this.db.query(
      `SELECT COALESCE(sum(amount_micro),0)::bigint AS s
       FROM payments WHERE settlement_status = 'failed'`);
    return Number(r.rows[0].s);
  }
  async counts(): Promise<Record<string, number>> {
    const r = await this.db.query("SELECT settlement_status AS s, count(*)::int AS n FROM payments GROUP BY 1");
    return Object.fromEntries(r.rows.map((x) => [x.s, Number(x.n)]));
  }
}
