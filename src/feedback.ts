// Tester feedback (classmates trying Paywave as buyer or provider). Validation, storage rules and the summary. Pure and unit-tested.
export type Role = "buyer" | "provider" | "other";
export type FeedbackItem = { id: string; at: string; role: Role; rating: number; ease: number | null; worked: boolean | null; text: string; handle: string };
export const MAX_FEEDBACK = 2000;

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+\n/g, "\n").trim();
const intIn = (v: unknown, lo: number, hi: number): number | null => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };

/** Returns the item to store, or an error text. No e-mail, phone or wallet is collected: the optional handle is a free label like "ashu-cse". */
export function validateFeedback(body: any, id: string, now = new Date()): { ok: true; item: FeedbackItem } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Send a JSON body." };
  const role = body.role as Role;
  if (!["buyer", "provider", "other"].includes(role)) return { ok: false, error: "role must be buyer, provider or other." };
  const rating = intIn(body.rating, 1, 5);
  if (rating === null) return { ok: false, error: "rating must be a whole number from 1 to 5." };
  let ease: number | null = null;
  if (body.ease !== undefined && body.ease !== null && body.ease !== "") { ease = intIn(body.ease, 1, 5); if (ease === null) return { ok: false, error: "ease must be a whole number from 1 to 5." }; }
  const worked = body.worked === true || body.worked === "yes" ? true : body.worked === false || body.worked === "no" ? false : null;
  const text = typeof body.text === "string" ? clean(body.text) : "";
  if (text.length > 1000) return { ok: false, error: "text is at most 1000 characters." };
  const handle = typeof body.handle === "string" ? body.handle.trim() : "";
  if (handle && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,39}$/.test(handle)) return { ok: false, error: "handle: 2-40 letters, numbers, dot, underscore or hyphen (not an e-mail)." };
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) return { ok: false, error: "Please do not put e-mail addresses in the feedback." };
  return { ok: true, item: { id, at: now.toISOString(), role, rating, ease, worked, text, handle } };
}

export function addFeedback(list: FeedbackItem[], item: FeedbackItem): FeedbackItem[] {
  const next = [...list, item];
  return next.length > MAX_FEEDBACK ? next.slice(next.length - MAX_FEEDBACK) : next;
}

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);
export function summarizeFeedback(list: FeedbackItem[]) {
  const by = (r: Role) => list.filter((f) => f.role === r);
  const worked = list.filter((f) => f.worked !== null);
  return {
    responses: list.length,
    testers: new Set(list.map((f) => f.handle).filter(Boolean)).size,
    byRole: { buyer: by("buyer").length, provider: by("provider").length, other: by("other").length },
    avgRating: avg(list.map((f) => f.rating)),
    avgEase: avg(list.map((f) => f.ease).filter((x): x is number => x !== null)),
    workedPct: worked.length ? Math.round((worked.filter((f) => f.worked).length / worked.length) * 100) : null,
    ratings: [1, 2, 3, 4, 5].map((n) => ({ rating: n, count: list.filter((f) => f.rating === n).length })),
  };
}
