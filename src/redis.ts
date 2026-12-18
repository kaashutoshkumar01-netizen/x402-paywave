// A tiny Redis client (RESP2 over node:net, no packages) and a Redis-backed rate limiter.
// Enough for rate limiting: AUTH, SELECT, INCR, PEXPIRE, PTTL, PING. Not a general client.
import net from "node:net";
import tls from "node:tls";

export type RedisReply = string | number | null | RedisReply[];

export function encodeCommand(args: (string | number)[]): string {
  return `*${args.length}\r\n` + args.map((a) => { const s = String(a); return `$${Buffer.byteLength(s)}\r\n${s}\r\n`; }).join("");
}

// Parse one reply from the start of buf. Returns [reply, bytesUsed] or null when more data is needed.
export function parseReply(buf: Buffer, at = 0): [RedisReply, number] | null {
  if (at >= buf.length) return null;
  const nl = buf.indexOf("\r\n", at);
  if (nl === -1) return null;
  const type = String.fromCharCode(buf[at]);
  const line = buf.toString("utf8", at + 1, nl);
  const next = nl + 2;
  if (type === "+") return [line, next];
  if (type === "-") throw new Error(`Redis error: ${line}`);
  if (type === ":") return [Number(line), next];
  if (type === "$") {
    const len = Number(line);
    if (len === -1) return [null, next];
    if (buf.length < next + len + 2) return null;
    return [buf.toString("utf8", next, next + len), next + len + 2];
  }
  if (type === "*") {
    const n = Number(line);
    if (n === -1) return [null, next];
    const items: RedisReply[] = []; let pos = next;
    for (let i = 0; i < n; i++) { const r = parseReply(buf, pos); if (!r) return null; items.push(r[0]); pos = r[1]; }
    return [items, pos];
  }
  throw new Error("Unknown Redis reply type");
}

export function parseRedisUrl(url: string) {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || 6379), password: decodeURIComponent(u.password || ""), db: Number(u.pathname.replace("/", "") || 0), tls: u.protocol === "rediss:" };
}

export class Redis {
  private sock: net.Socket | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private queue: { resolve: (r: RedisReply) => void; reject: (e: Error) => void }[] = [];
  private cfg: ReturnType<typeof parseRedisUrl>;
  private connecting: Promise<void> | null = null;
  constructor(url: string) { this.cfg = parseRedisUrl(url); }

  private connect(): Promise<void> {
    if (this.sock && !this.sock.destroyed) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<void>((resolve, reject) => {
      const s = this.cfg.tls ? tls.connect({ host: this.cfg.host, port: this.cfg.port, servername: this.cfg.host }) : net.connect({ host: this.cfg.host, port: this.cfg.port });
      s.setTimeout(5000, () => s.destroy(new Error("Redis timeout")));
      s.on("data", (d) => this.onData(d));
      s.on("error", (e) => { this.failAll(e); reject(e); });
      s.on("close", () => { this.sock = null; this.failAll(new Error("Redis connection closed")); });
      s.once(this.cfg.tls ? "secureConnect" : "connect", async () => {
        this.sock = s; this.buf = Buffer.alloc(0);
        try {
          if (this.cfg.password) await this.raw(["AUTH", this.cfg.password]);
          if (this.cfg.db) await this.raw(["SELECT", this.cfg.db]);
          resolve();
        } catch (e) { reject(e as Error); }
      });
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }
  private onData(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      let r: [RedisReply, number] | null;
      try { r = parseReply(this.buf); } catch (e) { this.queue.shift()?.reject(e as Error); this.buf = this.buf.subarray(this.buf.indexOf("\r\n") + 2); continue; }
      if (!r) return;
      this.buf = this.buf.subarray(r[1]);
      this.queue.shift()?.resolve(r[0]);
    }
  }
  private failAll(e: Error) { for (const q of this.queue.splice(0)) q.reject(e); }
  private raw(args: (string | number)[]): Promise<RedisReply> {
    return new Promise((resolve, reject) => { this.queue.push({ resolve, reject }); this.sock!.write(encodeCommand(args)); });
  }
  async command(args: (string | number)[]): Promise<RedisReply> { await this.connect(); return this.raw(args); }
  close() { this.sock?.destroy(); }
}

// Fixed-window counter shared by every server instance: INCR key; on the first hit set the window expiry.
export class RedisLimiter {
  private r: Redis; private max: number; private windowMs: number; private prefix: string;
  constructor(r: Redis, name: string, max: number, windowMs: number) { this.r = r; this.max = max; this.windowMs = windowMs; this.prefix = `paywave:rl:${name}:`; }
  async allow(key: string, _nowMs?: number): Promise<boolean> {
    const k = this.prefix + key;
    const n = Number(await this.r.command(["INCR", k]));
    if (n === 1) await this.r.command(["PEXPIRE", k, this.windowMs]);
    else if (n === this.max + 1) { const ttl = Number(await this.r.command(["PTTL", k])); if (ttl < 0) await this.r.command(["PEXPIRE", k, this.windowMs]); } // repair a key that lost its expiry
    return n <= this.max;
  }
}
