// Refunds. x402 "exact" payments are final on-chain, so a refund is a NEW USDC transfer from the seller back to the
// payer. Flow: payer signs a request (proves they own the paying address) -> seller owner reviews -> owner runs
// `npm run refund -- pay <id>` locally (the seller key never touches the web server) -> tx hash is recorded here.
// Pure logic, no network: easy to test.
export type RefundStatus = "pending" | "processing" | "refunded" | "rejected";
export type Refund = { id: number; entryId: number; payer: string; amountMicro: number; reason: string; time: string; status: RefundStatus; tx?: string; note?: string; processingAt?: string };

const ZERO = "0x0000000000000000000000000000000000000000";

// The exact text the payer signs. Binding the commitment stops a signature being reused for another payment.
export function refundMessage(entryId: number, commitment: string): string {
  return `paywave-refund:${entryId}:${commitment}`;
}

export class RefundBook {
  items: Refund[] = [];

  static load(raw: string | null): RefundBook {
    const b = new RefundBook();
    if (raw) b.items = (JSON.parse(raw) as { items: Refund[] }).items ?? [];
    return b;
  }
  dump(): string { return JSON.stringify({ items: this.items }); }

  request(entry: { id: number; buyer: string; priceMicro: number }, reason: string, nowIso: string): { ok: true; refund: Refund } | { ok: false; error: string } {
    if (!entry.buyer || entry.buyer.toLowerCase() === ZERO) return { ok: false, error: "The payer of this call is unknown, so it cannot be refunded automatically." };
    if (!(entry.priceMicro > 0)) return { ok: false, error: "Nothing was paid for this call." };
    const clean = reason.trim().slice(0, 200);
    if (clean.length < 3) return { ok: false, error: "Please give a short reason (3 to 200 characters)." };
    if (this.items.some((r) => r.entryId === entry.id && r.status !== "rejected")) return { ok: false, error: "A refund for this call was already requested." };
    const refund: Refund = { id: this.items.length, entryId: entry.id, payer: entry.buyer, amountMicro: entry.priceMicro, reason: clean, time: nowIso, status: "pending" };
    this.items.push(refund);
    return { ok: true, refund };
  }

  get(id: number): Refund | undefined { return this.items.find((r) => r.id === id); }

  markProcessing(id: number, nowIso: string): boolean {
    const r = this.get(id);
    if (!r || r.status !== "pending") return false;
    r.status = "processing";
    r.processingAt = nowIso;
    return true;
  }

  markRefunded(id: number, tx: string): boolean {
    const r = this.get(id);
    if (!r || (r.status !== "pending" && r.status !== "processing")) return false;
    r.status = "refunded"; r.tx = tx;
    return true;
  }

  reject(id: number, note: string): boolean {
    const r = this.get(id);
    if (!r || r.status !== "pending") return false;
    r.status = "rejected"; r.note = note.slice(0, 200);
    return true;
  }
}
