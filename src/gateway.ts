// Safe outbound fetch for the provider gateway and the ownership checks.
// Guards: https only, no private/local targets (checked on the URL AND on the resolved IPs), no redirects,
// a timeout, and a hard response-size cap. DNS and fetch are injected so this is unit-testable.
import { checkProviderUrl, isPrivateIp } from "./ssrf.ts";

export type Deps = { lookup: (host: string) => Promise<string[]>; fetch: typeof fetch };
export type SafeResult = { ok: true; status: number; contentType: string; body: Buffer } | { ok: false; error: string };

export async function safeGet(url: string, deps: Deps, opts: { allowHttp?: boolean; timeoutMs?: number; maxBytes?: number; headers?: Record<string, string> } = {}): Promise<SafeResult> {
  const maxBytes = opts.maxBytes ?? 256 * 1024;
  const chk = checkProviderUrl(url, { allowHttp: opts.allowHttp });
  if (!chk.ok) return { ok: false, error: chk.reason };
  let ips: string[];
  try { ips = await deps.lookup(chk.url.hostname.replace(/^\[|\]$/g, "")); } catch { return { ok: false, error: "host could not be resolved" }; }
  if (!ips.length || ips.some((ip) => isPrivateIp(ip))) return { ok: false, error: "host resolves to a private or unknown address" };
  let res: Response;
  try {
    res = await deps.fetch(chk.url, { redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs ?? 8000), headers: { accept: "application/json, text/plain", "user-agent": "Paywave-Gateway/1", ...(opts.headers ?? {}) } });
  } catch { return { ok: false, error: "provider did not answer in time" }; }
  if (res.status < 200 || res.status > 299) return { ok: false, error: `provider answered HTTP ${res.status}` };
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return { ok: false, error: "provider response is too large" };
  const chunks: Buffer[] = []; let total = 0;
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { await reader.cancel(); return { ok: false, error: "provider response is too large" }; }
      chunks.push(Buffer.from(value));
    }
  }
  return { ok: true, status: res.status, contentType: res.headers.get("content-type") ?? "", body: Buffer.concat(chunks) };
}

// Only these content types are passed on to buyers (no HTML or scripts from a provider).
export function allowedContentType(ct: string): "json" | "text" | null {
  const t = ct.toLowerCase().split(";")[0].trim();
  if (t === "application/json" || t.endsWith("+json")) return "json";
  if (t === "text/plain") return "text";
  return null;
}

// Forward only simple query parameters to the provider.
export function safeQuery(q: Record<string, unknown>): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(q)) {
    if (out.length >= 20) break;
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(k) || typeof v !== "string") continue;
    out.push([k, v.slice(0, 500)]);
  }
  return out;
}
