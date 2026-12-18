import test from "node:test";
import assert from "node:assert/strict";
import { makeCommitment, verifyCommitment } from "../src/commit.ts";

test("commitment verifies with the right body and nonce", () => {
  const c = makeCommitment('{"menu":"idli"}');
  assert.match(c.commitment, /^0x[0-9a-f]{64}$/);
  assert.equal(verifyCommitment(c.commitment, c.nonce, '{"menu":"idli"}'), true);
});

test("a changed body does not verify (binding)", () => {
  const c = makeCommitment("hello");
  assert.equal(verifyCommitment(c.commitment, c.nonce, "hello!"), false);
});

test("same body with different nonces gives different commitments (hiding)", () => {
  const a = makeCommitment("same");
  const b = makeCommitment("same");
  assert.notEqual(a.nonce, b.nonce);
  assert.notEqual(a.commitment, b.commitment);
});

test("known value: fixed nonce is deterministic", () => {
  const n = "00".repeat(32);
  assert.equal(makeCommitment("x", n).commitment, makeCommitment("x", n).commitment);
});

test("bad nonce is rejected", () => {
  const c = makeCommitment("x");
  assert.equal(verifyCommitment(c.commitment, "zz", "x"), false);
});
