import test from "node:test";
import assert from "node:assert/strict";
import { resolveNetwork, txUrl, addressUrl, NETWORKS } from "../src/networks.ts";

test("default is Base Sepolia with the public facilitator", () => {
  const r = resolveNetwork({});
  assert.equal(r.net.chainId, 84532);
  assert.match(r.facilitatorUrl, /x402\.org/);
});
test("mainnet needs confirmation, a facilitator, and not the public testnet one", () => {
  assert.throws(() => resolveNetwork({ NETWORK: "eip155:8453" }), /CONFIRM_MAINNET/);
  assert.throws(() => resolveNetwork({ NETWORK: "eip155:8453", CONFIRM_MAINNET: "yes" }), /FACILITATOR_URL/);
  assert.throws(() => resolveNetwork({ NETWORK: "eip155:8453", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://x402.org/facilitator" }), /testnet only/);
  const ok = resolveNetwork({ NETWORK: "eip155:8453", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://facilitator.example.com" });
  assert.equal(ok.net.production, true);
});
test("unknown network is refused", () => assert.throws(() => resolveNetwork({ NETWORK: "eip155:1" }), /NETWORK must be/));
test("explorer links use the right chain and reject malformed hashes", () => {
  const h = "0x" + "ab".repeat(32);
  assert.equal(txUrl("eip155:84532", h), `https://sepolia.basescan.org/tx/${h}`);
  assert.equal(txUrl("eip155:8453", h), `https://basescan.org/tx/${h}`);
  assert.equal(txUrl("eip155:84532", "0x123"), null);
  assert.equal(txUrl("eip155:999999", h), null);
  assert.equal(addressUrl("eip155:8453", "0x" + "1".repeat(40)), "https://basescan.org/address/0x" + "1".repeat(40));
});
test("two networks have different USDC contracts", () => {
  assert.notEqual(NETWORKS["eip155:84532"].usdc, NETWORKS["eip155:8453"].usdc);
});

// ---- private chain (local-chain/) ----
import { localNetwork } from "../src/networks.ts";
const LOCAL = { LOCAL_CHAIN_ID: "31338", LOCAL_USDC: "0x5FbDB2315678afecb367f032d93F642f64180aa3" };
test("private chain: resolves from env with a local facilitator and no explorer", () => {
  const r = resolveNetwork({ ...LOCAL, NETWORK: "eip155:31338" });
  assert.equal(r.net.local, true); assert.equal(r.net.production, false); assert.equal(r.net.usdc, LOCAL.LOCAL_USDC);
  assert.equal(r.facilitatorUrl, "http://127.0.0.1:4022");
  assert.equal(txUrl("eip155:31338", "0x" + "ab".repeat(32)), null); // nothing to link to
});
test("private chain: a real chain id is refused, a bad token address is refused, unset means off", () => {
  assert.throws(() => localNetwork({ LOCAL_CHAIN_ID: "8453", LOCAL_USDC: LOCAL.LOCAL_USDC }), /real network/);
  assert.throws(() => localNetwork({ LOCAL_CHAIN_ID: "84532", LOCAL_USDC: LOCAL.LOCAL_USDC }), /real network/);
  assert.throws(() => localNetwork({ LOCAL_CHAIN_ID: "31338", LOCAL_USDC: "nope" }), /LOCAL_USDC/);
  assert.equal(localNetwork({}), null);
});
test("private chain: NETWORK=eip155:31338 without LOCAL_* is still an error; Base is unchanged", () => {
  assert.throws(() => resolveNetwork({ NETWORK: "eip155:31338" }), /NETWORK must be one of/);
  assert.equal(resolveNetwork({}).net.id, "eip155:84532");
  assert.throws(() => resolveNetwork({ NETWORK: "eip155:8453" }), /CONFIRM_MAINNET/);
});
