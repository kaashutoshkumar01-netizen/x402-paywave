// Accounts without extra packages: scrypt password hashes and HMAC-signed session tokens (node:crypto only).
// Pure and testable: time and randomness can be injected.
import crypto from "node:crypto";

export type Role = "buyer" | "provider" | "admin" | "auditor";
export const ROLES: Role[] = ["buyer", "provider", "admin", "auditor"];

export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return "password must be at least 10 characters";
  if (pw.length > 200) return "password is too long";
  if (!/[a-zA-Z]/.test(pw) || !/\d/.test(pw)) return "password needs letters and digits";
  return null;
}

export function hashPassword(pw: string, salt = crypto.randomBytes(16).toString("hex")): string {
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt$${salt}$${key}`;
}
export function checkPassword(pw: string, stored: string): boolean {
  const [alg, salt, key] = stored.split("$");
  if (alg !== "scrypt" || !salt || !key) return false;
  const got = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(key, "hex");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const sign = (data: string, secret: string) => crypto.createHmac("sha256", secret).update(data).digest("base64url");

export const SESSION_TTL_MS = 8 * 3600_000;
export type Session = { sub: string; role: Role; exp: number };
export function makeSession(s: Omit<Session, "exp">, secret: string, nowMs: number, ttlMs = SESSION_TTL_MS): string {
  const body = b64(JSON.stringify({ ...s, exp: nowMs + ttlMs }));
  return `${body}.${sign(body, secret)}`;
}
export function readSession(token: string | undefined, secret: string, nowMs: number): Session | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const want = sign(body, secret);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Session;
    return s.exp > nowMs && ROLES.includes(s.role) ? s : null;
  } catch { return null; }
}
export const newToken = (bytes = 24) => crypto.randomBytes(bytes).toString("base64url");

// Role-based access: which roles may do what.
const CAN: Record<string, Role[]> = {
  "api:register": ["provider", "admin"],
  "api:manage-own": ["provider", "admin"],
  "api:approve": ["admin"],
  "user:suspend": ["admin"],
  "ledger:read-all": ["admin", "auditor"],
  "api:buy": ["buyer", "provider", "admin", "auditor"],
};
export function can(role: Role, action: keyof typeof CAN | string): boolean {
  return (CAN[action] ?? []).includes(role);
}
