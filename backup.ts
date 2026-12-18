// Database backup and restore.
//   npm run backup                      -> backups/paywave-<time>.dump (pg_dump -Fc of DATABASE_URL), keeps the newest BACKUP_KEEP (14)
//   npm run backup -- restore <file>    -> pg_restore into DATABASE_URL (needs RESTORE_CONFIRM=yes: it REPLACES current data)
// Without DATABASE_URL it copies the JSON files (registry.json, ledger.json, payments.json, refunds.json, disputes.json).
// pg_dump must be the same major version as the server or newer (install the matching postgresql-client).
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { backupName, selectToDelete } from "./src/backup.ts";

const dir = path.resolve(process.env.BACKUP_DIR ?? "backups");
const url = process.env.DATABASE_URL;
const [cmd, file] = process.argv.slice(2);
fs.mkdirSync(dir, { recursive: true });

if (cmd === "restore") {
  if (!url) throw new Error("Set DATABASE_URL");
  if (process.env.RESTORE_CONFIRM !== "yes") throw new Error("Restore replaces the current data. Set RESTORE_CONFIRM=yes to continue.");
  if (!file || !fs.existsSync(file)) throw new Error("Usage: npm run backup -- restore <file.dump>");
  const r = spawnSync("pg_restore", ["--clean", "--if-exists", "--no-owner", "--dbname", url, file], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("pg_restore failed (see messages above)");
  console.log("Restored from", file);
} else {
  const now = new Date();
  if (url) {
    const out = path.join(dir, backupName(now, "dump"));
    const r = spawnSync("pg_dump", ["-Fc", "--no-owner", "--dbname", url, "--file", out], { stdio: "inherit" });
    if (r.status !== 0) { fs.rmSync(out, { force: true }); throw new Error("pg_dump failed. Is it installed and the same major version as the server?"); }
    console.log(`Backup written: ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
  } else {
    const snap: Record<string, unknown> = {};
    for (const f of ["registry", "ledger", "payments", "refunds", "disputes"]) { try { snap[f] = JSON.parse(fs.readFileSync(`${f}.json`, "utf8")); } catch { /* file may not exist yet */ } }
    const out = path.join(dir, backupName(now, "json"));
    fs.writeFileSync(out, JSON.stringify(snap));
    console.log(`JSON backup written: ${out}`);
  }
  for (const old of selectToDelete(fs.readdirSync(dir), Number(process.env.BACKUP_KEEP ?? 14))) { fs.rmSync(path.join(dir, old)); console.log("Removed old backup", old); }
  console.log("Copy backups off this machine too (another disk, cloud storage). A backup on the same server is not a backup.");
}
