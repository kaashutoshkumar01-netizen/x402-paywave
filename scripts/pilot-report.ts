// Builds the pilot report (usage + feedback + disputes + provider trust). Reads only; changes nothing.
//   node scripts/pilot-report.ts                      read payments.json, feedback.json, disputes.json, registry.json in this folder
//   node scripts/pilot-report.ts --out report-pilot.md
// (On Railway, run it against a copy of the exported files; see docs/PILOT-PLAN.md.)
import fs from "node:fs";
import { buildPilotReport } from "../src/pilot-report.ts";
const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const readJson = (f: string, d: any) => { try { return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d; } catch { return d; } };
const pays = readJson(process.env.PAYMENTS_FILE ?? "payments.json", []);
const reg = readJson(process.env.REGISTRY_FILE ?? "registry.json", { apis: [] });
const apis: any[] = Array.isArray(reg) ? reg : reg.apis ?? reg.items ?? [];
const md = buildPilotReport({
  payments: Array.isArray(pays) ? pays : pays.payments ?? [],
  feedback: readJson(process.env.FEEDBACK_FILE ?? "feedback.json", []),
  disputes: (readJson(process.env.DISPUTE_FILE ?? "disputes.json", { items: [] }).items ?? []).filter((d: any) => d.apiId).map((d: any) => ({ apiId: d.apiId, payer: d.payer, time: d.time, status: d.status })),
  providers: apis.filter((a) => a.status === "published").map((a) => ({ id: a.id, name: a.name, wallet: a.wallet })),
});
const out = arg("--out"); if (out) { fs.writeFileSync(out, md); console.error("written to " + out); } else console.log(md);
