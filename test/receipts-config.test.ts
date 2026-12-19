import test from "node:test";
import assert from "node:assert/strict";
import { resolveReceipts } from "../src/receipts-config.ts";

const A = "0x" + "11".repeat(20), S = "0x" + "22".repeat(20), K = "0x" + "33".repeat(32);

test("off without a contract address; old private-chain rule unchanged", () => {
  assert.equal(resolveReceipts({}).enabled, false);
  assert.equal(resolveReceipts({ RECEIPT_LOG_ADDRESS: "0x12" }).enabled, false);
  const p = resolveReceipts({ RECEIPT_LOG_ADDRESS: A, SELLER_ADDRESS: S });
  assert.ok(p.enabled && p.mode === "private" && p.chainId === 31338 && p.seller === S && p.key === null);
  assert.equal(resolveReceipts({ RECEIPT_LOG_ADDRESS: A }).enabled, false); // needs SELLER_ADDRESS
  assert.equal(resolveReceipts({ RECEIPT_LOG_ADDRESS: A, SELLER_ADDRESS: S, LOCAL_CHAIN_ID: "31339" }).enabled, false);
});
test("Base Sepolia receipts need a dedicated key; the chain comes from NETWORK (default Base Sepolia)", () => {
  const b = resolveReceipts({ RECEIPT_LOG_ADDRESS: A, RECEIPT_LOG_PRIVATE_KEY: K });
  assert.ok(b.enabled && b.mode === "testnet" && b.chainId === 84532 && b.rpc === "https://sepolia.base.org" && b.key === K);
  const e = resolveReceipts({ RECEIPT_LOG_ADDRESS: A, RECEIPT_LOG_PRIVATE_KEY: K, NETWORK: "eip155:11155111", RPC_URL: "https://rpc.example" });
  assert.ok(e.enabled && e.chainId === 11155111 && e.rpc === "https://rpc.example");
  assert.equal(resolveReceipts({ RECEIPT_LOG_ADDRESS: A, RECEIPT_LOG_PRIVATE_KEY: K, NETWORK: "eip155:31338" }).enabled, false);
});
test("mainnet, bad key and the seller key are refused", () => {
  for (const id of ["8453", "1", "10", "137"]) assert.equal(resolveReceipts({ RECEIPT_LOG_ADDRESS: A, RECEIPT_LOG_PRIVATE_KEY: K, RECEIPT_CHAIN_ID: id }).enabled, false);
  assert.equal(resolveReceipts({ RECEIPT_LOG_ADDRESS: A, RECEIPT_LOG_PRIVATE_KEY: "nope" }).enabled, false);
  const r = resolveReceipts({ RECEIPT_LOG_ADDRESS: A, RECEIPT_LOG_PRIVATE_KEY: K, SELLER_PRIVATE_KEY: K });
  assert.ok(!r.enabled && /dedicated/.test(r.reason));
});
