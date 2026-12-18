import test from "node:test";
import assert from "node:assert/strict";
import { Registry, walletProofMessage, challengeUrl } from "../src/providers.ts";
import { makeSession, readSession, can, hashPassword, checkPassword, passwordProblem } from "../src/auth.ts";

const W = "0x" + "a".repeat(40);
const good = { name: "Weather Pro", description: "Hourly weather for any city", category: "weather", endpoint: "https://api.example.com/weather", priceUsd: 0.002, wallet: W };
function verifiedProvider(r: Registry, email = "p@example.com") {
  const reg = r.register(email, "correct horse 42");
  assert.ok(reg.ok); r.verifyEmail((reg as any).value.emailToken);
  return (reg as any).value.user.id as string;
}

test("passwords are hashed and checked", () => {
  const h = hashPassword("hunter2hunter2");
  assert.ok(h.startsWith("scrypt$")); assert.ok(!h.includes("hunter2"));
  assert.equal(checkPassword("hunter2hunter2", h), true);
  assert.equal(checkPassword("wrong", h), false);
  assert.ok(passwordProblem("short1")); assert.ok(passwordProblem("onlyletterslong")); assert.equal(passwordProblem("longenough99"), null);
});
test("sessions: tamper, expiry and roles", () => {
  const t = makeSession({ sub: "u1", role: "provider" }, "secret", 1000, 5000);
  assert.equal(readSession(t, "secret", 2000)?.sub, "u1");
  assert.equal(readSession(t, "secret", 7000), null);
  assert.equal(readSession(t, "other", 2000), null);
  const [b, s] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ sub: "u1", role: "admin", exp: 9e12 })).toString("base64url") + "." + s;
  assert.equal(readSession(forged, "secret", 2000), null);
  assert.equal(readSession(undefined, "secret", 1), null);
  assert.equal(can("provider", "api:approve"), false);
  assert.equal(can("admin", "api:approve"), true);
  assert.equal(can("auditor", "ledger:read-all"), true);
  assert.equal(can("buyer", "api:register"), false);
  assert.ok(b);
});
test("registration, email verification and login gates", () => {
  const r = new Registry();
  assert.equal(r.register("bad", "correct horse 42").ok, false);
  assert.equal(r.register("a@b.co", "short").ok, false);
  const reg: any = r.register("A@B.co", "correct horse 42");
  assert.equal(r.register("a@b.co", "correct horse 42").ok, false); // duplicate, case-insensitive
  assert.equal((r.login("a@b.co", "correct horse 42") as any).error, "verify your email first");
  assert.equal(r.verifyEmail("wrong").ok, false);
  assert.equal(r.verifyEmail(reg.value.emailToken).ok, true);
  assert.equal(r.verifyEmail(reg.value.emailToken).ok, false); // single use
  assert.equal(r.login("a@b.co", "correct horse 42").ok, true);
  assert.equal(r.login("a@b.co", "nope nope nope1").ok, false);
});
test("nobody can self-register as admin; ADMIN_EMAIL gets admin", () => {
  const r = new Registry();
  assert.equal((r.register("x@y.co", "correct horse 42", "admin") as any).value.user.role, "provider");
  assert.equal((r.register("boss@y.co", "correct horse 42", "provider", "boss@y.co") as any).value.user.role, "admin");
});
test("API registration validation", () => {
  const r = new Registry(); const id = verifiedProvider(r);
  const bad = (patch: object) => r.registerApi(id, { ...good, ...patch });
  assert.equal(bad({ name: "x" }).ok, false);
  assert.equal(bad({ category: "nope" }).ok, false);
  assert.equal(bad({ endpoint: "https://127.0.0.1/" }).ok, false);
  assert.equal(bad({ endpoint: "http://api.example.com" }).ok, false);
  assert.equal(bad({ wallet: "0x123" }).ok, false);
  assert.equal(bad({ priceUsd: 0 }).ok, false);
  assert.equal(bad({ priceUsd: 50 }).ok, false);
  const unv = new Registry(); const u: any = unv.register("u@v.co", "correct horse 42");
  assert.equal((unv.registerApi(u.value.user.id, good) as any).error, "verify your email before registering an API");
  assert.equal(r.registerApi(id, good).ok, true);
});
test("publishing needs ownership proof (domain AND wallet) plus admin approval", () => {
  const r = new Registry(); const id = verifiedProvider(r);
  const api = (r.registerApi(id, good) as any).value;
  assert.equal(r.approve("admin1", api.id).ok, false); // too early
  r.markOwnership(api.id, "http", true);
  assert.equal(api.status, "pending");
  assert.equal(r.markOwnership(api.id, "wallet", false).ok, false);
  r.markOwnership(api.id, "wallet", true);
  assert.equal(api.status, "ownership_verified");
  assert.equal(r.published().length, 0);
  assert.equal(r.approve("admin1", api.id).ok, true);
  assert.equal(r.published().length, 1);
  const pub = Registry.publicView(api) as any;
  assert.ok(!("challenge" in pub) && !("ownerId" in pub));
  assert.equal(pub.route, `/gw/${api.id}`);
});
test("changing wallet or endpoint forces re-verification; suspension unpublishes", () => {
  const r = new Registry(); const id = verifiedProvider(r);
  const api = (r.registerApi(id, good) as any).value;
  r.markOwnership(api.id, "http", true); r.markOwnership(api.id, "wallet", true); r.approve("a", api.id);
  const oldChallenge = api.challenge;
  r.update(id, api.id, { priceUsd: 0.003 });
  assert.equal(api.status, "published");
  r.update(id, api.id, { wallet: "0x" + "b".repeat(40) });
  assert.equal(api.status, "pending"); assert.notEqual(api.challenge, oldChallenge); assert.equal(r.published().length, 0);
  assert.equal(r.update("someone-else", api.id, { priceUsd: 1 }).ok, false); // not the owner
});
test("suspending a user suspends their published APIs; usage is recorded", () => {
  const r = new Registry(); const id = verifiedProvider(r);
  const api = (r.registerApi(id, good) as any).value;
  r.markOwnership(api.id, "http", true); r.markOwnership(api.id, "wallet", true); r.approve("a", api.id);
  r.recordUsage(api.id, 2000);
  assert.equal(api.calls, 1); assert.equal(api.earnedMicro, 2000);
  r.suspendUser("a", id, true);
  assert.equal(api.status, "suspended");
  assert.equal(r.login("p@example.com", "correct horse 42").ok, false);
  assert.ok(r.audit.some((e) => e.action === "user-suspend"));
});
test("dump and load round-trip; helpers", () => {
  const r = new Registry(); const id = verifiedProvider(r); r.registerApi(id, good);
  const r2 = Registry.load(r.dump());
  assert.equal(r2.apis.length, 1); assert.equal(r2.users.length, 1);
  assert.equal(walletProofMessage("api_1", "c"), "paywave-ownership:api_1:c");
  assert.equal(challengeUrl("https://api.example.com/x/y", "api_1"), "https://api.example.com/.well-known/paywave-api_1.txt");
});
