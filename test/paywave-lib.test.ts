import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash, randomBytes } from "node:crypto";
import { makeCommitment } from "../src/commit.ts";
// public/ is ESM-typed by package.json, so load the browser script the way a browser does: into a plain global.
const sandbox: any = { TextEncoder, crypto: globalThis.crypto };
vm.runInNewContext(readFileSync(new URL("../public/paywave-lib.js", import.meta.url), "utf8"), Object.assign(sandbox, { self: sandbox }));
const lib = sandbox.PaywaveLib;
const subtle = globalThis.crypto.subtle;

const body = JSON.stringify({ from: "USD", to: "INR", amount: 100, paid: true });
const nonce = randomBytes(32).toString("hex");
const commitment = makeCommitment(body, nonce).commitment;
const v = (o: any) => lib.verifyReceipt({ commitment, nonce, body, ...o }, subtle);

test("receipt verifier: original receipt is verified (and matches the server's own commitment rule)", async () => {
  assert.equal((await v({})).state, "verified");
  assert.equal(commitment, "0x" + createHash("sha256").update(Buffer.concat([Buffer.from(nonce, "hex"), Buffer.from(body)])).digest("hex"));
});
test("receipt verifier: a pretty-printed or CRLF copy of the same JSON still verifies; nonce with 0x prefix too", async () => {
  assert.equal((await v({ body: JSON.stringify(JSON.parse(body), null, 2) })).state, "verified");
  assert.equal((await v({ body: body.replace(/,/g, ",\r\n") })).state, "verified");
  assert.equal((await v({ body: "  " + body + "\n" })).state, "verified");
  assert.equal((await v({ nonce: "0x" + nonce.toUpperCase() })).state, "verified");
});
test("receipt verifier: changed body / nonce / commitment do NOT match", async () => {
  assert.equal((await v({ body: body.replace("100", "101") })).state, "mismatch");
  assert.equal((await v({ nonce: randomBytes(32).toString("hex") })).state, "mismatch");
  assert.equal((await v({ commitment: "0x" + "0".repeat(64) })).state, "mismatch");
});
test("receipt verifier: missing or malformed fields are Invalid, not Does not match", async () => {
  for (const bad of [{ body: "" }, { nonce: "" }, { commitment: "" }, { nonce: "abc" }, { commitment: "0x12" }]) assert.equal((await v(bad)).state, "invalid");
});
test("wallet network comes from /stats: Ubuntu = Hardhat 31338, Railway = Base Sepolia", () => {
  const ub = lib.netFromStats({ chainId: 31338, networkLocal: true, rpcUrl: "http://127.0.0.1:8548", network: "Private chain 31338", usdcAddress: "0x663f3ad617193148711d28f5334ee4ed07016602" });
  assert.deepEqual([ub.id, ub.hex, ub.name, ub.rpc, ub.local], [31338, "0x7a6a", "Hardhat 31338", "http://127.0.0.1:8548", true]);
  const rw = lib.netFromStats({ chainId: 84532, networkLocal: false, network: "Base Sepolia", explorer: "https://sepolia.basescan.org" });
  assert.deepEqual([rw.id, rw.hex, rw.name, rw.local], [84532, "0x14a34", "Base Sepolia", false]);
  assert.equal(lib.netFromStats({}).id, 84532);
});

test("when ChainPay is on, the wallet panel follows the ChainPay chain (Railway private chain), not the x402 network", () => {
  const n = lib.netFromStats({ chainId: 84532, network: "Base Sepolia", walletNet: { chainId: 31339, network: "Paywave test chain", rpcUrl: "https://chain.example.app", usdcAddress: "0x" + "1".repeat(40), local: false } });
  assert.deepEqual([n.id, n.name, n.rpc, n.usdc, n.local], [31339, "Paywave test chain", "https://chain.example.app", "0x" + "1".repeat(40), false]);
});
