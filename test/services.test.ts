import test from "node:test";
import assert from "node:assert/strict";
import { runWorkflow, processCsv, SERVICES, luhn, ibanValid, convert, analyzeText, stats, parseNumbers, bearingDeg, inspect, findService, CATEGORIES } from "../src/services.ts";

test("every service example passes its own validation and handler", () => {
  assert.ok(SERVICES.length >= 5);
  for (const s of SERVICES) {
    assert.equal(s.validate(s.example), null, s.path);
    assert.ok(s.handler(s.example), s.path);
    assert.ok(CATEGORIES.some((c) => c.id === s.category));
    assert.ok(s.baseMicro >= 1000);
  }
});
test("no campus wording left in the catalog", () => {
  assert.ok(!JSON.stringify(SERVICES.map((s) => [s.path, s.name, s.description])).match(/campus|mess|timetable/i));
});
test("luhn and iban", () => {
  assert.equal(luhn("4539578763621486"), true);
  assert.equal(luhn("4539578763621487"), false);
  assert.equal(ibanValid("GB82 WEST 1234 5698 7654 32"), true);
  assert.equal(ibanValid("GB82 WEST 1234 5698 7654 33"), false);
});
test("validate rejects bad input before payment", () => {
  const v = findService("/v1/data/validate")!;
  assert.match(v.validate({ type: "nope", value: "x" })!, /type must be/);
  assert.equal((v.handler({ type: "email", value: "a@b.co" }) as { valid: boolean }).valid, true);
  assert.equal((v.handler({ type: "email", value: "not an email" }) as any).valid, false);
});
test("convert", () => {
  assert.deepEqual(convert(100, "USD", "USD"), { amount: 100, from: "USD", to: "USD", rate: 1, result: 100 });
  assert.equal(convert(1, "USD", "XXX"), null);
  assert.ok(convert(100, "USD", "INR")!.result > 8000);
});
test("text analysis", () => {
  const a = analyzeText("This is great. I love it, fast and easy!");
  assert.equal(a.sentiment, "positive");
  assert.equal(a.sentences, 2);
  assert.equal(analyzeText("This is terrible and broken. Bad bug.").sentiment, "negative");
});
test("stats", () => {
  const s = stats([4, 8, 15, 16, 23, 42]);
  assert.equal(s.count, 6); assert.equal(s.median, 15.5); assert.equal(s.sum, 108); assert.equal(s.min, 4);
  assert.equal(parseNumbers("1, 2, x"), null);
  assert.equal(parseNumbers(""), null);
});
test("bearing: due east and due north", () => {
  assert.equal(bearingDeg({ lat: 0, lng: 0 }, { lat: 0, lng: 10 }), 90);
  assert.equal(bearingDeg({ lat: 0, lng: 0 }, { lat: 10, lng: 0 }), 0);
});
test("distance service: Bengaluru to Delhi is about 1750 km", () => {
  const d = findService("/v1/maps/distance")!.handler({ lat1: 12.9716, lng1: 77.5946, lat2: 28.6139, lng2: 77.209 }) as any;
  assert.ok(d.distanceKm > 1700 && d.distanceKm < 1800);
});
test("inspect json, jwt, base64 and validation", () => {
  assert.equal((inspect("json", '{"a":1}') as any).valid, true);
  const jwt = [Buffer.from('{"alg":"HS256"}').toString("base64url"), Buffer.from('{"sub":"1","exp":4102444800}').toString("base64url"), "sig"].join(".");
  assert.equal((inspect("jwt", jwt) as any).signatureVerified, false);
  assert.equal((inspect("base64", "aGk=") as any).base64Decoded, "hi");
  assert.match(findService("/v1/dev/inspect")!.validate({ kind: "json", input: "{bad" })!, /not valid json/);
});

test("geocode, csv and workflow services", () => {
  const g = findService("/v1/maps/geocode")!;
  assert.equal(g.validate({ q: "Zürich-nowhere" })?.startsWith("city not in"), true);
  assert.equal((g.handler({ q: "  SAO Paulo " }) as any).country, "BR");
  const c = processCsv('name,score\n"Smith, A",90\nBo,70');
  assert.equal(c.rowCount, 2); assert.deepEqual(c.columns, ["name", "score"]); assert.equal(c.numericSummary.score.mean, 80); assert.equal(c.preview[0].name, "Smith, A");
  assert.ok(findService("/v1/data/process")!.validate({ csv: "only header" }));
  const w = runWorkflow("  Hello Paywave World  ", ["trim", "slug"]) as any;
  assert.equal(w.output, "hello-paywave-world");
  assert.equal(runWorkflow("a b a", ["dedupe_words"]).output, "a b");
  assert.equal(runWorkflow("abc", ["sha256"]).output.length, 64);
  assert.ok(findService("/v1/automation/run")!.validate({ input: "x", steps: "rm -rf" }));
  assert.ok(findService("/v1/automation/run")!.validate({ input: "x", steps: "trim,trim,trim,trim,trim,trim,trim,trim,trim" }));
});
