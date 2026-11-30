// OPTIONAL: record each paid call on-chain in ReceiptLog.sol (Base Sepolia).
// Enabled only when RECEIPT_LOG_ADDRESS and SELLER_PRIVATE_KEY are set in .env.
// The seller wallet pays the small gas fee, so it needs Base Sepolia ETH.
import { createPublicClient, createWalletClient, fallback, http, parseAbi } from "viem";
import { friendlyError } from "./errors.ts";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const abi = parseAbi([
  "function recordReceipt(address buyer, string route, uint256 amountMicroUsdc, bytes32 commitment)",
  "function getReceiptCount() view returns (uint256)",
  "function getReceipts(uint256 offset, uint256 limit) view returns ((address buyer, string route, uint256 amountMicroUsdc, bytes32 commitment, uint256 timestamp)[])",
]);

// Course pattern: private RPC first (BASE_SEPOLIA_RPC_URL), then the public node as fallback.
const transport = fallback([...(process.env.BASE_SEPOLIA_RPC_URL ? [http(process.env.BASE_SEPOLIA_RPC_URL)] : []), http()]);

const address = process.env.RECEIPT_LOG_ADDRESS as `0x${string}` | undefined;
const key = process.env.SELLER_PRIVATE_KEY as `0x${string}` | undefined;

export const receiptsEnabled = Boolean(address && key);

const publicClient = createPublicClient({ chain: baseSepolia, transport });
const wallet = receiptsEnabled
  ? createWalletClient({ account: privateKeyToAccount(key!), chain: baseSepolia, transport })
  : null;

let queue: Promise<unknown> = Promise.resolve(); // send one at a time so nonces do not clash

export function recordReceipt(buyer: `0x${string}`, route: string, amountMicro: number, commitment: `0x${string}`) {
  if (!wallet || !address) return;
  queue = queue
    .then(async () => {
      // Course pattern: simulate first, so a revert is found before spending gas.
      const { request } = await publicClient.simulateContract({
        account: wallet.account,
        address,
        abi,
        functionName: "recordReceipt",
        args: [buyer, route, BigInt(amountMicro), commitment],
      });
      return wallet.writeContract(request);
    })
    .then((hash) => console.log(`Receipt tx: https://sepolia.basescan.org/tx/${hash}`))
    .catch((e) => console.warn("Receipt failed (payment still succeeded):", friendlyError(e)));
}

export async function receiptCount(): Promise<number | null> {
  if (!address) return null;
  try {
    return Number(await publicClient.readContract({ address, abi, functionName: "getReceiptCount" }));
  } catch {
    return null;
  }
}

// Best effort: read the payer address out of the PAYMENT-SIGNATURE header (base64 JSON).
// The exact shape can differ between x402 versions, so this falls back to the zero address.
export function payerFromHeader(header: string | undefined): `0x${string}` {
  const zero = "0x0000000000000000000000000000000000000000" as const;
  if (!header) return zero;
  try {
    const json = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    const from = json?.payload?.authorization?.from ?? json?.authorization?.from;
    return typeof from === "string" && from.startsWith("0x") ? (from as `0x${string}`) : zero;
  } catch {
    return zero;
  }
}

export type OnChainReceipt = { index: number; buyer: string; route: string; amountMicro: number; commitment: string; time: string };

// Paged read of on-chain receipts (newest page first when you pass offset from the end).
export async function readReceipts(offset: number, limit: number): Promise<OnChainReceipt[]> {
  if (!address) return [];
  const rows = (await publicClient.readContract({ address, abi, functionName: "getReceipts", args: [BigInt(offset), BigInt(limit)] })) as readonly {
    buyer: string; route: string; amountMicroUsdc: bigint; commitment: string; timestamp: bigint;
  }[];
  return rows.map((r, i) => ({
    index: offset + i,
    buyer: r.buyer,
    route: r.route,
    amountMicro: Number(r.amountMicroUsdc),
    commitment: r.commitment,
    time: new Date(Number(r.timestamp) * 1000).toISOString(),
  }));
}
