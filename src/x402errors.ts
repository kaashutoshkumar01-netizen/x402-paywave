// Plain-language explanations of the error codes in the x402 v2 specification
// (raw.githubusercontent.com/x402-foundation/x402/main/specs/x402-specification-v2.md).
// Clients should match on these codes, never on message text.
export const X402_ERRORS: Record<string, { meaning: string; fix: string }> = {
  insufficient_funds: { meaning: "The buyer wallet does not hold enough of the token.", fix: "Fund the buyer with Base Sepolia USDC (faucet.circle.com)." },
  invalid_network: { meaning: "The payment is for a different network than the seller accepts.", fix: "Use Base Sepolia (eip155:84532) on both sides." },
  invalid_payload: { meaning: "The signed payment could not be read.", fix: "Update @x402/fetch and @x402/evm to matching versions." },
  invalid_payment_requirements: { meaning: "The chosen requirements do not match what the seller offered.", fix: "Re-request the price (the tier may have changed) and pay again." },
  invalid_scheme: { meaning: "The payment scheme is wrong for this route.", fix: "Use the 'exact' scheme." },
  unsupported_scheme: { meaning: "The facilitator does not support this scheme or network.", fix: "Check GET /supported on the facilitator." },
  invalid_x402_version: { meaning: "Client and server speak different x402 versions (v1 uses X-PAYMENT, v2 uses PAYMENT-SIGNATURE).", fix: "Use v2 packages on both sides." },
  invalid_transaction_state: { meaning: "The on-chain transfer did not succeed.", fix: "Check the transaction on Basescan and retry." },
  unexpected_verify_error: { meaning: "The facilitator failed while verifying.", fix: "Retry; check x402.org/facilitator is reachable." },
  unexpected_settle_error: { meaning: "The facilitator failed while settling.", fix: "Retry; the payment may not have been charged." },
  invalid_exact_evm_payload_authorization_valid_after: { meaning: "The authorization is not valid yet (validAfter is in the future).", fix: "Check the buyer's clock." },
  invalid_exact_evm_payload_authorization_valid_before: { meaning: "The authorization expired (validBefore passed).", fix: "Retry quickly; check the buyer's clock." },
  invalid_exact_evm_payload_authorization_value_mismatch: { meaning: "The signed amount differs from the price.", fix: "The price changed with demand; fetch /price and pay again." },
  invalid_exact_evm_payload_signature: { meaning: "The EIP-712 signature does not match the payer.", fix: "Use the same key that holds the USDC." },
  invalid_exact_evm_payload_recipient_mismatch: { meaning: "The authorization pays a different address than payTo.", fix: "Check SELLER_ADDRESS in the seller's .env." },
  settlement_pending: { meaning: "Not final yet: the transaction may still confirm.", fix: "Wait a few seconds and check the transaction hash." },
};

export function explainX402Error(code: string): string {
  const e = X402_ERRORS[code];
  return e ? `${e.meaning} ${e.fix}` : `Unknown x402 error code: ${code}`;
}

const NETWORKS: Record<string, string> = {
  "eip155:84532": "Base Sepolia (testnet)",
  "eip155:8453": "Base (mainnet)",
  "eip155:43113": "Avalanche Fuji (testnet)",
  "eip155:43114": "Avalanche (mainnet)",
  "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": "Solana devnet",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "Solana mainnet",
};

// Turn a decoded PAYMENT-REQUIRED object (v2) into a short readable summary.
export function summarizePaymentRequired(pr: any): string[] {
  const a = pr?.accepts?.[0];
  if (!a) return ["No payment options found."];
  const usd = a.amount !== undefined && /^\d+$/.test(String(a.amount)) ? `$${(Number(a.amount) / 1e6).toFixed(4)} (USDC, 6 decimals)` : String(a.amount);
  return [
    `x402 version: ${pr.x402Version}`,
    `Scheme: ${a.scheme}`,
    `Network: ${NETWORKS[a.network] ?? a.network}`,
    `Price: ${usd}`,
    `Pay to: ${a.payTo ?? "?"}`,
    `Valid for: ${a.maxTimeoutSeconds ?? "?"} s`,
  ];
}

// Errors thrown by the client SDK (docs.x402.org buyer quickstart, section "Error Handling")
// plus our own spending guard / spendControls aborts.
export function friendlyPayError(e: unknown): string {
  const m = String((e as Error)?.message ?? e);
  if (/No scheme registered/i.test(m)) return "No payment scheme for this network: register ExactEvmScheme for eip155:*.";
  if (/Payment already attempted/i.test(m)) return "The payment was attempted once and the retry still failed: check the buyer's USDC and the price.";
  if (/Spending guard/i.test(m)) return m;
  if (/maxAmountPerPayment|spend control/i.test(m)) return "Blocked by the SDK spend control (price above MAX_PER_CALL_USD).";
  const code = Object.keys(X402_ERRORS).find((k) => m.includes(k));
  if (code) return explainX402Error(code);
  return m.slice(0, 160);
}
