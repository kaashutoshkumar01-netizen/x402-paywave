// SSRF guard for the provider gateway. Paywave calls a provider's endpoint on a buyer's behalf,
// so it must never be tricked into calling localhost, the cloud metadata service or a private network.
// Pure checks on the URL text and on resolved IPs (the gateway resolves DNS and re-checks the IPs).
import net from "node:net";

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === "::1" || x === "::") return true;
    if (x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe80")) return true;
    const m = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isPrivateIp(m[1]);
    const h = x.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/); // the URL parser rewrites ::ffff:a.b.c.d to hex
    if (h) { const hi = parseInt(h[1], 16), lo = parseInt(h[2], 16); return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
    return false;
  }
  return true; // not an IP: treat as unsafe
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

export function checkProviderUrl(raw: string, opts: { allowHttp?: boolean } = {}): UrlCheck {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: "not a valid URL" }; }
  if (u.protocol !== "https:" && !(opts.allowHttp && u.protocol === "http:")) return { ok: false, reason: "only https:// endpoints are allowed" };
  if (u.username || u.password) return { ok: false, reason: "credentials in the URL are not allowed" };
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return { ok: false, reason: "local hostnames are not allowed" };
  if (net.isIP(host) && isPrivateIp(host)) return { ok: false, reason: "private or reserved IP addresses are not allowed" };
  if (u.port && !["443", "8443"].includes(u.port) && !opts.allowHttp) return { ok: false, reason: "only ports 443 and 8443 are allowed" };
  return { ok: true, url: u };
}
