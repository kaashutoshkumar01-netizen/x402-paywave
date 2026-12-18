// Payment requests ("invoices") for QR payments. The receiver makes one, the payer scans its QR and pays from a wallet.
// An invoice is marked PAID only after the chain confirms a token transfer to the payee for the exact amount.
// The server never holds a payer's key and never moves money here: it only checks what the chain shows (verify() is injected).

export type InvoiceStatus = "open" | "paid" | "expired";
export type Invoice = {
  id: string; payee: string; amountMicro: number; label: string; chainId: number; token: string;
  createdAt: string; expiresAt: string; status: InvoiceStatus;
  paidTx?: string; paidBy?: string; paidAt?: string; block?: number | null; chainPaymentId?: string;
};
export type InvoiceStore = { load(): Promise<{ invoices: Invoice[] }>; save(doc: { invoices: Invoice[] }): Promise<void> };
export type Verified = { id: string; amountMicro: number; sender: string; to: string; txHash: string | null; block?: number | null };
export type Verify = (txHash: string, payee: string) => Promise<Verified>;

export class InvoiceError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

export const INVOICE_LIMITS = { minMicro: 1000, maxMicro: 20000, minTtlMin: 1, maxTtlMin: 60, defaultTtlMin: 30, graceMin: 10, maxLabel: 60, maxKept: 2000 };
const isAddress = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const ZERO = "0x0000000000000000000000000000000000000000";

// Letters only from a set without look-alikes; 16 characters = about 80 bits, so an id cannot be guessed.
function newId(): string {
  const a = "abcdefghjkmnpqrstuvwxyz23456789"; const b = new Uint8Array(16); globalThis.crypto.getRandomValues(b);
  let s = ""; for (const x of b) s += a[x % a.length]; return s;
}

export class Invoices {
  private store: InvoiceStore; private chainId: number; private token: string; private now: () => Date;
  private lock: Promise<unknown> = Promise.resolve(); private exclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  constructor(store: InvoiceStore, o: { chainId: number; token: string }, now: () => Date = () => new Date(), exclusive?: <T>(fn: () => Promise<T>) => Promise<T>) {
    this.store = store; this.chainId = o.chainId; this.token = o.token; this.now = now; this.exclusive = exclusive;
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => (this.exclusive ? this.exclusive(fn) : fn());
    const r = this.lock.then(run, run); this.lock = r.catch(() => {}); return r;
  }
  private view(i: Invoice): Invoice { return i.status === "open" && this.now().getTime() > Date.parse(i.expiresAt) ? { ...i, status: "expired" } : { ...i }; }

  async create(input: { payee: string; amountMicro: number; label?: string; ttlMin?: number }): Promise<Invoice> {
    const L = INVOICE_LIMITS;
    if (!isAddress(input.payee) || input.payee.toLowerCase() === ZERO || input.payee.toLowerCase() === this.token.toLowerCase())
      throw new InvoiceError(400, "receiver must be a normal 0x wallet address (42 characters)");
    if (!Number.isSafeInteger(input.amountMicro) || input.amountMicro < L.minMicro || input.amountMicro > L.maxMicro)
      throw new InvoiceError(400, `amount must be between $${L.minMicro / 1e6} and $${L.maxMicro / 1e6}`);
    const label = String(input.label ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, L.maxLabel);
    const ttl = input.ttlMin === undefined ? L.defaultTtlMin : input.ttlMin;
    if (!Number.isInteger(ttl) || ttl < L.minTtlMin || ttl > L.maxTtlMin) throw new InvoiceError(400, `expiry must be ${L.minTtlMin} to ${L.maxTtlMin} minutes`);
    return this.serial(async () => {
      const doc = await this.store.load(); const t = this.now();
      const inv: Invoice = { id: newId(), payee: input.payee.toLowerCase(), amountMicro: input.amountMicro, label, chainId: this.chainId, token: this.token,
        createdAt: t.toISOString(), expiresAt: new Date(t.getTime() + ttl * 60_000).toISOString(), status: "open" };
      doc.invoices.push(inv); if (doc.invoices.length > L.maxKept) doc.invoices.splice(0, doc.invoices.length - L.maxKept);
      await this.store.save(doc); return { ...inv };
    });
  }
  async get(id: string): Promise<Invoice | null> {
    if (!/^[a-z0-9]{16}$/.test(String(id))) return null;
    const i = (await this.store.load()).invoices.find((x) => x.id === id); return i ? this.view(i) : null;
  }
  // The payer's wallet already sent the transfer; ask the chain (through verify) and mark the invoice paid once.
  async claim(id: string, txHash: string, verify: Verify): Promise<{ invoice: Invoice; duplicate: boolean }> {
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHash))) throw new InvoiceError(400, "txHash must be 0x + 64 hex characters");
    const tx = txHash.toLowerCase();
    return this.serial(async () => {
      const doc = await this.store.load(); const inv = doc.invoices.find((x) => x.id === id);
      if (!inv) throw new InvoiceError(404, "Invoice not found.");
      if (inv.status === "paid") { if (inv.paidTx === tx) return { invoice: { ...inv }, duplicate: true }; throw new InvoiceError(409, "This invoice is already paid."); }
      // A payment sent just before the deadline can still be confirmed during a short grace period.
      if (this.now().getTime() > Date.parse(inv.expiresAt) + INVOICE_LIMITS.graceMin * 60_000) throw new InvoiceError(410, "This invoice has expired. Ask the receiver for a new one.");
      if (doc.invoices.some((x) => x.id !== id && x.paidTx === tx)) throw new InvoiceError(409, "This transaction already paid a different invoice.");
      const v = await verify(tx, inv.payee); // throws with status 404 while the transaction is not mined yet
      if (v.to.toLowerCase() !== inv.payee) throw new InvoiceError(422, "The transfer went to a different wallet.");
      if (v.amountMicro !== inv.amountMicro) throw new InvoiceError(422, `Amount differs: the transfer was $${(v.amountMicro / 1e6).toFixed(6)} but the invoice is $${(inv.amountMicro / 1e6).toFixed(6)}. It was not marked paid.`);
      inv.status = "paid"; inv.paidTx = tx; inv.paidBy = v.sender.toLowerCase(); inv.paidAt = this.now().toISOString(); inv.block = v.block ?? null; inv.chainPaymentId = v.id;
      await this.store.save(doc); return { invoice: { ...inv }, duplicate: false };
    });
  }
}
