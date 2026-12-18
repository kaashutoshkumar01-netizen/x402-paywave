import test from "node:test";
import assert from "node:assert/strict";
import { explainX402Error, summarizePaymentRequired } from "../src/x402errors.ts";

test("explains known and unknown codes", () => {
  assert.match(explainX402Error("insufficient_funds"), /USDC/);
  assert.match(explainX402Error("nope"), /Unknown/);
});
test("summarizes a v2 PAYMENT-REQUIRED", () => {
  const s = summarizePaymentRequired({ x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:84532", amount: "1500", payTo: "0xabc", maxTimeoutSeconds: 60 }] });
  assert.ok(s.includes("Network: Base Sepolia (testnet)"));
  assert.ok(s.includes("Price: $0.0015 (USDC, 6 decimals)"));
});

import { friendlyPayError } from "../src/x402errors.ts";
import { SettlementLog, parseBlocklist, settlementFromHook } from "../src/settlements.ts";

test("friendlyPayError maps SDK errors", () => {
  assert.match(friendlyPayError(new Error("No scheme registered for network")), /ExactEvmScheme/);
  assert.match(friendlyPayError(new Error("Payment already attempted")), /retry/);
  assert.match(friendlyPayError(new Error("failed: insufficient_funds")), /USDC/);
});
test("settlementFromHook ignores failures and keeps tx hash", () => {
  assert.equal(settlementFromHook({ result: { success: false } }, "t"), null);
  const s = settlementFromHook({ result: { success: true, transaction: "0xabc", payer: "0xP", network: "eip155:84532" } }, "t");
  assert.equal(s?.transaction, "0xabc");
});
test("SettlementLog keeps newest first and trims", () => {
  const l = new SettlementLog(2);
  for (const t of ["1", "2", "3"]) l.add({ time: t, transaction: t, payer: "p", network: "n", route: "r" });
  assert.deepEqual(l.recent().map((x) => x.transaction), ["3", "2"]);
});
test("parseBlocklist normalises", () => {
  const b = parseBlocklist(" 0xAA, ,0xbb ");
  assert.ok(b.has("0xaa") && b.has("0xbb") && b.size === 2);
});
