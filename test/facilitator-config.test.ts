import test from "node:test";
import assert from "node:assert/strict";
// @ts-ignore plain .mjs module without a type file
import { resolveFacilitator, FACILITATOR_ALLOWED } from "../src/facilitator-config.mjs";

const KEY = "0x" + "11".repeat(32);
const TOK = "0x" + "22".repeat(20);

test("private chain 31338 keeps the old LOCAL_* / SELLER_PRIVATE_KEY settings working", () => {
  const c = resolveFacilitator({ LOCAL_USDC: TOK, SELLER_PRIVATE_KEY: KEY });
  assert.equal(c.chainId, 31338); assert.equal(c.network, "eip155:31338"); assert.equal(c.port, 4022); assert.equal(c.host, "127.0.0.1");
  assert.equal(c.rpc, "http://127.0.0.1:8548");
});
test("Ethereum Sepolia: defaults to the Circle test USDC and a public RPC; needs a gas key", () => {
  const c = resolveFacilitator({ FACILITATOR_CHAIN_ID: "11155111", FACILITATOR_PRIVATE_KEY: KEY });
  assert.equal(c.network, "eip155:11155111");
  assert.equal(c.token, "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238");
  assert.match(c.rpc, /^https:\/\//);
  assert.throws(() => resolveFacilitator({ FACILITATOR_CHAIN_ID: "11155111" }), /FACILITATOR_PRIVATE_KEY/);
});
test("every mainnet and any unknown chain is refused", () => {
  for (const id of [1, 10, 56, 137, 8453, 42161, 43114]) assert.throws(() => resolveFacilitator({ FACILITATOR_CHAIN_ID: String(id), FACILITATOR_PRIVATE_KEY: KEY, FACILITATOR_TOKEN: TOK }), /MAINNET/);
  assert.throws(() => resolveFacilitator({ FACILITATOR_CHAIN_ID: "84532", FACILITATOR_PRIVATE_KEY: KEY, FACILITATOR_TOKEN: TOK }), /not allowed/);
  assert.deepEqual([...FACILITATOR_ALLOWED].sort(), [31338, 11155111].sort());
});
test("bad token, bad key, bad port are refused; the seller key is not reusable on a public testnet", () => {
  assert.throws(() => resolveFacilitator({ FACILITATOR_CHAIN_ID: "11155111", FACILITATOR_PRIVATE_KEY: KEY, FACILITATOR_TOKEN: "0x12" }), /token/);
  assert.throws(() => resolveFacilitator({ FACILITATOR_CHAIN_ID: "11155111", FACILITATOR_PRIVATE_KEY: "nope" }), /FACILITATOR_PRIVATE_KEY/);
  assert.throws(() => resolveFacilitator({ FACILITATOR_CHAIN_ID: "11155111", FACILITATOR_PRIVATE_KEY: KEY, FACILITATOR_PORT: "0" }), /PORT/);
  assert.throws(() => resolveFacilitator({ FACILITATOR_CHAIN_ID: "11155111", FACILITATOR_PRIVATE_KEY: KEY, SELLER_PRIVATE_KEY: KEY }), /seller key/);
});
