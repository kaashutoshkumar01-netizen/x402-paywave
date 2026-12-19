// Minimal JSON-RPC reader: fetch a transaction receipt straight from a chain RPC (no library), shaped for checkTransfer().
// Used by the independent auditor so it does not depend on the facilitator's word.
import type { Receipt } from "./verifytx.ts";

export type RpcCall = (method: string, params: unknown[]) => Promise<any>;

export function makeRpc(url: string, timeoutMs = 8000, fetchFn: typeof fetch = fetch): RpcCall {
  let id = 0;
  return async (method, params) => {
    const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`RPC HTTP ${r.status}`);
    const j: any = await r.json();
    if (j.error) throw new Error(`RPC error: ${j.error.message ?? "unknown"}`);
    return j.result;
  };
}

// null = no receipt (not mined yet / wrong chain). Throws when the RPC itself fails (the caller keeps the old state).
export async function fetchReceipt(rpc: RpcCall, hash: string): Promise<Receipt | null> {
  const r = await rpc("eth_getTransactionReceipt", [hash]);
  if (!r) return null;
  return {
    status: r.status === "0x1" ? "success" : r.status === "0x0" ? "reverted" : String(r.status),
    logs: (r.logs ?? []).map((l: any) => ({ address: String(l.address), topics: (l.topics ?? []).map(String), data: String(l.data) })),
  };
}
