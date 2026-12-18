// On-chain receipt logging on the private local Hardhat network (chain 31338).
import {
  createPublicClient, createWalletClient, http, defineChain, parseAbi
} from "viem";
import { friendlyError } from "./errors.ts";

const chainId = Number(process.env.LOCAL_CHAIN_ID || 31338);
const rpc = process.env.LOCAL_RPC || "http://127.0.0.1:8545";

const chain = defineChain({
  id: chainId,
  name: "Private Hardhat",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } }
});

const abi = parseAbi([
  "function owner() view returns (address)",
  "function recordReceipt(address buyer, string route, uint256 amountMicroUsdc, bytes32 commitment)",
  "function getReceiptCount() view returns (uint256)",
  "function getReceipts(uint256 offset, uint256 limit) view returns ((address buyer, string route, uint256 amountMicroUsdc, bytes32 commitment, uint256 timestamp)[])"
]);

const address = process.env.RECEIPT_LOG_ADDRESS as `0x${string}` | undefined;
const seller = process.env.SELLER_ADDRESS as `0x${string}` | undefined;

export const receiptsEnabled = Boolean(address && seller && chainId === 31338);

const publicClient = createPublicClient({ chain, transport: http(rpc) });
const wallet = receiptsEnabled
  ? createWalletClient({ account: seller!, chain, transport: http(rpc) })
  : null;

let queue: Promise<unknown> = Promise.resolve();

export function recordReceipt(
  buyer: `0x${string}`,
  route: string,
  amountMicro: number,
  commitment: `0x${string}`
) {
  if (!wallet || !address) return;
  queue = queue
    .then(async () => {
      const owner = await publicClient.readContract({
        address, abi, functionName: "owner"
      });
      if (owner.toLowerCase() !== wallet.account.address.toLowerCase()) {
        throw new Error("ReceiptLog owner does not match seller wallet.");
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
    })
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
