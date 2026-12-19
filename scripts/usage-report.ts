// Builds the "user testing" section of the report from the payment log and the tester feedback.
//   node scripts/usage-report.ts                         read payments.json and feedback.json in this folder (Ubuntu / local)
//   node scripts/usage-report.ts --url https://your-app.up.railway.app --token <METRICS_TOKEN>   read a running server (Railway)
// Output: Markdown on the screen, or into a file with --out report-usage.md. Reads only; changes nothing.
import fs from "node:fs";
import { buildReport, type PaidCall } from "../src/usage-report.ts";
import type { FeedbackItem } from "../src/feedback.ts";

const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const url = arg("--url")?.replace(/\/$/, ""), token = arg("--token") ?? process.env.METRICS_TOKEN, out = arg("--out");
let payments: PaidCall[] = [], feedback: FeedbackItem[] = [];
const readJson = (f: string) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : []);

if (url) {
  if (!token) { console.error("Need --token <METRICS_TOKEN> (the same value as METRICS_TOKEN on the server)."); process.exit(2); }
  const h = { authorization: `Bearer ${token}` };
  const f = await fetch(url + "/feedback/export", { headers: h }); if (!f.ok) { console.error("feedback export failed:", f.status); process.exit(1); }
  feedback = ((await f.json()) as any).feedback ?? [];
  const r = await fetch(url + "/export/payments", { headers: h });
  if (r.ok) payments = ((await r.json()) as any).payments ?? [];
  else console.error(`note: ${url}/export/payments answered ${r.status}; the usage numbers will be empty. Use the dashboard's totals instead, or run this script on the server's own files.`);
} else {
  const p = readJson(process.env.PAYMENTS_FILE ?? "payments.json");
  payments = Array.isArray(p) ? p : p.payments ?? [];
  feedback = readJson(process.env.FEEDBACK_FILE ?? "feedback.json");
}
const md = buildReport({ payments, feedback });
if (out) { fs.writeFileSync(out, md); console.error("written to " + out); } else console.log(md);
