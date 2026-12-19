// Provider registry: accounts, API registration, ownership verification, admin approval, suspension.
// Storage is a JSON document here (works with no database). database/schema.sql has the PostgreSQL version of the same tables.
import crypto from "node:crypto";
import { checkPassword, hashPassword, newToken, passwordProblem, type Role } from "./auth.ts";
import { CATEGORIES } from "./services.ts";
import { checkProviderUrl } from "./ssrf.ts";

export type User = { id: string; email: string; role: Role; passwordHash: string; emailVerified: boolean; emailToken: string | null; suspended: boolean; createdAt: string;
  // Forgot password: only a hash of the emailed token is kept. sessionsFrom ends every older sign-in after a reset.
  resetHash?: string | null; resetExpires?: number | null; resetAskedAt?: number | null; sessionsFrom?: number };
export type ApiStatus = "pending" | "ownership_verified" | "approved" | "published" | "suspended" | "rejected";
export type RegisteredApi = {
  id: string; ownerId: string; name: string; description: string; category: string;
  endpoint: string; priceMicro: number; wallet: string; status: ApiStatus;
  challenge: string; ownershipVerifiedAt: string | null; walletProven: boolean; approvedBy: string | null;
  calls: number; earnedMicro: number; createdAt: string; lastHealth: { ok: boolean; at: string } | null;
};
export type AuditEvent = { time: string; actor: string; action: string; target: string };

export const RESET_TTL_MS = 30 * 60_000; // a reset link works for 30 minutes
export const RESET_GAP_MS = 60_000; // at most one new link per account per minute
const sha256 = (x: string) => crypto.createHash("sha256").update(x).digest("hex");

export const MIN_PRICE_MICRO = 100; // $0.0001
export const MAX_PRICE_MICRO = 10_000_000; // $10

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

export function walletProofMessage(apiId: string, challenge: string) { return `paywave-ownership:${apiId}:${challenge}`; }
export function challengeUrl(endpoint: string, apiId: string) { return `${new URL(endpoint).origin}/.well-known/paywave-${apiId}.txt`; }

export class Registry {
  users: User[] = [];
  apis: RegisteredApi[] = [];
  audit: AuditEvent[] = [];
  private seq = 0;
  private now: () => string;
  constructor(now: () => string = () => new Date().toISOString()) { this.now = now; }

  static load(json: string | null, now?: () => string) {
    const r = new Registry(now);
    if (json) { const d = JSON.parse(json); r.users = d.users ?? []; r.apis = d.apis ?? []; r.audit = d.audit ?? []; r.seq = d.seq ?? r.users.length + r.apis.length; }
    return r;
  }
  // Replace this object's contents with a saved copy (another server changed the shared registry). Keeps the same object, so references stay valid.
  adopt(json: string) { const d = JSON.parse(json); this.users = d.users ?? []; this.apis = d.apis ?? []; this.audit = d.audit ?? []; this.seq = d.seq ?? this.users.length + this.apis.length; }
  dump() { return JSON.stringify({ users: this.users, apis: this.apis, audit: this.audit.slice(-500), seq: this.seq }, null, 2); }
  private id(p: string) { this.seq += 1; return `${p}_${this.seq.toString(36)}${newToken(4)}`; }
  private log(actor: string, action: string, target: string) { this.audit.push({ time: this.now(), actor, action, target }); }

  register(email: string, password: string, role: Role = "provider", adminEmail?: string): Result<{ user: User; emailToken: string }> {
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) || e.length > 254) return fail("a valid email is required");
    const pp = passwordProblem(password);
    if (pp) return fail(pp);
    if (this.users.some((u) => u.email === e)) return fail("that email is already registered");
    if (role === "admin" || role === "auditor") role = "provider"; // nobody self-registers as admin/auditor
    const finalRole: Role = adminEmail && e === adminEmail.trim().toLowerCase() ? "admin" : role;
    const user: User = { id: this.id("u"), email: e, role: finalRole, passwordHash: hashPassword(password), emailVerified: false, emailToken: newToken(), suspended: false, createdAt: this.now() };
    this.users.push(user);
    this.log(user.id, "register", e);
    return { ok: true, value: { user, emailToken: user.emailToken! } };
  }
  verifyEmail(token: string): Result<User> {
    const u = this.users.find((x) => x.emailToken && x.emailToken === token);
    if (!u) return fail("invalid or used verification token");
    u.emailVerified = true; u.emailToken = null;
    this.log(u.id, "verify-email", u.email);
    return { ok: true, value: u };
  }
  // Forgot password. Returns a token only when a link should be emailed; the caller answers the same way either way,
  // so the page cannot be used to find out who has an account.
  requestReset(email: string, nowMs: number = Date.now()): Result<{ user: User; token: string } | null> {
    const u = this.users.find((x) => x.email === email.trim().toLowerCase());
    if (!u || u.suspended) return { ok: true, value: null };
    if (u.resetAskedAt != null && nowMs - u.resetAskedAt < RESET_GAP_MS) return { ok: true, value: null };
    const token = newToken(32);
    u.resetHash = sha256(token); u.resetExpires = nowMs + RESET_TTL_MS; u.resetAskedAt = nowMs;
    this.log(u.id, "password-reset-request", u.email);
    return { ok: true, value: { user: u, token } };
  }
  private byResetToken(token: string, nowMs: number): User | null {
    if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
    const h = sha256(token);
    const u = this.users.find((x) => x.resetHash && x.resetHash === h);
    return u && u.resetExpires && u.resetExpires > nowMs && !u.suspended ? u : null;
  }
  checkResetToken(token: string, nowMs: number = Date.now()): boolean { return !!this.byResetToken(token, nowMs); }
  resetPassword(token: string, newPassword: string, nowMs: number = Date.now()): Result<User> {
    const u = this.byResetToken(token, nowMs);
    if (!u) return fail("this reset link is invalid, expired or already used");
    const pp = passwordProblem(newPassword);
    if (pp) return fail(pp); // the link stays valid so the person can try again
    u.passwordHash = hashPassword(newPassword);
    u.resetHash = null; u.resetExpires = null;
    u.emailVerified = true; u.emailToken = null; // the link reached the mailbox, so the address is proven
    u.sessionsFrom = nowMs; // every sign-in made before this moment stops working
    this.log(u.id, "password-reset", u.email);
    return { ok: true, value: u };
  }
  login(email: string, password: string): Result<User> {
    const u = this.users.find((x) => x.email === email.trim().toLowerCase());
    const good = u ? checkPassword(password, u.passwordHash) : (checkPassword(password, "scrypt$00$00"), false); // similar work either way
    if (!u || !good) return fail("wrong email or password");
    if (!u.emailVerified) return fail("verify your email first");
    if (u.suspended) return fail("this account is suspended");
    this.log(u.id, "login", u.email);
    return { ok: true, value: u };
  }

  registerApi(ownerId: string, f: { name: string; description: string; category: string; endpoint: string; priceUsd: number; wallet: string }, allowHttp = false): Result<RegisteredApi> {
    const owner = this.users.find((u) => u.id === ownerId);
    if (!owner || owner.suspended) return fail("account not allowed");
    if (!owner.emailVerified) return fail("verify your email before registering an API");
    if (this.apis.filter((a) => a.ownerId === ownerId).length >= 20) return fail("API limit reached for this account");
    const name = f.name.trim(), description = f.description.trim();
    if (name.length < 3 || name.length > 60) return fail("name must be 3 to 60 characters");
    if (description.length < 10 || description.length > 400) return fail("description must be 10 to 400 characters");
    if (!CATEGORIES.some((c) => c.id === f.category)) return fail("unknown category");
    const url = checkProviderUrl(f.endpoint, { allowHttp });
    if (!url.ok) return fail(`endpoint: ${url.reason}`);
    if (!/^0x[0-9a-fA-F]{40}$/.test(f.wallet)) return fail("wallet must be an 0x address");
    const priceMicro = Math.round(f.priceUsd * 1_000_000);
    if (!(priceMicro >= MIN_PRICE_MICRO && priceMicro <= MAX_PRICE_MICRO)) return fail("price must be between $0.0001 and $10");
    const api: RegisteredApi = { id: this.id("api"), ownerId, name, description, category: f.category, endpoint: url.url.toString(), priceMicro, wallet: f.wallet, status: "pending", challenge: newToken(16), ownershipVerifiedAt: null, walletProven: false, approvedBy: null, calls: 0, earnedMicro: 0, createdAt: this.now(), lastHealth: null };
    this.apis.push(api);
    this.log(ownerId, "api-register", api.id);
    return { ok: true, value: api };
  }

  // Ownership needs BOTH: the challenge file on the provider's own domain, and a signature from the payout wallet.
  markOwnership(apiId: string, kind: "http" | "wallet", ok: boolean): Result<RegisteredApi> {
    const a = this.apis.find((x) => x.id === apiId);
    if (!a) return fail("unknown API");
    if (!ok) return fail(kind === "http" ? "challenge file not found or does not match" : "signature does not match the payout wallet");
    if (kind === "http") a.ownershipVerifiedAt = this.now(); else a.walletProven = true;
    if (a.ownershipVerifiedAt && a.walletProven && a.status === "pending") a.status = "ownership_verified";
    this.log(a.ownerId, `ownership-${kind}`, a.id);
    return { ok: true, value: a };
  }
  approve(adminId: string, apiId: string): Result<RegisteredApi> {
    const a = this.apis.find((x) => x.id === apiId);
    if (!a) return fail("unknown API");
    if (a.status !== "ownership_verified") return fail("ownership must be verified first (domain challenge and wallet signature)");
    a.status = "published"; a.approvedBy = adminId;
    this.log(adminId, "api-approve", a.id);
    return { ok: true, value: a };
  }
  reject(adminId: string, apiId: string): Result<RegisteredApi> {
    const a = this.apis.find((x) => x.id === apiId);
    if (!a) return fail("unknown API");
    a.status = "rejected"; this.log(adminId, "api-reject", a.id);
    return { ok: true, value: a };
  }
  suspendApi(adminId: string, apiId: string, on: boolean): Result<RegisteredApi> {
    const a = this.apis.find((x) => x.id === apiId);
    if (!a) return fail("unknown API");
    if (on) a.status = "suspended"; else if (a.status === "suspended") a.status = "published";
    this.log(adminId, on ? "api-suspend" : "api-unsuspend", a.id);
    return { ok: true, value: a };
  }
  suspendUser(adminId: string, userId: string, on: boolean): Result<User> {
    const u = this.users.find((x) => x.id === userId);
    if (!u) return fail("unknown user");
    u.suspended = on;
    if (on) for (const a of this.apis) if (a.ownerId === userId && a.status === "published") a.status = "suspended";
    this.log(adminId, on ? "user-suspend" : "user-unsuspend", userId);
    return { ok: true, value: u };
  }
  // Changing endpoint or wallet of a published API sends it back through verification.
  update(ownerId: string, apiId: string, f: { priceUsd?: number; description?: string; endpoint?: string; wallet?: string }, allowHttp = false): Result<RegisteredApi> {
    const a = this.apis.find((x) => x.id === apiId && x.ownerId === ownerId);
    if (!a) return fail("unknown API");
    if (f.priceUsd !== undefined) {
      const m = Math.round(f.priceUsd * 1_000_000);
      if (!(m >= MIN_PRICE_MICRO && m <= MAX_PRICE_MICRO)) return fail("price must be between $0.0001 and $10");
      a.priceMicro = m;
    }
    if (f.description !== undefined) { const d = f.description.trim(); if (d.length < 10 || d.length > 400) return fail("description must be 10 to 400 characters"); a.description = d; }
    let reverify = false;
    if (f.endpoint !== undefined) { const u = checkProviderUrl(f.endpoint, { allowHttp }); if (!u.ok) return fail(`endpoint: ${u.reason}`); a.endpoint = u.url.toString(); reverify = true; }
    if (f.wallet !== undefined) { if (!/^0x[0-9a-fA-F]{40}$/.test(f.wallet)) return fail("wallet must be an 0x address"); a.wallet = f.wallet; reverify = true; }
    if (reverify) { a.status = "pending"; a.ownershipVerifiedAt = null; a.walletProven = false; a.challenge = newToken(16); }
    this.log(ownerId, "api-update", a.id);
    return { ok: true, value: a };
  }
  recordUsage(apiId: string, priceMicro: number) {
    const a = this.apis.find((x) => x.id === apiId);
    if (a) { a.calls += 1; a.earnedMicro += priceMicro; }
  }
  published() { return this.apis.filter((a) => a.status === "published"); }
  // Public view: never includes the challenge, owner id or email.
  static publicView(a: RegisteredApi) {
    return { id: a.id, name: a.name, description: a.description, category: a.category, priceUsd: a.priceMicro / 1_000_000, route: `/gw/${a.id}`, provider: a.wallet, calls: a.calls, health: a.lastHealth };
  }
}
