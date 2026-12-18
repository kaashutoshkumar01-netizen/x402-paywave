// More EVM networks next to Base, enabled with EXTRA_NETWORKS=eip155:137,eip155:42161 (comma separated).
// USDC addresses are Circle's published native USDC contracts. TREAT THEM AS TO-BE-VERIFIED: `npm run preflight`
// reads each contract on-chain (code, decimals, symbol, EIP-712 name/version) and fails if an address is wrong.
// Whether payments can SETTLE on a network depends on your facilitator: the seller checks its /supported list at start.
export type ExtraEvm = { id: string; name: string; chainId: number; production: boolean; usdc: `0x${string}`; explorer: string; rpcDefault: string };
const n = (chainId: number, name: string, production: boolean, usdc: `0x${string}`, explorer: string, rpcDefault: string): ExtraEvm => ({ id: `eip155:${chainId}`, name, chainId, production, usdc, explorer, rpcDefault });

export const EXTRA_EVM: Record<string, ExtraEvm> = Object.fromEntries([
  n(137, "Polygon", true, "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "https://polygonscan.com", "https://polygon-rpc.com"),
  n(42161, "Arbitrum One", true, "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "https://arbiscan.io", "https://arb1.arbitrum.io/rpc"),
  n(10, "OP Mainnet", true, "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "https://optimistic.etherscan.io", "https://mainnet.optimism.io"),
  n(43114, "Avalanche C-Chain", true, "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", "https://snowtrace.io", "https://api.avax.network/ext/bc/C/rpc"),
  n(1, "Ethereum", true, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "https://etherscan.io", "https://eth.llamarpc.com"),
  n(80002, "Polygon Amoy", false, "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582", "https://amoy.polygonscan.com", "https://rpc-amoy.polygon.technology"),
  n(421614, "Arbitrum Sepolia", false, "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", "https://sepolia.arbiscan.io", "https://sepolia-rollup.arbitrum.io/rpc"),
  n(11155420, "OP Sepolia", false, "0x5fd84259d66Cd46123540766Be93DFE6D43130D7", "https://sepolia-optimism.etherscan.io", "https://sepolia.optimism.io"),
  n(43113, "Avalanche Fuji", false, "0x5425890298aed601595a70AB815c96711a31Bc65", "https://testnet.snowtrace.io", "https://api.avax-test.network/ext/bc/C/rpc"),
  n(11155111, "Ethereum Sepolia", false, "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", "https://sepolia.etherscan.io", "https://rpc.sepolia.org"),
].map((x) => [x.id, x]));

export function resolveExtraEvm(env: Record<string, string | undefined>): ExtraEvm[] {
  const ids = (env.EXTRA_NETWORKS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const out: ExtraEvm[] = [];
  for (const id of ids) {
    if (id === env.NETWORK || out.some((o) => o.id === id)) continue;
    const net = EXTRA_EVM[id];
    if (!net) throw new Error(`EXTRA_NETWORKS: unknown network ${id}. Known: ${Object.keys(EXTRA_EVM).join(", ")}`);
    if (net.production) {
      if (env.CONFIRM_MAINNET !== "yes") throw new Error(`${net.name} moves REAL money. Set CONFIRM_MAINNET=yes.`);
      if (env.FACILITATOR_AUTH !== "cdp" && (!env.FACILITATOR_URL || /x402\.org/i.test(env.FACILITATOR_URL))) throw new Error(`${net.name} needs a production facilitator that supports it (FACILITATOR_URL).`);
    }
    out.push(net);
  }
  return out;
}
export const rpcFor = (net: ExtraEvm, env: Record<string, string | undefined>) => env[`RPC_URL_${net.chainId}`] || net.rpcDefault;

// ---- EIP-712 domain of the token (needed to sign "exact" payments on a network the SDK has no default for) ----
export type Rpc = (method: string, params: unknown[]) => Promise<string>;
const decodeString = (hex: string) => { const h = hex.slice(2); if (h.length < 128) return ""; const len = parseInt(h.slice(64, 128), 16); return Buffer.from(h.slice(128, 128 + len * 2), "hex").toString("utf8"); };
export async function readTokenDomain(rpc: Rpc, token: string): Promise<{ name: string; version: string; decimals: number }> {
  const call = (data: string) => rpc("eth_call", [{ to: token, data }, "latest"]);
  const name = decodeString(await call("0x06fdde03"));
  let version = "2";
  try { const v = decodeString(await call("0x54fd4d50")); if (v) version = v; } catch { /* Circle USDC v2 uses "2" */ }
  const decimals = parseInt(await call("0x313ce567"), 16);
  if (!name) throw new Error("token has no name(); wrong address?");
  if (decimals !== 6) throw new Error(`token decimals() is ${decimals}, expected 6 (USDC)`);
  return { name, version, decimals };
}

// ---- Does the facilitator support this network? (GET {facilitator}/supported) ----
export async function facilitatorSupports(url: string, networks: string[], f: typeof fetch = fetch): Promise<{ supported: string[]; missing: string[] }> {
  const r = await f(url.replace(/\/$/, "") + "/supported", { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`facilitator /supported answered HTTP ${r.status}`);
  const j: any = await r.json();
  const have = new Set<string>((j.kinds ?? []).filter((k: any) => k.scheme === "exact").map((k: any) => String(k.network)));
  return { supported: networks.filter((x) => have.has(x)), missing: networks.filter((x) => !have.has(x)) };
}

export function tokenFor(network: string, base: { id: string; usdc: string }, svmMint?: string): string | null {
  if (network === base.id) return base.usdc;
  if (EXTRA_EVM[network]) return EXTRA_EVM[network].usdc;
  if (network.startsWith("solana:")) return svmMint ?? null;
  return null;
}
