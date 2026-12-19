// A tiny email relay for Paywave (verification and password-reset mails). Run it on any host you control, or as a second Railway service.
// Paywave POSTs JSON {from,to,subject,text} to it; it forwards the mail through Resend (https://resend.com).
//   RESEND_API_KEY=re_...  RELAY_TOKEN=a-long-random-string  MAIL_FROM="Paywave <onboarding@resend.dev>"  node examples/mail-relay.mjs
// Then in Paywave's .env:  MAIL_WEBHOOK_URL=https://your-relay.example.com/   MAIL_WEBHOOK_TOKEN=<same RELAY_TOKEN>   MAIL_FROM=<same>
// Resend's test sender (onboarding@resend.dev) can only mail the address your Resend account was made with. Verify a domain there to mail anyone.
import http from "node:http";
import crypto from "node:crypto";

const KEY = process.env.RESEND_API_KEY, TOKEN = process.env.RELAY_TOKEN, API = process.env.RESEND_API_URL || "https://api.resend.com/emails";
const PORT = Number(process.env.PORT || 8790), FROM_DEFAULT = process.env.MAIL_FROM || "Paywave <onboarding@resend.dev>";
if (!KEY || !TOKEN || TOKEN.length < 16) { console.error("Set RESEND_API_KEY and RELAY_TOKEN (at least 16 characters)."); process.exit(1); }

const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;

http.createServer((req, res) => {
  const out = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.method !== "POST") return out(405, { error: "POST only" });
  if (!same(req.headers.authorization || "", `Bearer ${TOKEN}`)) return out(401, { error: "bad token" });
  let body = ""; let big = false;
  req.on("data", (c) => { body += c; if (body.length > 20_000) { big = true; req.destroy(); } });
  req.on("end", async () => {
    if (big) return;
    let m; try { m = JSON.parse(body); } catch { return out(400, { error: "bad JSON" }); }
    const { to, subject, text } = m || {};
    if (typeof to !== "string" || !EMAIL.test(to) || typeof subject !== "string" || typeof text !== "string" || subject.length > 200) return out(400, { error: "need to, subject, text" });
    try {
      const r = await fetch(API, { method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify({ from: FROM_DEFAULT, to: [to], subject, text }), signal: AbortSignal.timeout(10_000) });
      return out(r.ok ? 200 : 502, { ok: r.ok, status: r.status });
    } catch (e) { return out(502, { error: "could not reach the mail provider" }); }
  });
}).listen(PORT, () => console.log(`mail relay on :${PORT}`));
