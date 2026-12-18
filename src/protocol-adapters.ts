/**
 * Protocol adapters for provider execution.
 * The caller MUST pass a fetch implementation that enforces Paywave's SSRF policy,
 * DNS pinning/rebinding protection, TLS validation and network egress restrictions.
 * These adapters add protocol-level timeouts, bounded payloads and strict JSON handling.
 */
export type ProviderProtocol = "rest" | "graphql" | "mcp";
export type ProviderEndpoint = {
  id: string;
  protocol: ProviderProtocol;
  endpoint: string;
  authHeader?: string;
  authValue?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
};
export type ProviderCall = { operation?: string; input: Record<string, unknown>; query?: string };
export type ProviderCallResult = { ok: true; data: unknown; status: number; elapsedMs: number } | { ok: false; error: string; status?: number; elapsedMs: number };
export type SecureFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
const MAX_REQUEST = 64 * 1024;

function safeJson(value: unknown): string {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, "utf8") > MAX_REQUEST) throw new Error("provider request exceeds size limit");
  return text;
}
async function readJson(res: Response, maxBytes: number): Promise<unknown> {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.includes("application/json") && !ct.includes("application/graphql-response+json")) throw new Error("provider returned non-JSON content");
  const text = await res.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("provider response exceeds size limit");
  let parsed: any;
  try { parsed = JSON.parse(text); } catch { throw new Error("provider returned malformed JSON"); }
  return parsed;
}

export async function executeProvider(endpoint: ProviderEndpoint, call: ProviderCall, secureFetch: SecureFetch): Promise<ProviderCallResult> {
  const started = Date.now();
  const fail = (error: string, status?: number): ProviderCallResult => ({ ok: false, error, status, elapsedMs: Date.now() - started });
  if (!endpoint.id || !endpoint.endpoint || !["rest", "graphql", "mcp"].includes(endpoint.protocol)) return fail("invalid provider descriptor");
  const timeoutMs = Math.min(Math.max(endpoint.timeoutMs ?? 8000, 250), 15000);
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json", "user-agent": "Paywave-Provider-Adapter/1" };
  if (endpoint.authHeader && endpoint.authValue) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(endpoint.authHeader)) return fail("invalid provider auth header");
    headers[endpoint.authHeader] = endpoint.authValue;
  }
  let url: URL;
  try { url = new URL(endpoint.endpoint); } catch { return fail("invalid provider endpoint"); }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return fail("provider endpoint must be public HTTPS on port 443");

  try {
    let method = "POST", body: string;
    if (endpoint.protocol === "rest") {
      // REST provider descriptors are POST endpoints. Providers must explicitly accept this JSON contract.
      body = safeJson({ operation: call.operation ?? "execute", input: call.input });
    } else if (endpoint.protocol === "graphql") {
      const query = call.query;
      if (!query || query.length > 12000 || !/^\s*(query|mutation)\b/.test(query)) return fail("GraphQL operation must be an explicit query or mutation");
      body = safeJson({ query, variables: call.input, operationName: call.operation });
    } else {
      // MCP Streamable HTTP JSON-RPC: tools/call. The operation is the registered tool name.
      if (!call.operation || !/^[A-Za-z0-9_.-]{1,100}$/.test(call.operation)) return fail("MCP tool name is required");
      body = safeJson({ jsonrpc: "2.0", id: `pw-${Date.now()}`, method: "tools/call", params: { name: call.operation, arguments: call.input } });
      headers.accept = "application/json, text/event-stream";
    }
    const res = await secureFetch(url, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return fail(`provider returned HTTP ${res.status}`, res.status);
    const data: any = await readJson(res, endpoint.maxResponseBytes ?? 512 * 1024);
    if (endpoint.protocol === "graphql" && Array.isArray(data?.errors) && data.errors.length) return fail("GraphQL provider returned execution errors", res.status);
    if (endpoint.protocol === "mcp" && data?.error) return fail("MCP provider returned a tool error", res.status);
    return { ok: true, data: endpoint.protocol === "mcp" ? data?.result : endpoint.protocol === "graphql" ? data?.data : data, status: res.status, elapsedMs: Date.now() - started };
  } catch (e) {
    const message = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError" ? "provider request timed out" : (e as Error).message;
    return fail(message.slice(0, 180));
  }
}
