import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupName, isBackupFile, selectToDelete } from "../src/backup.ts";

test("backup names sort by time and retention keeps the newest", () => {
  const names = [1, 2, 3, 4, 5].map((d) => backupName(new Date(Date.UTC(2026, 10, d, 12, 0, 0))));
  assert.ok(names.every(isBackupFile)); assert.ok(!isBackupFile("notes.txt")); assert.ok(!isBackupFile("../paywave-x.dump"));
  assert.deepEqual(selectToDelete([...names, "other.txt"], 2), names.slice(0, 3));
  assert.deepEqual(selectToDelete(names, 99), []); assert.deepEqual(selectToDelete(names, 0), names.slice(0, 4)); // always keeps at least one
});

const PG = process.env.PWTEST_PG; // "-h /tmp -p 45432 -U postgres -d paywave"
test("pg_dump then pg_restore round-trips real data (skipped without PWTEST_PG)", { skip: !PG }, () => {
  const a = PG!.split(" "); const conn = (db: string) => `postgresql:///${db}?host=${a[a.indexOf("-h") + 1]}&port=${a[a.indexOf("-p") + 1]}&user=${a[a.indexOf("-U") + 1]}`;
  const psql = (db: string, sql: string) => execFileSync("psql", ["-h", a[1], "-p", a[3], "-U", a[5], "-d", db, "-Atc", sql], { encoding: "utf8" }).trim();
  psql("paywave", "INSERT INTO documents(key, value) VALUES ('bk', '{\"ok\":true}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bk-")); const dump = path.join(tmp, backupName(new Date()));
  assert.equal(spawnSync("pg_dump", ["-Fc", "--no-owner", "--dbname", conn("paywave"), "--file", dump]).status, 0);
  psql("postgres", "DROP DATABASE IF EXISTS paywave_restore"); psql("postgres", "CREATE DATABASE paywave_restore");
  assert.equal(spawnSync("pg_restore", ["--clean", "--if-exists", "--no-owner", "--dbname", conn("paywave_restore"), dump]).status, 0);
  assert.equal(psql("paywave_restore", "SELECT value->>'ok' FROM documents WHERE key='bk'"), "true");
  assert.equal(psql("paywave_restore", "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('payments','transactions','apis','disputes')"), "4");
  psql("postgres", "DROP DATABASE paywave_restore"); fs.rmSync(tmp, { recursive: true });
});
