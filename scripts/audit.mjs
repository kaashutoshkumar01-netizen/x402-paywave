// Dependency audit. Needs internet (it asks the npm registry). Fails on high or critical problems in the PRODUCTION dependencies.
//   npm run audit:deps          write the result to docs/AUDIT-LAST-RUN.md as well with --save
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const r = spawnSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8", shell: process.platform === "win32" });
let j; try { j = JSON.parse(r.stdout); } catch { console.error("npm audit gave no JSON (no internet or no package-lock.json?).\n" + (r.stderr || r.stdout).slice(0, 400)); process.exit(2); }
const v = j.metadata?.vulnerabilities ?? {};
const line = `npm audit (production dependencies): critical ${v.critical ?? 0}, high ${v.high ?? 0}, moderate ${v.moderate ?? 0}, low ${v.low ?? 0}, total ${v.total ?? 0}`;
console.log(line);
for (const [name, d] of Object.entries(j.vulnerabilities ?? {})) if (["high", "critical"].includes(d.severity)) console.log(`  ${d.severity.toUpperCase()}  ${name}  fix: ${d.fixAvailable ? JSON.stringify(d.fixAvailable) : "none yet"}`);
if (process.argv.includes("--save")) fs.writeFileSync("docs/AUDIT-LAST-RUN.md", `# Last dependency audit\n\n${new Date().toISOString()}\n\n${line}\n`);
process.exit((v.critical ?? 0) + (v.high ?? 0) > 0 ? 1 : 0);
