// Email without a package: POST JSON to a mail relay you control (MAIL_WEBHOOK_URL), e.g. a small serverless function
// that calls Resend, Mailgun or SES. Off by default. Only the recipient, subject and text are sent. No secrets in the text but the verify link.
export type MailConfig = { webhookUrl?: string; token?: string; from?: string };
export async function sendMail(cfg: MailConfig, to: string, subject: string, text: string, f: typeof fetch = fetch): Promise<{ ok: boolean; error?: string }> {
  if (!cfg.webhookUrl) return { ok: false, error: "MAIL_WEBHOOK_URL not set" };
  if (!/^https:\/\//.test(cfg.webhookUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(cfg.webhookUrl)) return { ok: false, error: "MAIL_WEBHOOK_URL must be https" };
  try {
    const r = await f(cfg.webhookUrl, { method: "POST", headers: { "content-type": "application/json", ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) }, body: JSON.stringify({ from: cfg.from ?? "Paywave <no-reply@localhost>", to, subject, text }), signal: AbortSignal.timeout(8000) });
    return r.ok ? { ok: true } : { ok: false, error: `mail relay answered HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: (e as Error).message }; }
}
