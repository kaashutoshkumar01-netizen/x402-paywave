// Pre-flight checks before pointing Paywave at real money. Pure: the RPC is injected, so it is unit-tested offline.
import { resolveNetwork, NETWORKS } from "./networks.ts";

export type Rpc = (method: string, params: unknown[]) => Promise<string>;
export type Check = { level: "pass" | "warn" | "fail"; name: string; detail: string };

const decodeString = (hex: string) => { const h = hex.slice(2); if (h.length < 128) return ""; const len = parseInt(h.slice(64, 128), 16); return Buffer.from(h.slice(128, 128 + len * 2), "hex").toString("utf8"); };

export async function runPreflight(env: Record<string, string | undefined>, rpc: Rpc): Promise<Check[]> {
  const out: Check[] = []; const add = (level: Check["level"], name: string, detail: string) => out.push({ level, name, detail });
  let net;
  try { net = resolveNetwork(env).net; add("pass", "Network configuration", `${net.name} (${net.id})${net.production ? ", REAL MONEY" : ", testnet"}`); }
  catch (e) { add("fail", "Network configuration", (e as Error).message); return out; }
  const seller = env.SELLER_ADDRESS ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(seller) || /^0x0+$/.test(seller)) add("fail", "SELLER_ADDRESS", "must be a real 0x wallet address you control"); else add("pass", "SELLER_ADDRESS", "valid format");
  try {
    const chain = parseInt(await rpc("eth_chainId", []), 16);
    add(chain === net.chainId ? "pass" : "fail", "RPC chain id", chain === net.chainId ? `RPC is on chain ${chain}` : `RPC is on chain ${chain} but NETWORK expects ${net.chainId}`);
    const code = await rpc("eth_getCode", [net.usdc, "latest"]);
    add(code.length > 4 ? "pass" : "fail", "USDC contract", code.length > 4 ? `contract code found at ${net.usdc}` : `no contract at ${net.usdc} on this chain`);
    if (code.length > 4) {
      const dec = parseInt(await rpc("eth_call", [{ to: net.usdc, data: "0x313ce567" }, "latest"]), 16);
      const sym = decodeString(await rpc("eth_call", [{ to: net.usdc, data: "0x95d89b41" }, "latest"]));
      add(dec === 6 ? "pass" : "fail", "USDC decimals", `decimals() = ${dec} (prices assume 6)`);
      add(sym === "USDC" ? "pass" : "warn", "USDC symbol", `symbol() = "${sym}"`);
    }
  } catch (e) { add("fail", "RPC reachable", `RPC call failed: ${(e as Error).message}`); }
  if (net.production) {
    const prod = env.NODE_ENV === "production";
    add(prod ? "pass" : "warn", "NODE_ENV", prod ? "production" : "set NODE_ENV=production");
    add((env.SESSION_SECRET ?? "").length >= 32 ? "pass" : "fail", "SESSION_SECRET", "needs 32+ random characters");
    add(env.DATABASE_URL ? "pass" : "fail", "DATABASE_URL", env.DATABASE_URL ? "set" : "records would be lost on redeploy");
    add(env.REDIS_URL ? "pass" : "warn", "REDIS_URL", env.REDIS_URL ? "set" : "rate limits would not be shared across servers");
    add(env.CORS_ORIGIN && env.CORS_ORIGIN !== "*" ? "pass" : "warn", "CORS_ORIGIN", env.CORS_ORIGIN && env.CORS_ORIGIN !== "*" ? env.CORS_ORIGIN : "set to your site, not *");
    add(env.ADMIN_EMAIL ? "pass" : "fail", "ADMIN_EMAIL", env.ADMIN_EMAIL ? "set" : "nobody could approve providers");
    add(env.METRICS_TOKEN ? "pass" : "warn", "METRICS_TOKEN", env.METRICS_TOKEN ? "set" : "metrics only visible to admin sessions");
    add(env.SELLER_PRIVATE_KEY && env.SIGNING_PRIVATE_KEY && env.SELLER_PRIVATE_KEY === env.SIGNING_PRIVATE_KEY ? "fail" : "pass", "Key separation", "the receipt-signing key must differ from the seller key");
    add(env.ALLOW_HTTP_PROVIDERS === "on" || env.SHOW_EMAIL_TOKENS === "on" ? "fail" : "pass", "Dev switches", "ALLOW_HTTP_PROVIDERS and SHOW_EMAIL_TOKENS must be off");
    add(env.MAIL_WEBHOOK_URL ? "pass" : "warn", "MAIL_WEBHOOK_URL", env.MAIL_WEBHOOK_URL ? "set" : "verification emails would only reach the server log");
  }
  return out;
}
export const preflightOk = (c: Check[]) => !c.some((x) => x.level === "fail");
export { NETWORKS };
