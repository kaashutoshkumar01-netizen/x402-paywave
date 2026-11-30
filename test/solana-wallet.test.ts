import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { base58Encode, base58Decode, newSolanaKeypair, solanaAddressOf } from "../src/base58.ts";
import { isSolAddress } from "../src/networks.ts";

test("base58 known vectors and round trip", () => {
  assert.equal(base58Encode(Buffer.from("hello world")), "StV1DL6CwTryKyV");
  assert.equal(Buffer.from(base58Decode("StV1DL6CwTryKyV")).toString(), "hello world");
  assert.equal(base58Encode(Uint8Array.from([0, 0, 1])), "112"); // leading zero bytes become 1s
  assert.deepEqual([...base58Decode("112")], [0, 0, 1]);
  const rnd = crypto.randomBytes(64); assert.deepEqual(Buffer.from(base58Decode(base58Encode(rnd))), rnd);
  assert.throws(() => base58Decode("0OIl"), /invalid base58/);
});
test("a new Solana keypair is well-formed and the key signs correctly", () => {
  const k = newSolanaKeypair();
  assert.ok(isSolAddress(k.address)); assert.equal(base58Decode(k.secretKey).length, 64);
  assert.equal(solanaAddressOf(k.secretKey), k.address);
  // the seed really is the private key for that address: sign with it, verify with the address
  const seed = Buffer.from(base58Decode(k.secretKey).subarray(0, 32));
  const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  const sig = crypto.sign(null, Buffer.from("paywave"), priv);
  const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(base58Decode(k.address))]), format: "der", type: "spki" });
  assert.equal(crypto.verify(null, Buffer.from("paywave"), pub, sig), true);
  assert.notEqual(newSolanaKeypair().address, k.address);
});
test("a tampered or short secret key is rejected", () => {
  const k = newSolanaKeypair(); const b = Buffer.from(base58Decode(k.secretKey)); b[40] ^= 1;
  assert.throws(() => solanaAddressOf(base58Encode(b)), /inconsistent/);
  assert.throws(() => solanaAddressOf(base58Encode(b.subarray(0, 32))), /64 bytes/);
});
