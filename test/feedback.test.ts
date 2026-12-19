import test from "node:test";
import assert from "node:assert/strict";
import { validateFeedback, addFeedback, summarizeFeedback, MAX_FEEDBACK, type FeedbackItem } from "../src/feedback.ts";
import { buildReport } from "../src/usage-report.ts";

const ok = (b: any) => { const r = validateFeedback(b, "f1", new Date("2026-12-01T00:00:00Z")); assert.ok(r.ok, JSON.stringify(r)); return (r as any).item as FeedbackItem; };
const err = (b: any) => { const r = validateFeedback(b, "f1"); assert.ok(!r.ok); return (r as any).error as string; };

test("valid feedback is normalised; optional fields may be missing", () => {
  const i = ok({ role: "buyer", rating: "4", ease: 5, worked: "yes", text: "  Nice\u0000 and fast \n", handle: "ashu-cse" });
  assert.deepEqual([i.role, i.rating, i.ease, i.worked, i.text, i.handle], ["buyer", 4, 5, true, "Nice and fast", "ashu-cse"]);
  const m = ok({ role: "other", rating: 1 }); assert.deepEqual([m.ease, m.worked, m.text, m.handle], [null, null, "", ""]);
});
test("bad input is refused with a clear message", () => {
  assert.match(err(null), /JSON/); assert.match(err({ role: "admin", rating: 3 }), /role/);
  assert.match(err({ role: "buyer", rating: 6 }), /rating/); assert.match(err({ role: "buyer", rating: 2.5 }), /rating/);
  assert.match(err({ role: "buyer", rating: 3, ease: 0 }), /ease/);
  assert.match(err({ role: "buyer", rating: 3, text: "x".repeat(1001) }), /1000/);
  assert.match(err({ role: "buyer", rating: 3, handle: "a@b.com" }), /handle/);
  assert.match(err({ role: "buyer", rating: 3, text: "mail me at kid@college.edu" }), /e-mail/);
});
test("list is capped at the newest MAX_FEEDBACK items", () => {
  let l: FeedbackItem[] = []; for (let i = 0; i < MAX_FEEDBACK + 5; i++) l = addFeedback(l, { ...ok({ role: "buyer", rating: 3 }), id: "n" + i });
  assert.equal(l.length, MAX_FEEDBACK); assert.equal(l[0].id, "n5");
});
test("summary counts, averages, testers and worked%", () => {
  const mk = (role: string, rating: number, extra: any = {}) => ok({ role, rating, ...extra });
  const s = summarizeFeedback([mk("buyer", 5, { handle: "aa", worked: "yes", ease: 4 }), mk("buyer", 3, { handle: "aa", worked: "no" }), mk("provider", 4, { handle: "bb", worked: "yes", ease: 2 })]);
  assert.equal(s.responses, 3); assert.equal(s.testers, 2); assert.deepEqual(s.byRole, { buyer: 2, provider: 1, other: 0 });
  assert.equal(s.avgRating, 4); assert.equal(s.avgEase, 3); assert.equal(s.workedPct, 67);
  assert.equal(summarizeFeedback([]).avgRating, null);
});
test("usage report: numbers add up and comments are listed lowest rating first", () => {
  const pay = [
    { time: "2026-12-01T10:00:00Z", route: "/v1/a", priceMicro: 1000, buyer: "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    { time: "2026-12-01T11:00:00Z", route: "/v1/a", priceMicro: 1000, buyer: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    { time: "2026-12-03T11:00:00Z", route: "/v1/b", priceMicro: 5000, buyer: "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" },
  ];
  const fb = [ok({ role: "buyer", rating: 5, text: "great" }), ok({ role: "provider", rating: 2, text: "setup was confusing", handle: "riya" })];
  const md = buildReport({ payments: pay, feedback: fb, generatedAt: "T" });
  assert.match(md, /Paid API calls \| 3 \|/); assert.match(md, /Distinct paying wallets \| 2 \|/); assert.match(md, /Test-USDC volume \| \$0\.007 \|/);
  assert.match(md, /Active days \| 2 \|/); assert.match(md, /`\/v1\/a` \| 2 \| \$0\.002/);
  assert.ok(md.indexOf("setup was confusing") < md.indexOf("great"));
  assert.match(buildReport({ payments: [], feedback: [] }), /No feedback collected yet/);
});
