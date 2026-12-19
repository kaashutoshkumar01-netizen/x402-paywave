// Railway "Pay Now" on a real chain (a private anvil/Hardhat chain or a public TESTNET). Test tokens only.
// Pure logic with an injected chain, so it is tested against a real anvil node without any package.
// Rules: a payment is "settled" ONLY after the transaction receipt says success AND the receiver balance rose by the amount.
// A failed or reverted transaction is "failed" and never counts as paid. The same idempotency key never pays twice.
export const MAINNET_CHAIN_IDS = new Set([1, 10, 56, 137, 8453, 42161, 43114]);
export const PUBLIC_TESTNET_CHAIN_IDS = new Set([84532, 11155111, 80002, 421614, 11155420, 43113]);
export type Rpc = (method: string, params: unknown[]) => Promise<any>;

export type ChainIO = {
  chainId: number;
  sender: string;
  token: string;
  balanceOf(addr: string): Promise<bigint>;
  transfer(to: string, amount: bigint): Promise<string>; // returns the transaction hash
  waitReceipt(hash: string, timeoutMs?: number): Promise<{ ok: boolean; block: number }>;
  inspect?(hash: string): Promise<{ ok: boolean; block: number; transfers: { from: string; to: string; value: bigint }[] } | null>; // token Transfer logs of a mined tx
};

export type ChainPayment = {
  id: string; key: string; to: string; sender: string; amountMicro: number; chainId: number;
  method: "auto" | "metamask"; status: "pending" | "settled" | "failed"; txHash: string | null; block: number | null;
  error: string | null; createdAt: string; settledAt: string | null;
  balanceBefore?: string | null;
};
export type Storage = { load(): Promise<{ payments: ChainPayment[] }>; save(doc: { payments: ChainPayment[] }): Promise<void> };
export type Limits = { minMicro: number; maxMicro: number; dailyCapMicro: number };
export const DEFAULT_LIMITS: Limits = { minMicro: 1000, maxMicro: 20000, dailyCapMicro: 100000 }; // $0.001 .. $0.02, $0.10 per day

export class ReceiptTimeout extends Error { constructor() { super("receipt timeout"); } }
export class ChainPayError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export const isAddress = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

export function checkChainAllowed(chainId: number, mode: "unlocked" | "key"): void {
  if (MAINNET_CHAIN_IDS.has(chainId)) throw new Error(`chain ${chainId} is a MAINNET. Chain payments are test tokens only.`);
  if (mode === "unlocked" && PUBLIC_TESTNET_CHAIN_IDS.has(chainId)) throw new Error("unlocked mode is for a private chain only; a public testnet needs a signing key");
}

// Chain access over plain JSON-RPC. `send` submits the transaction (unlocked account on a private chain, or a viem wallet on a testnet).
export function makeRpcChain(o: { rpc: Rpc; chainId: number; token: string; sender: string; send: (to: string, data: string) => Promise<string>; pollMs?: number; timeoutMs?: number }): ChainIO {
  const pad = (a: string) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  return {
    chainId: o.chainId, sender: o.sender, token: o.token,
    async balanceOf(addr) { return BigInt(await o.rpc("eth_call", [{ to: o.token, data: "0x70a08231" + pad(addr) }, "latest"])); },
    async transfer(to, amount) { return o.send(o.token, "0xa9059cbb" + pad(to) + amount.toString(16).padStart(64, "0")); },
    async inspect(hash) {
      const r = await o.rpc("eth_getTransactionReceipt", [hash]);
      if (!r) return null;
      const transfers = (r.logs ?? []).filter((l: any) => String(l.address).toLowerCase() === o.token.toLowerCase() && l.topics?.[0] === "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" && l.topics.length === 3)
        .map((l: any) => ({ from: "0x" + l.topics[1].slice(26).toLowerCase(), to: "0x" + l.topics[2].slice(26).toLowerCase(), value: BigInt(l.data) }));
      return { ok: r.status === "0x1", block: Number(BigInt(r.blockNumber)), transfers };
    },
    async waitReceipt(hash, timeoutMs) {
      const end = Date.now() + (timeoutMs ?? o.timeoutMs ?? 60_000);
      while (Date.now() < end) {
        const r = await o.rpc("eth_getTransactionReceipt", [hash]);
        if (r) return { ok: r.status === "0x1", block: Number(BigInt(r.blockNumber)) };
        await new Promise((res) => setTimeout(res, o.pollMs ?? 500));
      }
      throw new ReceiptTimeout();
    },
  };
}

export class ChainPay {
  private lock: Promise<unknown> = Promise.resolve();
  private chain: ChainIO; private storage: Storage; private onSettled: (p: ChainPayment) => void; private limits: Limits; private now: () => Date;
  private exclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  // `exclusive` (optional) makes the critical section exclusive across SEVERAL servers (see src/cluster.ts); without it only this process is serialized.
  constructor(chain: ChainIO, storage: Storage, onSettled: (p: ChainPayment) => void = () => {}, limits: Limits = DEFAULT_LIMITS, now: () => Date = () => new Date(), exclusive?: <T>(fn: () => Promise<T>) => Promise<T>) {
    this.chain = chain; this.storage = storage; this.onSettled = onSettled; this.limits = limits; this.now = now; this.exclusive = exclusive;
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => (this.exclusive ? this.exclusive(fn) : fn());
    const r = this.lock.then(run, run); this.lock = r.catch(() => {}); return r;
  }

  async pay(input: { key: string; to: string; amountMicro: number }): Promise<{ payment: ChainPayment; duplicate: boolean }> {
    const { key, to, amountMicro } = input;
    if (typeof key !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new ChainPayError(400, "idempotency key must be 8-64 letters, digits, - or _");
    if (!isAddress(to)) throw new ChainPayError(400, "receiver must be a 0x wallet address (42 characters)");
    if (to.toLowerCase() === this.chain.sender.toLowerCase()) throw new ChainPayError(400, "receiver must differ from the sender wallet");
    if (!Number.isSafeInteger(amountMicro) || amountMicro < this.limits.minMicro || amountMicro > this.limits.maxMicro)
      throw new ChainPayError(400, `amount must be between $${this.limits.minMicro / 1e6} and $${this.limits.maxMicro / 1e6}`);
    return this.serial(async () => {
      const doc = await this.storage.load();
      const old = doc.payments.find((p) => p.key === key);
      if (old) return { payment: old, duplicate: true };
      const day = this.now().toISOString().slice(0, 10);
      const used = doc.payments.filter((p) => p.status !== "failed" && p.createdAt.slice(0, 10) === day).reduce((s, p) => s + p.amountMicro, 0);
      if (used + amountMicro > this.limits.dailyCapMicro) throw new ChainPayError(429, "daily test-payment limit reached");
      const p: ChainPayment = { id: "cp_" + key.slice(0, 12) + Math.random().toString(36).slice(2, 8), key, to, sender: this.chain.sender, amountMicro, chainId: this.chain.chainId, method: "auto", status: "pending", txHash: null, block: null, error: null, createdAt: this.now().toISOString(), settledAt: null };
      doc.payments.push(p); if (doc.payments.length > 2000) doc.payments.splice(0, doc.payments.length - 2000);
      await this.storage.save(doc); // reserved before any money moves
      try {
        const before = await this.chain.balanceOf(to);
        p.balanceBefore = before.toString();
        await this.storage.save(doc); // persist balance snapshot before sending
        p.txHash = await this.chain.transfer(to, BigInt(amountMicro));
        await this.storage.save(doc); // hash saved at once so a crash can be reconciled
        const r = await this.chain.waitReceipt(p.txHash);
        p.block = r.block;
        const after = await this.chain.balanceOf(to);
        if (!r.ok) { p.status = "failed"; p.error = "transaction reverted on chain"; }
        else if (after - before !== BigInt(amountMicro)) { p.status = "failed"; p.error = "receiver balance did not rise by the amount"; }
        else { p.status = "settled"; p.settledAt = this.now().toISOString(); }
      } catch (e) {
        if (e instanceof ReceiptTimeout && p.txHash) { p.status = "pending"; p.error = "waiting for chain confirmation"; } // the transaction may still be mined: never call it failed yet
        else { p.status = "failed"; p.error = String((e as Error).message).slice(0, 200); }
      }
      await this.storage.save(doc);
      if (p.status === "settled") { try { this.onSettled(p); } catch {} }
      return { payment: p, duplicate: false };
    });
  }
  // MetaMask mode: the user's wallet already sent the token transfer. We never hold a key; we verify the transaction on chain
  // (mined, success, a token Transfer to the expected receiver for an allowed amount) and record it once per transaction hash.
  async recordTransfer(input: { txHash: string; expectedTo: string }): Promise<{ payment: ChainPayment; duplicate: boolean }> {
    const { txHash, expectedTo } = input;
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new ChainPayError(400, "txHash must be 0x + 64 hex characters");
    if (!isAddress(expectedTo)) throw new ChainPayError(400, "expected receiver must be a valid wallet address");
    if (!this.chain.inspect) throw new ChainPayError(501, "this chain cannot verify transactions");
    return this.serial(async () => {
      const doc = await this.storage.load();
      const key = "tx_" + txHash.slice(2, 50);
      const old = doc.payments.find((p) => p.key === key);
      if (old) return { payment: old, duplicate: true };
      const r = await this.chain.inspect!(txHash);
      if (!r) throw new ChainPayError(404, "transaction not found or not mined yet; try again in a few seconds");
      if (!r.ok) throw new ChainPayError(422, "transaction reverted on chain: not recorded as paid");
      const receiver = expectedTo.toLowerCase();
      const matches = r.transfers.filter((x) => x.to.toLowerCase() === receiver);
      if (matches.length !== 1) throw new ChainPayError(422, "transaction must contain exactly one token transfer to the expected receiver");
      const t = matches[0];
      if (!isAddress(t.from) || !isAddress(t.to) || t.from.toLowerCase() === receiver)
        throw new ChainPayError(422, "invalid token transfer sender or receiver");
      if (t.value < BigInt(this.limits.minMicro) || t.value > BigInt(this.limits.maxMicro)) throw new ChainPayError(422, "amount outside the allowed test range");
      const amountMicro = Number(t.value);
      const day = this.now().toISOString().slice(0, 10);
      const used = doc.payments.filter((p) => p.status !== "failed" && p.createdAt.slice(0, 10) === day).reduce((s, p) => s + p.amountMicro, 0);
      if (used + amountMicro > this.limits.dailyCapMicro) throw new ChainPayError(429, "daily test-payment limit reached");
      const p: ChainPayment = { id: "cp_" + txHash.slice(2, 14) + Math.random().toString(36).slice(2, 8), key, to: expectedTo.toLowerCase(), sender: t.from, amountMicro, chainId: this.chain.chainId, method: "metamask", status: "settled", txHash, block: r.block, error: null, createdAt: this.now().toISOString(), settledAt: this.now().toISOString() };
      doc.payments.push(p); await this.storage.save(doc);
      try { this.onSettled(p); } catch {}
      return { payment: p, duplicate: false };
    });
  }
  // "Verify on chain": ask the chain again, independent of what we stored. Never changes the stored record.
  async verifyOnChain(id: string): Promise<{ verified: boolean; reason: string; block: number | null }> {
    const p = await this.get(id);
    if (!p) throw new ChainPayError(404, "Payment not found.");
    if (p.status !== "settled" || !p.txHash) return { verified: false, reason: p.status === "pending" ? "Still pending: no confirmation yet." : "Not paid: " + (p.error ?? p.status), block: null };
    if (!this.chain.inspect) throw new ChainPayError(501, "this chain cannot verify transactions");
    let r; try { r = await this.chain.inspect(p.txHash); } catch { throw new ChainPayError(503, "Could not reach the chain. Try again."); }
    if (!r) return { verified: false, reason: "The chain has no record of this transaction.", block: null };
    if (!r.ok) return { verified: false, reason: "The transaction reverted on chain.", block: r.block };
    const hit = r.transfers.some((x) => x.from.toLowerCase() === p.sender.toLowerCase() && x.to.toLowerCase() === p.to.toLowerCase() && x.value === BigInt(p.amountMicro));
    return hit ? { verified: true, reason: "Confirmed: the chain shows this exact transfer.", block: r.block } : { verified: false, reason: "The transaction exists but does not contain this transfer.", block: r.block };
  }
  async get(id: string) { return (await this.storage.load()).payments.find((p) => p.id === id) ?? null; }
  async recent(n = 20) { return (await this.storage.load()).payments.slice(-n).reverse(); }

  // After a restart: payments left "pending" with a hash are checked on chain instead of being paid again.
  async reconcile(): Promise<number> {
    return this.serial(async () => {
      const doc = await this.storage.load(); let n = 0;
      for (const p of doc.payments) {
        if (p.status !== "pending") continue;
        n++;
        if (!p.txHash) { p.status = "failed"; p.error = "interrupted before sending"; continue; }
        try {
          if (p.method !== "auto" || !p.balanceBefore) {
            p.status = "failed";
            p.error = "cannot safely reconcile: pre-payment receiver balance snapshot missing";
            continue;
          }
          const r = await this.chain.waitReceipt(p.txHash, 1500);
          p.block = r.block;
          if (!r.ok) {
            p.status = "failed";
            p.error = "transaction reverted on chain";
            continue;
          }
          const after = await this.chain.balanceOf(p.to);
          if (after - BigInt(p.balanceBefore) !== BigInt(p.amountMicro)) {
            p.status = "failed";
            p.error = "receiver balance increase could not be verified after restart";
            continue;
          }
          p.status = "settled";
          p.settledAt = this.now().toISOString();
          try { this.onSettled(p); } catch {}
        } catch (e) {
          // Not mined yet or the RPC is down: stay pending (never "failed" while the money may still arrive). Give up after 30 minutes.
          const ageMs = this.now().getTime() - Date.parse(p.createdAt);
          if (e instanceof ReceiptTimeout && ageMs > 30 * 60_000) { p.status = "failed"; p.error = "no confirmation after 30 minutes"; }
        }
      }
      if (n) await this.storage.save(doc);
      return n;
    });
  }
}
