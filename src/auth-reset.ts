// Forgot-password helpers. Pure and testable (no express): the seller calls these.

// The address put in the emailed link. A link built from the request's Host header could be poisoned by an attacker
// (they ask for a reset with a fake Host and the victim gets a link to the attacker's site), so in production only
// PUBLIC_URL or Railway's own domain is trusted. Locally the request's own host is fine.
export function resetOrigin(env: Record<string, string | undefined>, reqOrigin: string, production: boolean): string | null {
  const pub = (env.PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[^\s/]+$/.test(pub)) return pub;
  const rw = (env.RAILWAY_PUBLIC_DOMAIN ?? "").trim();
  if (/^[A-Za-z0-9.-]+$/.test(rw) && rw.includes(".")) return `https://${rw}`;
  return production ? null : reqOrigin.replace(/\/+$/, "");
}

export const resetLinkPath = (token: string) => `/reset.html?token=${encodeURIComponent(token)}`;

export function resetMailText(link: string, minutes: number): string {
  return `Someone asked to reset the password of your Paywave account.\n\nOpen this link to choose a new password (it works once, for ${minutes} minutes):\n${link}\n\nIf you did not ask for this, ignore this message. Your password stays as it is.`;
}
export const resetDoneMailText = () => "The password of your Paywave account was just changed. If this was not you, ask for a new reset link right away and tell the site admin.";
