// Puts a confirmed ChainPay payment into the same audit trail as every x402 API payment:
// the Merkle ledger (so it gets an entry id, a proof, and can be disputed or refunded) and the settlement log.
// Pure: no network, no files. The seller calls it from ChainPay's onSettled hook and once at start-up (backfill).
import { createHash } from "node:crypto";
import { makeCommitment } from "./commit.ts";
import type { Ledger, Entry } from "./ledger.ts";
import type { SettlementLog } from "./settlements.ts";

export type SettledChainPayment = { txHash: string; chainId: number; sender: string; to: string; amountMicro: number; block: number | null; method: string; settledAt: string | null; createdAt: string };
export type ChainReceipt = { body: string; nonce: string; commitment: string };

// The receipt is deterministic: the same transaction always gives the same commitment. That is what makes a second
// attempt to record the same transaction detectable (duplicate protection) and lets anyone re-check it with the Verify tool.
export function chainReceipt(p: SettledChainPayment): ChainReceipt {
  const body = JSON.stringify({ kind: "chain-pay", txHash: p.txHash.toLowerCase(), chainId: p.chainId, payer: p.sender.toLowerCase(), receiver: p.to.toLowerCase(), amountMicro: p.amountMicro, block: p.block, method: p.method });
  const nonce = createHash("sha256").update("paywave-chain-pay:" + p.txHash.toLowerCase()).digest("hex");
  return { body, nonce, commitment: makeCommitment(body, nonce).commitment };
}

export function findByCommitment(ledger: Ledger, commitment: string): Entry | null {
  const c = commitment.toLowerCase();
  for (const b of ledger.blocks) for (const e of b.entries) if (e.commitment.toLowerCase() === c) return e;
  return ledger.pending.find((e) => e.commitment.toLowerCase() === c) ?? null;
}

export type Recorded = { entry: Entry; receipt: ChainReceipt; duplicate: boolean };

export function recordChainPayment(ledger: Ledger, settlements: SettlementLog, p: SettledChainPayment, nowIso: string): Recorded {
  const receipt = chainReceipt(p);
  const old = findByCommitment(ledger, receipt.commitment);
  if (old) return { entry: old, receipt, duplicate: true }; // the same transaction is never added twice
  const time = p.settledAt ?? nowIso;
  const entry = ledger.add({ time, route: "/chain-pay", priceMicro: p.amountMicro, buyer: p.sender, commitment: receipt.commitment, tier: "normal" });
  if (!settlements.has(p.txHash)) settlements.add({ time, transaction: p.txHash, payer: p.sender, network: `eip155:${p.chainId}`, route: "/chain-pay" });
  return { entry, receipt, duplicate: false };
}

// At start-up: any payment that settled before this feature existed (or while the ledger could not be saved) is added now.
export function backfillChainPayments(ledger: Ledger, settlements: SettlementLog, payments: (SettledChainPayment & { status: string })[], nowIso: string): number {
  let n = 0;
  for (const p of payments) {
    if (p.status !== "settled" || !p.txHash) continue;
    if (!recordChainPayment(ledger, settlements, p, nowIso).duplicate) n++;
  }
  return n;
}
