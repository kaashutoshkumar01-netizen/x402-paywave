// Connects the task service to TaskEscrow (contracts/TaskEscrow.sol): read an escrow, and as the verifier confirm delivery with the receipt digest.
// Reading and calldata are plain JSON-RPC + ABI words (tested against a real anvil chain); sending a transaction is injected (viem in seller.ts).
export const SEL = { getTask: "0x15a29035", confirmDelivery: "0x035040d0" } as const;
export type Rpc = (method: string, params: unknown[]) => Promise<any>;
export type OnChainTask = { buyer: string; provider: string; token: string; amount: bigint; deadline: number; deliveredAt: number; disputedAt: number; status: number; receiptHash: string };
export const STATUS = ["None", "Open", "Delivered", "Disputed", "Released", "Refunded"] as const;

export type EscrowChain = {
  getTask(id: string): Promise<OnChainTask>;
  confirmDelivery(id: string, digest: string): Promise<string>; // returns the tx hash
};
export type EscrowConfig = { chain: EscrowChain; provider: string; token: string; now?: () => number };

const isB32 = (s: string) => /^0x[0-9a-fA-F]{64}$/.test(s);
export const isEscrowId = isB32;
const word = (hex: string, i: number) => hex.slice(2 + i * 64, 2 + (i + 1) * 64);
const addr = (w: string) => `0x${w.slice(24)}`.toLowerCase();

export function decodeTask(hex: string): OnChainTask {
  if (typeof hex !== "string" || hex.length < 2 + 64 * 9) throw new Error("unexpected escrow response");
  return { buyer: addr(word(hex, 0)), provider: addr(word(hex, 1)), token: addr(word(hex, 2)), amount: BigInt("0x" + word(hex, 3)), deadline: Number(BigInt("0x" + word(hex, 4))), deliveredAt: Number(BigInt("0x" + word(hex, 5))), disputedAt: Number(BigInt("0x" + word(hex, 6))), status: Number(BigInt("0x" + word(hex, 7))), receiptHash: "0x" + word(hex, 8) };
}

export function makeEscrowChain(escrowAddress: string, rpc: Rpc, send: (to: string, data: string) => Promise<string>): EscrowChain {
  return {
    async getTask(id) {
      if (!isB32(id)) throw new Error("escrowId must be 32 bytes (0x + 64 hex)");
      return decodeTask(await rpc("eth_call", [{ to: escrowAddress, data: SEL.getTask + id.slice(2) }, "latest"]));
    },
    async confirmDelivery(id, digest) {
      if (!isB32(id) || !isB32(digest)) throw new Error("id and digest must be 32 bytes");
      return send(escrowAddress, SEL.confirmDelivery + id.slice(2) + digest.slice(2));
    },
  };
}

// Is this escrow a valid backing for a task we are about to run? Returns an error text, or null.
export function checkEscrowForTask(t: OnChainTask, want: { provider: string; token: string; minAmount: bigint; nowSec: number; marginSec?: number }): string | null {
  if (t.status === 0) return "escrow not found (open it first)";
  if (t.status !== 1) return `escrow is ${STATUS[t.status] ?? t.status}, not Open`;
  if (t.provider.toLowerCase() !== want.provider.toLowerCase()) return "escrow provider is not this Paywave seller wallet";
  if (t.token.toLowerCase() !== want.token.toLowerCase()) return "escrow token is not the USDC this seller accepts";
  if (t.amount < want.minAmount) return `escrow amount ${t.amount} is below the required ${want.minAmount}`;
  if (t.deadline < want.nowSec + (want.marginSec ?? 120)) return "escrow deadline is too close; open one with a later deadline";
  return null;
}
