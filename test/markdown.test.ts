import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const sb: any = {}; vm.runInNewContext(readFileSync(new URL("../public/md.js", import.meta.url), "utf8"), Object.assign(sb, { self: sb }));
const parse = (s: string) => JSON.parse(JSON.stringify(sb.PaywaveMd.parse(s))); // plain objects (the script ran in another realm)

test("bold, italic, inline code and https links", () => {
  const [p] = parse("A **bold** and *it* and `code` and [Doc](https://example.com/a).");
  assert.deepEqual(p.lines[0].map((n: any) => n.t), ["text", "b", "text", "i", "text", "code", "text", "a", "text"]);
  assert.equal(p.lines[0][7].href, "https://example.com/a");
});
test("escaped markers from the model (\\*\\*bold\\*\\*, \\#\\#\\# Title) are rendered as formatting", () => {
  assert.equal(parse("\\*\\*Bold text\\*\\*")[0].lines[0][0].t, "b");
  const h = parse("\\#\\#\\# Heading")[0]; assert.deepEqual([h.t, h.lvl], ["h", 3]);
});
test("headings, lists, ordered lists, rules, quotes", () => {
  const b = parse("### Title\n\n- one\n- two\n\n1. a\n2. b\n\n---\n\n> note");
  assert.deepEqual(b.map((x: any) => x.t), ["h", "ul", "ol", "hr", "quote"]);
  assert.equal(b[1].items.length, 2); assert.equal(b[2].items.length, 2);
});
test("tables: header, separator, rows, and bold inside cells", () => {
  const [t] = parse("| Feature | Needs |\n|---|---|\n| Chat | **key** |\n| Draw | same key |");
  assert.equal(t.t, "table"); assert.equal(t.head.length, 2); assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][1][0].t, "b");
});
test("code blocks keep their text exactly and are not formatted", () => {
  const [c] = parse("```js\nconst a = **x**;\n```");
  assert.deepEqual(c, { t: "code", text: "const a = **x**;" });
});
test("only http(s) links become links; html and javascript: stay plain text", () => {
  const n = parse("[x](javascript:alert(1)) <script>alert(1)</script>")[0].lines[0];
  assert.ok(n.every((x: any) => x.t === "text"));
});
