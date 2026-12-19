import test from "node:test";
import assert from "node:assert/strict";
import { Registry, RESET_GAP_MS, RESET_TTL_MS } from "../src/providers.ts";
import { checkPassword } from "../src/auth.ts";
import { resetDoneMailText, resetLinkPath, resetMailText, resetOrigin } from "../src/auth-reset.ts";
import { PUBLIC_PAGES, safeNext, needsLogin } from "../src/auth-gate.ts";

function account(r = new Registry()) {
  const reg: any = r.register("a@b.co", "correct horse 42", "buyer");
  r.verifyEmail(reg.value.emailToken);
  return { r, id: reg.value.user.id as string };
}

test("an unknown, empty or suspended email gets no token (and no error)", () => {
  const { r, id } = account();
  assert.deepEqual(r.requestReset("nobody@b.co"), { ok: true, value: null });
  assert.deepEqual(r.requestReset(""), { ok: true, value: null });
  r.suspendUser("admin", id, true);
  assert.deepEqual(r.requestReset("a@b.co"), { ok: true, value: null });
});

test("a reset link works once and sets the new password", () => {
  const { r } = account();
  const q: any = r.requestReset("A@B.co", 1000);
  assert.ok(q.value.token.length >= 40);
  assert.equal(r.checkResetToken(q.value.token, 2000), true);
  const done: any = r.resetPassword(q.value.token, "brand new pass 77", 3000);
  assert.equal(done.ok, true);
  assert.equal(checkPassword("brand new pass 77", done.value.passwordHash), true);
  assert.equal(r.login("a@b.co", "correct horse 42").ok, false);
  assert.equal(r.login("a@b.co", "brand new pass 77").ok, true);
  assert.equal(r.resetPassword(q.value.token, "another pass 1234", 4000).ok, false, "second use refused");
  assert.equal(r.checkResetToken(q.value.token, 4000), false);
});

test("only a hash of the token is stored", () => {
  const { r } = account();
  const q: any = r.requestReset("a@b.co", 1000);
  assert.ok(!r.dump().includes(q.value.token));
});

test("the link expires after 30 minutes", () => {
  const { r } = account();
  const q: any = r.requestReset("a@b.co", 0);
  assert.equal(r.checkResetToken(q.value.token, RESET_TTL_MS - 1), true);
  assert.equal(r.checkResetToken(q.value.token, RESET_TTL_MS + 1), false);
  assert.equal(r.resetPassword(q.value.token, "brand new pass 77", RESET_TTL_MS + 1).ok, false);
});

test("a weak new password is refused and the link stays usable", () => {
  const { r } = account();
  const q: any = r.requestReset("a@b.co", 0);
  const bad: any = r.resetPassword(q.value.token, "short", 10);
  assert.equal(bad.ok, false); assert.match(bad.error, /10 characters/);
  assert.equal(r.resetPassword(q.value.token, "lettersonlylong", 20).ok, false);
  assert.equal(r.resetPassword(q.value.token, "good new pass 55", 30).ok, true);
});

test("tokens that were never issued are refused", () => {
  const { r } = account();
  r.requestReset("a@b.co", 0);
  for (const t of ["", "x", "a".repeat(40), "a".repeat(500), undefined as any, 5 as any]) {
    assert.equal(r.checkResetToken(t, 10), false);
    assert.equal(r.resetPassword(t, "brand new pass 77", 10).ok, false);
  }
});

test("a new request replaces the old link and is limited to one per minute", () => {
  const { r } = account();
  const a: any = r.requestReset("a@b.co", 0);
  assert.equal((r.requestReset("a@b.co", RESET_GAP_MS - 1) as any).value, null, "too soon: no second email");
  const b: any = r.requestReset("a@b.co", RESET_GAP_MS + 1);
  assert.ok(b.value.token !== a.value.token);
  assert.equal(r.checkResetToken(a.value.token, RESET_GAP_MS + 2), false, "old link no longer works");
  assert.equal(r.checkResetToken(b.value.token, RESET_GAP_MS + 2), true);
});

test("reset verifies the email, ends older sessions and survives dump/load", () => {
  const r = new Registry();
  const reg: any = r.register("n@b.co", "correct horse 42"); // never verified
  assert.equal(r.login("n@b.co", "correct horse 42").ok, false);
  const q: any = r.requestReset("n@b.co", 5000);
  r.resetPassword(q.value.token, "brand new pass 77", 6000);
  assert.equal(r.users[0].emailVerified, true);
  assert.equal(r.users[0].sessionsFrom, 6000);
  assert.equal(r.login("n@b.co", "brand new pass 77").ok, true);
  const copy = Registry.load(r.dump());
  assert.equal(copy.users[0].sessionsFrom, 6000);
  assert.ok(reg);
});

test("a suspended account cannot finish a reset", () => {
  const { r, id } = account();
  const q: any = r.requestReset("a@b.co", 0);
  r.suspendUser("admin", id, true);
  assert.equal(r.resetPassword(q.value.token, "brand new pass 77", 10).ok, false);
});

test("the emailed link is built only from a trusted address", () => {
  assert.equal(resetOrigin({ PUBLIC_URL: "https://pay.example.com/" }, "http://evil.test", true), "https://pay.example.com");
  assert.equal(resetOrigin({ RAILWAY_PUBLIC_DOMAIN: "paywave.up.railway.app" }, "http://evil.test", true), "https://paywave.up.railway.app");
  assert.equal(resetOrigin({}, "http://evil.test", true), null, "production never trusts the Host header");
  assert.equal(resetOrigin({}, "http://localhost:4021", false), "http://localhost:4021");
  assert.equal(resetOrigin({ PUBLIC_URL: "javascript:alert(1)" }, "http://localhost:4021", false), "http://localhost:4021");
  assert.equal(resetOrigin({ PUBLIC_URL: "https://x.com/path" }, "http://localhost:1", false), "http://localhost:1");
});

test("mail text carries the link and no password", () => {
  const link = "https://x.com" + resetLinkPath("a b/c");
  assert.match(link, /reset\.html\?token=a%20b%2Fc$/);
  assert.match(resetMailText(link, 30), /30 minutes/);
  assert.ok(resetMailText(link, 30).includes(link));
  assert.ok(!/password is/i.test(resetDoneMailText()));
});

test("forgot and reset pages open without signing in; they are never a sign-in destination", () => {
  assert.ok(PUBLIC_PAGES.has("forgot") && PUBLIC_PAGES.has("reset"));
  assert.equal(needsLogin("/forgot.html", false, true), false);
  assert.equal(needsLogin("/reset.html", false, true), false);
  assert.equal(safeNext("reset.html"), "index.html#/dashboard");
  assert.equal(safeNext("forgot.html"), "index.html#/dashboard");
});
