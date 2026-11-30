import test from "node:test";
import assert from "node:assert/strict";
import { safeGet, allowedContentType, safeQuery } from "../src/gateway.ts";
import { checkTransfer, TRANSFER_TOPIC } from "../src/verifytx.ts";

const pub = async () => ["93.184.216.34"];
const json = (body: string, init: ResponseInit = {}) => (async () => new Response(body, { status: 200, headers: { "content-type": "application/json" }, ...init })) as unknown as typeof fetch;

test("safeGet returns a normal public response", async () => {
  const r = await safeGet("https://api.example.com/x", { lookup: pub, fetch: json('{"a":1}') });
  assert.equal(r.ok, true); if (r.ok) assert.equal(r.body.toString(), '{"a":1}');
});
test("safeGet blocks private targets, DNS rebinding to private IPs, redirects and errors", async () => {
  assert.equal((await safeGet("https://127.0.0.1/", { lookup: pub, fetch: json("x") })).ok, false);
  assert.match((await safeGet("https://evil.example.com/", { lookup: async () => ["169.254.169.254"], fetch: json("x") }) as any).error, /private/);
  assert.equal((await safeGet("https://api.example.com/", { lookup: async () => { throw new Error("nx"); }, fetch: json("x") })).ok, false);
  const redirect = (async () => new Response("", { status: 302, headers: { location: "http://127.0.0.1/" } })) as unknown as typeof fetch;
  assert.equal((await safeGet("https://api.example.com/", { lookup: pub, fetch: redirect })).ok, false);
  const boom = (async () => { throw new Error("timeout"); }) as unknown as typeof fetch;
  assert.match((await safeGet("https://api.example.com/", { lookup: pub, fetch: boom }) as any).error, /did not answer/);
});
test("safeGet caps the response size", async () => {
  const r = await safeGet("https://api.example.com/", { lookup: pub, fetch: json("x".repeat(5000)) }, { maxBytes: 1000 });
  assert.equal(r.ok, false);
});
test("content types and query forwarding", () => {
  assert.equal(allowedContentType("application/json; charset=utf-8"), "json");
  assert.equal(allowedContentType("text/html"), null);
  assert.equal(allowedContentType("text/plain"), "text");
  assert.deepEqual(safeQuery({ a: "1", "bad key!": "x", b: ["x"] as any }), [["a", "1"]]);
});

const TOKEN = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const SELLER = "0x" + "1".repeat(40), BUYER = "0x" + "2".repeat(40);
const pad = (a: string) => "0x" + "0".repeat(24) + a.slice(2);
const log = (token: string, from: string, to: string, amt: number) => ({ address: token, topics: [TRANSFER_TOPIC, pad(from), pad(to)], data: "0x" + amt.toString(16).padStart(64, "0") });
test("checkTransfer passes only when token, recipient, amount and status all match", () => {
  const good = { status: "success", logs: [log(TOKEN, BUYER, SELLER, 2000)] };
  const ok = checkTransfer(good, { token: TOKEN, to: SELLER, minMicro: 2000 });
  assert.equal(ok.ok, true); assert.equal(ok.amountMicro, 2000); assert.equal(ok.from, BUYER);
  assert.equal(checkTransfer(good, { token: TOKEN, to: SELLER, minMicro: 3000 }).ok, false); // too little
  assert.equal(checkTransfer(good, { token: TOKEN, to: "0x" + "3".repeat(40), minMicro: 1 }).ok, false); // wrong recipient
  assert.equal(checkTransfer(good, { token: "0x" + "4".repeat(40), to: SELLER, minMicro: 1 }).ok, false); // wrong token
  assert.equal(checkTransfer({ ...good, status: "reverted" }, { token: TOKEN, to: SELLER, minMicro: 1 }).ok, false);
  assert.equal(checkTransfer(null, { token: TOKEN, to: SELLER, minMicro: 1 }).ok, false);
});
test("checkTransfer ignores a fake token that emits a Transfer event", () => {
  const fake = { status: "success", logs: [log("0x" + "9".repeat(40), BUYER, SELLER, 999999)] };
  assert.equal(checkTransfer(fake, { token: TOKEN, to: SELLER, minMicro: 1 }).ok, false);
});
