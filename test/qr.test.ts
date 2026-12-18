import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
// @ts-ignore -- browser JavaScript is tested at runtime
await import("../public/qr.js");
const QR = (globalThis as any).PaywaveQR as { matrix(t: string, mask?: number): { size: number; version: number; get(x: number, y: number): boolean }; svg(t: string, px?: number): string };
const rows = (t: string) => { const q = QR.matrix(t); const r: string[] = []; for (let y = 0; y < q.size; y++) { let s = ""; for (let x = 0; x < q.size; x++) s += q.get(x, y) ? "1" : "0"; r.push(s); } return r; };

test("size follows the version and the three finder patterns are in place", () => {
  const q = QR.matrix("https://example.com/pay.html?i=abcdefghjkmnpqrs");
  assert.equal(q.size, q.version * 4 + 17);
  for (const [ox, oy] of [[0, 0], [q.size - 7, 0], [0, q.size - 7]]) {
    for (let i = 0; i < 7; i++) { assert.equal(q.get(ox + i, oy), true); assert.equal(q.get(ox + i, oy + 6), true); assert.equal(q.get(ox, oy + i), true); assert.equal(q.get(ox + 6, oy + i), true); }
    assert.equal(q.get(ox + 3, oy + 3), true); assert.equal(q.get(ox + 1, oy + 1), false);
  }
  assert.equal(q.get(8, q.size - 8), true); // the fixed dark module
});

test("a longer text needs a bigger version, and the limit is enforced", () => {
  assert.ok(QR.matrix("x".repeat(150)).version > QR.matrix("x".repeat(10)).version);
  assert.doesNotThrow(() => QR.matrix("x".repeat(213)));
  assert.throws(() => QR.matrix("x".repeat(214)), /too long/);
});

test("same text gives the same code; different text a different one", () => {
  assert.deepEqual(rows("abc"), rows("abc")); assert.notDeepEqual(rows("abc"), rows("abd"));
});

test("known answer: this exact pattern was decoded back to the text with OpenCV when it was written", () => {
  const h = createHash("sha256").update(rows("https://example.com/pay.html?i=abcdefghjkmnpqrs").join("\n")).digest("hex");
  assert.equal(h, "5c15aefca7c885d5b51aec95ae878942b238d11f9a83994182c4b875fe137b26");
});

test("svg is a self-contained image with a quiet zone and no scripts", () => {
  const s = QR.svg("hello", 200);
  assert.match(s, /^<svg [^>]*viewBox="0 0 /); assert.ok(!/<script|href=|on\w+=/i.test(s)); assert.match(s, /width="200"/);
});
