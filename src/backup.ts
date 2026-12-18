// Backups: pg_dump custom-format files with retention. Pure helpers here; backup.ts at the project root runs them.
export function backupName(d: Date, ext = "dump"): string { return `paywave-${d.toISOString().replace(/[:.]/g, "-")}.${ext}`; }
export function isBackupFile(f: string): boolean { return /^paywave-\d{4}-\d\d-\d\dT[\d-]+Z\.(dump|json)$/.test(f); }
// Files to delete so that only the newest `keep` remain (names sort by time).
export function selectToDelete(files: string[], keep: number): string[] {
  const mine = files.filter(isBackupFile).sort();
  return mine.slice(0, Math.max(0, mine.length - Math.max(1, keep)));
}
