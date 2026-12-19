// Secret scan. Looks for private keys, API keys and files that must never be committed or zipped.
//   node scripts/secret-scan.mjs            scan the project folder
//   node scripts/secret-scan.mjs <dir>      scan another folder (for example an unzipped release)
// Exit code 1 when something is found. Test files, docs and .env.example may contain obviously fake or public values: see ALLOW.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? ".");
const SKIP_DIRS = new Set(["node_modules", ".git", "out", "cache", "broadcast", ".venv", "dist", "classifier", "__pycache__"]);
const FORBIDDEN_FILES = [/^\.env$/, /^\.env\.(?!example$).+/, /^\.delivery-key$/, /^registry.*\.json$/, /^ledger\.json$/, /^payments\.json$/, /^my-receipts\.json$/, /^feedback\.json$/, /^witness-.*\.json$/, /\.bak$/, /\.before-.+$/, /^\.pem$|\.pem$/, /^id_rsa/];
const FORBIDDEN_DIRS = ["data", "backups"];
const PATTERNS = [
  ["private key block", /-----BEGIN (?:RSA |EC |OPENSSH |ED25519 |)PRIVATE KEY-----/],
  ["Groq key", /\bgsk_[A-Za-z0-9]{20,}\b/],
  ["Google/Gemini key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Anthropic key", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ["OpenAI-style key", /\bsk-[A-Za-z0-9]{32,}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Slack token / webhook", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b|hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/],
  ["Discord webhook", /discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/],
  ["database URL with a password", /\bpostgres(?:ql)?:\/\/[^\s:@/]+:(?!password|pass|secret|xxxx|\*+|YOUR|<)[^\s@/]{4,}@(?!localhost|127\.0\.0\.1)[^\s/]+/i],
  ["wallet key assigned in a config line", /^\s*(?:[A-Z_]*PRIVATE_KEY|SESSION_SECRET|METRICS_TOKEN|ADMIN_TOKEN)\s*=\s*(?:0x[0-9a-fA-F]{64}|[A-Za-z0-9+/_-]{24,})\s*$/m],
];
// Public, well-known throw-away values and fixtures are fine in these places.
const ALLOW_PATH = [/^test\//, /^e2e\//, /\.example$/, /^docs\//, /^scripts\/secret-scan\.mjs$/, /^README/];
const TEXT_EXT = new Set(["", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".txt", ".yml", ".yaml", ".html", ".css", ".sol", ".sh", ".toml", ".sql", ".env", ".example", ".conf"]);

const findings = [];
function walk(dir, rel = "") {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      if (FORBIDDEN_DIRS.includes(e.name) && rel === "") findings.push([r + "/", "runtime data folder must not be shipped"]);
      else walk(path.join(dir, e.name), r);
      continue;
    }
    if (FORBIDDEN_FILES.some((re) => re.test(e.name))) findings.push([r, "file must never be committed or zipped"]);
    const ext = path.extname(e.name);
    if (!TEXT_EXT.has(ext) || fs.statSync(path.join(dir, e.name)).size > 2_000_000) continue;
    if (ALLOW_PATH.some((re) => re.test(r))) continue;
    const text = fs.readFileSync(path.join(dir, e.name), "utf8");
    for (const [label, re] of PATTERNS) {
      const m = text.match(re);
      if (m) findings.push([r, `${label}: ${m[0].slice(0, 6)}… (redacted)`]);
    }
  }
}
walk(root);
if (findings.length) {
  console.error(`secret-scan: ${findings.length} problem(s) in ${root}`);
  for (const [f, why] of findings) console.error(`  ${f}  ->  ${why}`);
  process.exit(1);
}
console.log(`secret-scan: clean (${root})`);
