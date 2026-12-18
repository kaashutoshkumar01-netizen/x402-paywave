import test from "node:test";
import assert from "node:assert/strict";
import { needsLogin, pageName, safeNext, loginUrl } from "../src/auth-gate.ts";

test("pageName only recognises HTML pages and the root", () => {
  assert.equal(pageName("/"), "index");
  assert.equal(pageName("/dashboard.html"), "dashboard");
  assert.equal(pageName("/dashboard.js"), null);
  assert.equal(pageName("/price"), null);
  assert.equal(pageName("/a/b.html"), null);
  assert.equal(pageName("/..%2Fx.html"), null);
});

test("gate off: nothing needs a login", () => {
  for (const p of ["/", "/dashboard.html", "/provider.html"]) assert.equal(needsLogin(p, false, false), false);
});

test("gate on: pages need a session, login, signup and classmate pages do not", () => {
  assert.equal(needsLogin("/", false, true), true);
  assert.equal(needsLogin("/dashboard.html", false, true), true);
  assert.equal(needsLogin("/dashboard.html", true, true), false);
  for (const p of ["/login.html", "/signup.html", "/feedback.html", "/students.html", "/pay.html"]) assert.equal(needsLogin(p, false, true), false);
});

test("gate on: APIs, paid routes and assets stay open for agents", () => {
  for (const p of ["/price", "/stats", "/v1/weather", "/auth/login", "/dashboard.js", "/dashboard.css", "/manifest.webmanifest", "/status.json", "/health"]) assert.equal(needsLogin(p, false, true), false, p);
});

test("safeNext allows site pages only", () => {
  assert.equal(safeNext("dashboard.html"), "dashboard.html");
  assert.equal(safeNext("index.html#/receipts"), "index.html#/receipts");
  for (const bad of ["https://evil.example", "//evil.example", "javascript:alert(1)", "/dashboard.html", "..\\x.html", "login.html", "signup.html", "a.html?x=1", undefined, 5, "x".repeat(300) + ".html"])
    assert.equal(safeNext(bad), "index.html#/dashboard", String(bad));
});

test("loginUrl remembers the page that was asked for", () => {
  assert.equal(loginUrl("/"), "login.html");
  assert.equal(loginUrl("/provider.html"), "login.html?next=provider.html");
});
