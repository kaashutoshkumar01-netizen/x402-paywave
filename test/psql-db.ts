// A tiny psql-backed Db for tests that need a REAL PostgreSQL (set PWTEST_PG="-h /tmp -p 45432 -U postgres -d paywave"). Without it those tests are skipped.
import { execFileSync } from "node:child_process";
import type { Db } from "../src/store.ts";

export const PG = process.env.PWTEST_PG;
const lit = (v: unknown) => v === null || v === undefined ? "NULL" : typeof v === "number" || typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
function parseCsv(t: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; } else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
export const psqlDb: Db = {
  async query(text, params = []) {
    const sql = text.replace(/\$(\d+)/g, (_m, n) => lit(params[Number(n) - 1]));
    const out = execFileSync("psql", [...PG!.split(" "), "-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" });
    const rows = parseCsv(out.trimEnd()); if (!rows.length || !rows[0].length || rows[0][0] === "") return { rows: [] };
    const [head, ...body] = rows;
    return { rows: body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === "" ? null : r[i]]))) };
  },
};
