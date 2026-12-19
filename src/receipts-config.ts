// Which chain the on-chain ReceiptLog lives on, and how the seller signs for it. Pure and testable.
//  - private chain 31338 (Hardhat/anvil): the seller account is unlocked on the node (SELLER_ADDRESS), as before.
//  - public testnet (Base Sepolia 84532, Ethereum Sepolia 11155111): needs RECEIPT_LOG_PRIVATE_KEY, a DEDICATED throw-away key that
//    owns the ReceiptLog and holds a little test ETH. It must not be the payTo wallet. Mainnet ids are refused.
export const RECEIPT_TESTNETS: Record<number, { name: string; rpc: string }> = {
  84532: { name: "Base Sepolia", rpc: "https://sepolia.base.org" },
  11155111: { name: "Ethereum Sepolia", rpc: "https://ethereum-sepolia-rpc.publicnode.com" },
};
export type ReceiptConfig =
  | { enabled: false; reason: string }
  | { enabled: true; mode: "private" | "testnet"; chainId: number; name: string; rpc: string; address: string; seller: string | null; key: string | null };

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const KEY = /^0x[0-9a-fA-F]{64}$/;

export function resolveReceipts(env: Record<string, string | undefined>): ReceiptConfig {
  const address = env.RECEIPT_LOG_ADDRESS ?? "";
  if (!address) return { enabled: false, reason: "RECEIPT_LOG_ADDRESS not set" };
  if (!ADDR.test(address)) return { enabled: false, reason: "RECEIPT_LOG_ADDRESS is not a valid address" };
  const key = env.RECEIPT_LOG_PRIVATE_KEY ?? "";
  if (!key) { // private chain, as before
    const chainId = Number(env.LOCAL_CHAIN_ID || 31338);
    if (chainId !== 31338 || !env.SELLER_ADDRESS) return { enabled: false, reason: "private-chain receipts need chain 31338 and SELLER_ADDRESS" };
    return { enabled: true, mode: "private", chainId, name: "Private Hardhat", rpc: env.LOCAL_RPC || "http://127.0.0.1:8545", address, seller: env.SELLER_ADDRESS, key: null };
  }
  if (!KEY.test(key)) return { enabled: false, reason: "RECEIPT_LOG_PRIVATE_KEY is not a valid private key" };
  const net = (env.RECEIPT_CHAIN_ID || (env.NETWORK ?? "eip155:84532").replace(/^eip155:/, ""));
  const chainId = Number(net);
  const t = RECEIPT_TESTNETS[chainId];
  if (!t) return { enabled: false, reason: `receipts with a key are allowed only on test networks (${Object.keys(RECEIPT_TESTNETS).join(", ")}), not chain ${net}` };
  if (env.SELLER_PRIVATE_KEY && env.SELLER_PRIVATE_KEY === key) return { enabled: false, reason: "RECEIPT_LOG_PRIVATE_KEY must be a dedicated key, not the seller key" };
  return { enabled: true, mode: "testnet", chainId, name: t.name, rpc: env.RECEIPT_RPC || env.RPC_URL || t.rpc, address, seller: null, key };
}
