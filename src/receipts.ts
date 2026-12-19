// On-chain receipt logging: private chain 31338 (unlocked seller account) or a public testnet (dedicated RECEIPT_LOG_PRIVATE_KEY). See src/receipts-config.ts.
import {
  createPublicClient, createWalletClient, http, defineChain, parseAbi
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { friendlyError } from "./errors.ts";
import { resolveReceipts } from "./receipts-config.ts";

const cfg = resolveReceipts(process.env);
if (!cfg.enabled && process.env.RECEIPT_LOG_ADDRESS) console.warn("[receipts] off:", cfg.reason);
const chainId = cfg.enabled ? cfg.chainId : 31338;
const rpc = cfg.enabled ? cfg.rpc : (process.env.LOCAL_RPC || "http://127.0.0.1:8545");

const chain = defineChain({
  id: chainId,
  name: cfg.enabled ? cfg.name : "Private Hardhat",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } }
});

const abi = parseAbi([
  "function owner() view returns (address)",
  "function recordReceipt(address buyer, string route, uint256 amountMicroUsdc, bytes32 commitment)",
  "function getReceiptCount() view returns (uint256)",
  "function getReceipts(uint256 offset, uint256 limit) view returns ((address buyer, string route, uint256 amountMicroUsdc, bytes32 commitment, uint256 timestamp)[])"
]);

const address = (cfg.enabled ? cfg.address : process.env.RECEIPT_LOG_ADDRESS) as `0x${string}` | undefined;

export const receiptsEnabled = cfg.enabled;
export const receiptsChain = cfg.enabled ? { chainId: cfg.chainId, name: cfg.name, mode: cfg.mode } : null;

const publicClient = createPublicClient({ chain, transport: http(rpc) });
const wallet = cfg.enabled
  ? createWalletClient({ account: cfg.key ? privateKeyToAccount(cfg.key as `0x${string}`) : (cfg.seller as `0x${string}`), chain, transport: http(rpc) })
  : null;

let queue: Promise<unknown> = Promise.resolve();

// Sends one receipt transaction. Calls are queued one after another so the seller wallet's nonce never collides inside this process.
// Resolves with the transaction hash (null when receipts are not configured); rejects when the transaction fails.
export function sendReceipt(
  buyer: `0x${string}`,
  route: string,
  amountMicro: number,
  commitment: `0x${string}`
): Promise<`0x${string}` | null> {
  if (!wallet || !address) return Promise.resolve(null);
  const job = queue.then(async () => {
    const owner = await publicClient.readContract({
      address, abi, functionName: "owner"
    });
    if (owner.toLowerCase() !== wallet.account.address.toLowerCase()) {
      throw new Error("ReceiptLog owner does not match the receipt wallet (SELLER_ADDRESS on a private chain, RECEIPT_LOG_PRIVATE_KEY on a testnet).");
    }
    const { request } = await publicClient.simulateContract({
      account: wallet.account,
      address,
      abi,
      functionName: "recordReceipt",
      args: [buyer, route, BigInt(amountMicro), commitment]
    });
    const hash = await wallet.writeContract(request);
    const mined = await publicClient.waitForTransactionReceipt({ hash });
    if (mined.status !== "success") throw new Error("Receipt transaction reverted.");
    console.log("On-chain receipt recorded:", hash);
    return hash;
  });
  queue = job.catch(() => {});
  return job;
}

export function recordReceipt(
  buyer: `0x${string}`,
  route: string,
  amountMicro: number,
  commitment: `0x${string}`
) {
  sendReceipt(buyer, route, amountMicro, commitment)
    .catch(e => console.warn("Receipt failed (payment remains successful):", friendlyError(e)));
}

export async function receiptCount(): Promise<number | null> {
  if (!address) return null;
  try {
    return Number(await publicClient.readContract({
      address, abi, functionName: "getReceiptCount"
    }));
  } catch {
    return null;
  }
}

export function payerFromHeader(header: string | undefined): `0x${string}` {
  const zero = "0x0000000000000000000000000000000000000000" as const;
  if (!header) return zero;
  try {
    const json = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    const from = json?.payload?.authorization?.from ?? json?.authorization?.from;
    return typeof from === "string" && from.startsWith("0x")
      ? from as `0x${string}` : zero;
  } catch {
    return zero;
  }
}

export type OnChainReceipt = {
  index: number; buyer: string; route: string; amountMicro: number;
  commitment: string; time: string;
};

export async function readReceipts(offset: number, limit: number): Promise<OnChainReceipt[]> {
  if (!address) return [];
  const rows = await publicClient.readContract({
    address, abi, functionName: "getReceipts",
    args: [BigInt(offset), BigInt(limit)]
  }) as readonly {
    buyer: string; route: string; amountMicroUsdc: bigint;
    commitment: string; timestamp: bigint;
  }[];
  return rows.map((r, i) => ({
    index: offset + i,
    buyer: r.buyer,
    route: r.route,
    amountMicro: Number(r.amountMicroUsdc),
    commitment: r.commitment,
    time: new Date(Number(r.timestamp) * 1000).toISOString()
  }));
}
