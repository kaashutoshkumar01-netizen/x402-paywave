// Sign-in gate for the dashboard pages. Pure and testable (no express): the seller calls these.
// Only HTML pages are gated. APIs, the x402 paid routes and static assets stay open, because agents pay without an account.

// Pages anyone may open without signing in (login itself, plus the classmate feedback pages).
export const PUBLIC_PAGES = new Set(["login", "signup", "forgot", "reset", "feedback", "students", "pay"]);

// "/" -> "index", "/dashboard.html" -> "dashboard", anything that is not an HTML page -> null.
export function pageName(path: string): string | null {
  if (path === "/" || path === "") return "index";
  const m = /^\/([A-Za-z0-9_-]+)\.html$/.exec(path);
  return m ? m[1].toLowerCase() : null;
}

export function needsLogin(path: string, hasSession: boolean, gateOn: boolean): boolean {
  if (!gateOn || hasSession) return false;
  const p = pageName(path);
  return p !== null && !PUBLIC_PAGES.has(p);
}

// Where to go after signing in. Only a page of this site (never another origin, never login/signup again).
export function safeNext(next: unknown): string {
  const dflt = "index.html#/dashboard";
  if (typeof next !== "string" || next.length > 200) return dflt;
  const m = /^([A-Za-z0-9_-]+)\.html(#\/?[A-Za-z0-9_\/-]*)?$/.exec(next);
  if (!m) return dflt;
  const p = m[1].toLowerCase();
  if (["login", "signup", "forgot", "reset"].includes(p)) return dflt;
  return next;
}

export const loginUrl = (path: string) => {
  const p = pageName(path);
  return "login.html" + (p && p !== "index" ? "?next=" + encodeURIComponent(p + ".html") : "");
};
