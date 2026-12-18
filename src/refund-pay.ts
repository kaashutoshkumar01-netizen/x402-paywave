// Pays a refund: a NEW token transfer from the seller wallet back to the payer (x402 payments are final on chain).
// Works on any chain the ChainIO talks to, so the same code refunds on the private Hardhat chain (31338) and on Base Sepolia.
// "Refunded" is only returned when the receipt succeeded AND the payer's balance rose by the refund amount.
import type { ChainIO } from "./chain-pay.ts";

export type RefundResult = { tx: string; block: number };

export async function executeRefund(chain: ChainIO, refund: { payer: string; amountMicro: number }): Promise<RefundResult> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(refund.payer)) throw new Error("refund payer is not a valid address");
  if (!Number.isSafeInteger(refund.amountMicro) || refund.amountMicro <= 0) throw new Error("refund amount must be positive");
  const funds = await chain.balanceOf(chain.sender);
  if (funds < BigInt(refund.amountMicro)) throw new Error(`seller wallet has ${Number(funds) / 1e6} USDC, needs ${refund.amountMicro / 1e6}`);
  const before = await chain.balanceOf(refund.payer);
  const tx = await chain.transfer(refund.payer, BigInt(refund.amountMicro));
  const r = await chain.waitReceipt(tx);
  if (!r.ok) throw new Error(`refund transaction reverted: ${tx}`);
  const after = await chain.balanceOf(refund.payer);
  if (after - before !== BigInt(refund.amountMicro)) throw new Error(`payer balance did not rise by the refund amount: ${tx}`);
  return { tx, block: r.block };
}
