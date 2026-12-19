import test from "node:test";
import assert from "node:assert/strict";
import { makeSigner } from "../src/delivery.ts";
import { makeBinding, verifyBinding, requestHashOf, encodeBinding, decodeBinding } from "../src/binding.ts";

const signer = makeSigner({}, {});               // an in-memory throw-away key
const other = makeSigner({}, {});
const BUYER = "0xAbCdEf0000000000000000000000000000000001";
const base = { buyer: BUYER, method: "GET", pathAndQuery: "/v1/data/stats?values=1,2,3&b=2", route: "/v1/data/stats", body: '{"mean":2}', commitment: "c".repeat(64), amountMicro: 1000, paymentSignature: "sig-abc", network: "eip155:84532", apiId: null };
const mk = (o: Partial<typeof base> = {}) => makeBinding(signer, { ...base, ...o });
const expectOk = { method: "GET", pathAndQuery: "/v1/data/stats?b=2&values=1,2,3", body: '{"mean":2}', buyer: BUYER, maxAmountMicro: 2000, paymentSignature: "sig-abc", commitment: "c".repeat(64) };

test("a good delivery verifies on every check (query order does not matter)", () => {
  const r = verifyBinding(mk(), signer.publicKeyPem, expectOk);
  assert.ok(r.ok, JSON.stringify(r.checks.filter((c) => !c.ok)));
  assert.equal(r.checks.length, 8);
});
test("header round trip", () => {
  const sb = mk(); const back = decodeBinding(encodeBinding(sb));
  assert.deepEqual(back, sb); assert.ok(encodeBinding(sb).length < 1500);
  assert.equal(decodeBinding("not base64 json"), null); assert.equal(decodeBinding(null), null); assert.equal(decodeBinding("a".repeat(5000)), null);
});
test("substitution: a different resource answered for the paid request is detected", () => {
  const r = verifyBinding(mk({ pathAndQuery: "/v1/data/other?x=1" }), signer.publicKeyPem, expectOk);
  assert.ok(!r.ok); assert.equal(r.checks.find((c) => c.name === "Same request")!.ok, false);
});
test("tampering: a changed body, a changed amount or a forged signature is detected", () => {
  assert.equal(verifyBinding(mk(), signer.publicKeyPem, { ...expectOk, body: '{"mean":3}' }).checks.find((c) => c.name === "Same response")!.ok, false);
  const sb = mk(); sb.body.amountMicro = 1; assert.equal(verifyBinding(sb, signer.publicKeyPem, expectOk).checks.find((c) => c.name === "Signature")!.ok, false);
  assert.equal(verifyBinding(mk(), other.publicKeyPem, expectOk).ok, false);           // another server's key
});
test("wrong payer, wrong payment, over-limit amount and a stale ledger link are each reported", () => {
  assert.equal(verifyBinding(mk({ buyer: "0x" + "9".repeat(40) }), signer.publicKeyPem, expectOk).checks.find((c) => c.name === "Same payer")!.ok, false);
  assert.equal(verifyBinding(mk({ paymentSignature: "other" }), signer.publicKeyPem, expectOk).checks.find((c) => c.name === "Same payment")!.ok, false);
  assert.equal(verifyBinding(mk({ amountMicro: 5000 }), signer.publicKeyPem, expectOk).checks.find((c) => c.name === "Amount")!.ok, false);
  assert.equal(verifyBinding(mk({ commitment: "d".repeat(64) }), signer.publicKeyPem, expectOk).checks.find((c) => c.name === "Ledger link")!.ok, false);
});
test("freshness window and a missing header", () => {
  const old = makeBinding(signer, { ...base, now: new Date("2026-01-01T00:00:00Z") });
  assert.equal(verifyBinding(old, signer.publicKeyPem, { ...expectOk, maxAgeSec: 300, now: new Date("2026-12-01T00:00:00Z") }).checks.find((c) => c.name === "Fresh")!.ok, false);
  const none = verifyBinding(null, signer.publicKeyPem, expectOk); assert.ok(!none.ok); assert.equal(none.checks[0].name, "Binding present");
});
test("method is part of the request hash; wallets compare case-insensitively", () => {
  assert.notEqual(requestHashOf("GET", "/a?x=1"), requestHashOf("POST", "/a?x=1"));
  assert.equal(requestHashOf("get", "/a?y=2&x=1"), requestHashOf("GET", "/a?x=1&y=2"));
  assert.ok(verifyBinding(mk({ buyer: BUYER.toUpperCase().replace("0X", "0x") }), signer.publicKeyPem, expectOk).ok);
});
