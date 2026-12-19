// Turns the payment log and the tester feedback into a Markdown section for the project report. Pure and unit-tested.
import { summarizeFeedback, type FeedbackItem } from "./feedback.ts";
export type PaidCall = { time: string; route: string; priceMicro: number; tier?: string; buyer: string };

const usd = (micro: number) => "$" + (micro / 1e6).toFixed(micro % 1000 === 0 ? 3 : 6);
const short = (a: string) => (a.length > 12 ? a.slice(0, 6) + "…" + a.slice(-4) : a);

export function buildReport(o: { payments: PaidCall[]; feedback: FeedbackItem[]; title?: string; generatedAt?: string }): string {
  const p = o.payments, f = o.feedback;
  const buyers = new Set(p.map((x) => x.buyer.toLowerCase()));
  const revenue = p.reduce((s, x) => s + x.priceMicro, 0);
  const days = new Map<string, number>(); for (const x of p) { const d = x.time.slice(0, 10); days.set(d, (days.get(d) ?? 0) + 1); }
  const routes = new Map<string, { n: number; micro: number }>(); for (const x of p) { const r = routes.get(x.route) ?? { n: 0, micro: 0 }; r.n++; r.micro += x.priceMicro; routes.set(x.route, r); }
  const perBuyer = new Map<string, number>(); for (const x of p) perBuyer.set(x.buyer.toLowerCase(), (perBuyer.get(x.buyer.toLowerCase()) ?? 0) + 1);
  const s = summarizeFeedback(f);
  const L: string[] = [];
  L.push(`# ${o.title ?? "Paywave user testing report"}`, "", `Generated ${o.generatedAt ?? new Date().toISOString()}. Test network, test USDC only.`, "");
  L.push("## Usage", "", "| Measure | Value |", "|---|---|",
    `| Paid API calls | ${p.length} |`, `| Distinct paying wallets | ${buyers.size} |`, `| Test-USDC volume | ${usd(revenue)} |`,
    `| First / last call | ${p.length ? p.map((x) => x.time).sort()[0].slice(0, 10) + " / " + p.map((x) => x.time).sort().at(-1)!.slice(0, 10) : "-"} |`,
    `| Active days | ${days.size} |`, "");
  if (routes.size) { L.push("### By route", "", "| Route | Calls | Volume |", "|---|---|---|"); for (const [r, v] of [...routes].sort((a, b) => b[1].n - a[1].n).slice(0, 15)) L.push(`| \`${r}\` | ${v.n} | ${usd(v.micro)} |`); L.push(""); }
  if (days.size) { L.push("### Calls per day", "", "| Day | Calls |", "|---|---|"); for (const [d, n] of [...days].sort()) L.push(`| ${d} | ${n} |`); L.push(""); }
  if (perBuyer.size > 1) { L.push("### Most active wallets", "", "| Wallet | Calls |", "|---|---|"); for (const [b, n] of [...perBuyer].sort((a, b) => b[1] - a[1]).slice(0, 5)) L.push(`| ${short(b)} | ${n} |`); L.push(""); }
  L.push("## Tester feedback", "");
  if (!f.length) L.push("No feedback collected yet.", "");
  else {
    L.push("| Measure | Value |", "|---|---|", `| Responses | ${s.responses} |`, `| Named testers | ${s.testers} |`,
      `| Buyers / providers / other | ${s.byRole.buyer} / ${s.byRole.provider} / ${s.byRole.other} |`,
      `| Average rating (1-5) | ${s.avgRating} |`, `| Average ease of use (1-5) | ${s.avgEase ?? "-"} |`, `| "It worked for me" | ${s.workedPct === null ? "-" : s.workedPct + "%"} |`, "");
    L.push("### Rating distribution", "", "| Stars | Responses |", "|---|---|"); for (const r of s.ratings) L.push(`| ${r.rating} | ${r.count} |`); L.push("");
    const quotes = f.filter((x) => x.text).sort((a, b) => a.rating - b.rating);
    if (quotes.length) { L.push("### Comments (lowest rating first)", ""); for (const q of quotes.slice(0, 20)) L.push(`- (${q.role}, ${q.rating}/5${q.handle ? ", " + q.handle : ""}) ${q.text.replace(/\n+/g, " ")}`); L.push(""); }
  }
  L.push("## Honest notes", "", "- Numbers come from this deployment's own logs and the tester form; they are small-sample and not a benchmark.", "- Test USDC only: no real revenue.");
  return L.join("\n") + "\n";
}
