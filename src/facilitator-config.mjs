// (plain .mjs so `node facilitator.mjs` works on every Node version)
// Settings for the self-hosted facilitator (facilitator.mjs). Pure and testable.
// Allowed chains: the private chain 31338 and Ethereum Sepolia 11155111 (test tokens only). Any mainnet id is refused.
// The x402.org public facilitator does not support Ethereum Sepolia, so this one is how Sepolia payments get verified and settled.
export const FACILITATOR_ALLOWED = new Set([31338, 11155111]);
const MAINNETS = new Set([1, 10, 56, 137, 8453, 42161, 43114]);

export function resolveFacilitator(env) {
  const chainId = Number(env.FACILITATOR_CHAIN_ID || env.LOCAL_CHAIN_ID || 31338);
  if (!Number.isInteger(chainId) || chainId <= 0) throw new Error("FACILITATOR_CHAIN_ID must be a positive integer");
  if (MAINNETS.has(chainId)) throw new Error(`chain ${chainId} is a MAINNET. This facilitator is for test chains only.`);
  if (!FACILITATOR_ALLOWED.has(chainId)) throw new Error(`chain ${chainId} is not allowed. Use 31338 (private chain) or 11155111 (Ethereum Sepolia).`);
  const rpc = env.FACILITATOR_RPC || (chainId === 31338 ? env.LOCAL_RPC || "http://127.0.0.1:8548" : env.RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com");
  const token = env.FACILITATOR_TOKEN || (chainId === 31338 ? env.LOCAL_USDC : "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238") || "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(token)) throw new Error("token address missing or invalid (FACILITATOR_TOKEN, or LOCAL_USDC on chain 31338).");
  const key = env.FACILITATOR_PRIVATE_KEY || env.SELLER_PRIVATE_KEY || "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("FACILITATOR_PRIVATE_KEY missing or invalid. Use a dedicated test wallet that holds only gas (ETH) for settlement.");
  if (env.FACILITATOR_PRIVATE_KEY && env.SELLER_PRIVATE_KEY && env.FACILITATOR_PRIVATE_KEY === env.SELLER_PRIVATE_KEY && chainId !== 31338) throw new Error("On a public testnet the facilitator gas key must not be the seller key.");
  const port = Number(env.FACILITATOR_PORT || 4022);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("FACILITATOR_PORT is invalid");
  const host = env.FACILITATOR_HOST || "127.0.0.1"; // loopback by default: anyone who can reach it could spend the gas wallet
  return { chainId, network: `eip155:${chainId}`, rpc, token, key, port, host, name: chainId === 31338 ? "Paywave Local" : "Ethereum Sepolia" };
}
