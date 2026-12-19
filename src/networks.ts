// Separate, explicit configuration for testnet and mainnet. Pure and testable.
// Rule: a mainnet run needs BOTH a non-testnet facilitator and an explicit confirmation, so a production
// payment can never be sent to the testnet (or the reverse) by accident.
import { EXTRA_EVM } from "./evm-networks.ts";
export type NetworkId = string; // "eip155:84532", "eip155:8453", or a private chain "eip155:<LOCAL_CHAIN_ID>"
export type NetworkConfig = {
  id: NetworkId;
  name: string;
  chainId: number;
  production: boolean;
  usdc: `0x${string}`;
  explorer: string;
  defaultFacilitator: string | null; // null = you must provide one
  rpcDefault: string;
  local?: boolean; // a private chain (Hardhat/anvil): no explorer, USDC is a MockUSDC with EIP-3009
  customAsset?: boolean; // the x402 SDK has no default token for this chain: the price is sent as {amount, asset, extra} (like a private chain)
};

export const NETWORKS: Record<NetworkId, NetworkConfig> = {
  "eip155:84532": {
    id: "eip155:84532", name: "Base Sepolia", chainId: 84532, production: false,
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // docs.x402.org Networks & Token Support
    explorer: "https://sepolia.basescan.org", defaultFacilitator: "https://x402.org/facilitator", rpcDefault: "https://sepolia.base.org",
  },
  // Ethereum Sepolia: the public x402.org facilitator does NOT support it, so FACILITATOR_URL (a self-hosted `npm run facilitator`) is required.
  "eip155:11155111": {
    id: "eip155:11155111", name: "Ethereum Sepolia", chainId: 11155111, production: false,
    usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", // Circle test USDC on Ethereum Sepolia (developers.circle.com/stablecoins/usdc-contract-addresses)
    explorer: "https://sepolia.etherscan.io", defaultFacilitator: "http://127.0.0.1:4022", rpcDefault: "https://ethereum-sepolia-rpc.publicnode.com", customAsset: true,
  },
  "eip155:8453": {
    id: "eip155:8453", name: "Base Mainnet", chainId: 8453, production: true,
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // Circle native USDC on Base
    explorer: "https://basescan.org", defaultFacilitator: null, rpcDefault: "https://mainnet.base.org",
  },
};

export type Resolved = { net: NetworkConfig; facilitatorUrl: string };

// Chain ids of real networks. A private chain may never reuse one of them, so a local demo can not be mistaken for a real payment.
const REAL_CHAIN_IDS = new Set([1, 10, 56, 137, 8453, 42161, 43114, 84532, 11155111, 80002, 421614, 11155420, 43113]);

/** Private chain from env: LOCAL_CHAIN_ID + LOCAL_USDC (+ LOCAL_RPC). Returns null when not configured. */
export function localNetwork(env: Record<string, string | undefined>): NetworkConfig | null {
  if (!env.LOCAL_CHAIN_ID) return null;
  const chainId = Number(env.LOCAL_CHAIN_ID);
  if (!Number.isInteger(chainId) || chainId <= 0) throw new Error("LOCAL_CHAIN_ID must be a positive integer");
  if (REAL_CHAIN_IDS.has(chainId)) throw new Error(`LOCAL_CHAIN_ID ${chainId} is a real network. Pick another id (the private chain default is 31338).`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(env.LOCAL_USDC ?? "")) throw new Error("LOCAL_USDC must be the MockUSDC address printed by `npm run deploy:x402` in local-chain/");
  return { id: `eip155:${chainId}`, name: `Private chain ${chainId}`, chainId, production: false, usdc: env.LOCAL_USDC as `0x${string}`, explorer: "", defaultFacilitator: "http://127.0.0.1:4022", rpcDefault: env.LOCAL_RPC || "http://127.0.0.1:8545", local: true };
}

export function resolveNetwork(env: Record<string, string | undefined>): Resolved {
  const id = (env.NETWORK ?? "eip155:84532") as NetworkId;
  const loc = localNetwork(env);
  const net = loc && loc.id === id ? loc : NETWORKS[id];
  if (!net) throw new Error(`NETWORK must be one of: ${[...Object.keys(NETWORKS), ...(loc ? [loc.id] : [])].join(", ")}`);
  const cdp = env.FACILITATOR_AUTH === "cdp"; // Coinbase CDP: the @coinbase/x402 package supplies the URL and auth headers
  const url = cdp ? "cdp" : (env.FACILITATOR_URL ?? net.defaultFacilitator ?? "").trim();
  if (net.production) {
    if (env.CONFIRM_MAINNET !== "yes") throw new Error("Mainnet moves REAL money. Set CONFIRM_MAINNET=yes to confirm.");
    if (!url) throw new Error("Mainnet needs FACILITATOR_URL (a production facilitator that supports Base Mainnet, for example Coinbase CDP).");
    if (/x402\.org/i.test(url)) throw new Error("The public x402.org facilitator is testnet only. Use a production facilitator for mainnet.");
    if (env.SIGNED_RECEIPTS === "on" && env.SIGNING_PRIVATE_KEY && env.SELLER_ADDRESS) { /* dedicated-key rule is checked in seller.ts */ }
  } else if (!url) {
    throw new Error("FACILITATOR_URL is required.");
  }
  return { net, facilitatorUrl: url };
}

export function txUrl(network: string, hash: string): string | null {
  if (network.startsWith("solana:")) return solTxUrl(network, hash);
  const n = NETWORKS[network as NetworkId] ?? EXTRA_EVM[network];
  return n && n.explorer && /^0x[0-9a-fA-F]{64}$/.test(hash) ? `${n.explorer}/tx/${hash}` : null;
}
export function addressUrl(network: string, addr: string): string | null {
  const n = NETWORKS[network as NetworkId] ?? EXTRA_EVM[network];
  return n && n.explorer && /^0x[0-9a-fA-F]{40}$/.test(addr) ? `${n.explorer}/address/${addr}` : null;
}

// ---------- Solana (SVM) ----------
// CAIP-2 ids and USDC mints as documented for x402 (docs.x402.org Networks & Token Support). Verify before real use.
export type SvmConfig = { id: string; name: string; production: boolean; usdcMint: string; cluster: "devnet" | "mainnet-beta"; rpcDefault: string };
export const SVM_NETWORKS: Record<string, SvmConfig> = {
  "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": { id: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", name: "Solana Devnet", production: false, usdcMint: "4zMMC9srt5Ri5X14GAgXhaHii3GfPVQqvJMCTb9W4GEg", cluster: "devnet", rpcDefault: "https://api.devnet.solana.com" },
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": { id: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", name: "Solana Mainnet", production: true, usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", cluster: "mainnet-beta", rpcDefault: "https://api.mainnet-beta.solana.com" },
};
const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
export const isSolAddress = (a: string) => a.length >= 32 && a.length <= 44 && B58.test(a);
export const isSolSignature = (s: string) => s.length >= 64 && s.length <= 90 && B58.test(s);

// Optional second payment option next to Base. Off unless SOLANA_PAY_TO is set.
export function resolveSolana(env: Record<string, string | undefined>): { cfg: SvmConfig; payTo: string } | null {
  if (!env.SOLANA_PAY_TO) return null;
  const cfg = SVM_NETWORKS[env.SOLANA_NETWORK === "mainnet" ? "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" : "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"];
  if (!isSolAddress(env.SOLANA_PAY_TO)) throw new Error("SOLANA_PAY_TO must be a Solana (base58) address");
  if (cfg.production) {
    if (env.CONFIRM_MAINNET !== "yes") throw new Error("Solana mainnet moves REAL money. Set CONFIRM_MAINNET=yes.");
    if (env.FACILITATOR_AUTH !== "cdp" && (!env.FACILITATOR_URL || /x402\.org/i.test(env.FACILITATOR_URL))) throw new Error("Solana mainnet needs a production facilitator that supports Solana.");
  }
  return { cfg, payTo: env.SOLANA_PAY_TO };
}
export function solTxUrl(network: string, sig: string): string | null {
  const c = SVM_NETWORKS[network];
  return c && isSolSignature(sig) ? `https://explorer.solana.com/tx/${sig}${c.cluster === "devnet" ? "?cluster=devnet" : ""}` : null;
}
