import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeSigner, verifyReceipt } from "../src/delivery.ts";

const scan = (dir: string) => spawnSync("node", ["scripts/secret-scan.mjs", dir], { encoding: "utf8" });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pwscan-"));
const put = (d: string, f: string, c: string) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); };

test("secret-scan: a clean tree passes; .env.example, tests and docs may hold placeholders", () => {
  const d = tmp();
  put(d, "seller.ts", "const x = 1;\n"); put(d, ".env.example", "GROQ_API_KEY=\nSESSION_SECRET=\n");
  put(d, "test/a.test.ts", "const K='0x" + "11".repeat(32) + "';\n"); put(d, "docs/A.md", "PRIVATE_KEY=0x" + "22".repeat(32) + "\n");
  const r = scan(d); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /clean/);
});
test("secret-scan: forbidden files and secret patterns are found, and the secret itself is not printed", () => {
  const d = tmp();
  put(d, ".env", "X=1\n"); put(d, "ledger.json", "{}"); put(d, "registry.json", "{}"); put(d, "payments.json", "[]"); put(d, "app.js.bak", "x"); put(d, ".delivery-key", "x");
  put(d, "data/x.json", "{}");
  const groq = "gsk_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
  put(d, "src/a.ts", `const k = "${groq}";\n`);
  put(d, "src/b.ts", "const p = '-----BEGIN " + "PRIVATE KEY-----';\n");
  put(d, "src/c.ts", "x = 'https://hooks.slack.com/services/T0000AAAA/B0000BBBB/abcdefghijklmnop'\n");
  put(d, "railway.txt", "DATABASE_URL=postgres://admin:S3cretPass@db.example.com:5432/app\n");
  put(d, "config.txt", "ESCROW_VERIFIER_PRIVATE_KEY=0x" + "ab".repeat(32) + "\n");
  const r = scan(d); assert.equal(r.status, 1);
  for (const f of [".env", "ledger.json", "registry.json", "payments.json", "app.js.bak", ".delivery-key", "data/", "src/a.ts", "src/b.ts", "src/c.ts", "railway.txt", "config.txt"]) assert.ok(r.stderr.includes(f), "not reported: " + f + "\n" + r.stderr);
  assert.ok(!r.stderr.includes(groq) && !r.stderr.includes("S3cretPass") && !r.stderr.includes("ab".repeat(32)), "a secret was printed");
});
test("secret-scan: node_modules and out/ are skipped; a local database URL is fine", () => {
  const d = tmp(); put(d, "node_modules/x/.env", "A=1"); put(d, "out/a.zip.txt", "gsk_" + "a1B2c3D4e5F6g7H8i9J0k1L2"); put(d, "docker.yml", "DATABASE_URL: postgres://postgres:postgres@localhost:5432/app\n");
  assert.equal(scan(d).status, 0);
});
test("rotate-keys: new secrets each run; the delivery key works with the real signer; --out is mode 600", () => {
  const run = (...a: string[]) => spawnSync("node", ["scripts/rotate-keys.mjs", ...a], { encoding: "utf8" });
  const a = run(), b = run(); assert.equal(a.status, 0);
  const get = (o: string, k: string) => o.split("\n").find((l) => l.startsWith(k + "="))!.slice(k.length + 1).split(" ")[0];
  assert.notEqual(get(a.stdout, "SESSION_SECRET"), get(b.stdout, "SESSION_SECRET"));
  assert.ok(get(a.stdout, "SESSION_SECRET").length >= 60 && get(a.stdout, "METRICS_TOKEN").length >= 40);
  const s = makeSigner({ DELIVERY_SIGNING_KEY: get(a.stdout, "DELIVERY_SIGNING_KEY") });
  const body = { taskId: "t1" } as any; assert.ok(verifyReceipt(s.sign(body), s.publicKeyPem));
  assert.notEqual(makeSigner({ DELIVERY_SIGNING_KEY: get(b.stdout, "DELIVERY_SIGNING_KEY") }).keyId, s.keyId);
  assert.ok(!/NEW_WALLET/.test(a.stdout));
  const w = run("--wallet"); assert.match(w.stdout, /NEW_WALLET_PRIVATE_KEY=0x[0-9a-f]{64}/);
  const f = path.join(tmp(), "n.env"); run("--out", f); assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});
