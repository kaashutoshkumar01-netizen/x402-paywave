// wagmi config, same shape as the Pick A Side course: createConfig + a fallback transport (private RPC first, public node second).
import { createConfig, fallback, http } from "wagmi";
import { baseSepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";

const rpc = import.meta.env.VITE_RPC_URL as string | undefined;

export const config = createConfig({
  chains: [baseSepolia],
  connectors: [injected()], // MetaMask and other browser wallets
  transports: { [baseSepolia.id]: fallback([...(rpc ? [http(rpc)] : []), http()]) },
});

export const SELLER_URL = ((import.meta.env.VITE_SELLER_URL as string) || "http://localhost:4021").replace(/\/$/, "");
export const RECEIPT_LOG = (import.meta.env.VITE_RECEIPT_LOG as `0x${string}` | undefined) || undefined;
export const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as const; // Base Sepolia USDC
