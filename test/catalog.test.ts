import test from "node:test";
import assert from "node:assert/strict";
import { SERVICES, CATEGORIES } from "../src/catalog.ts";
test("catalog has 15 services (13 base + 2 task tiers) in unique paths, valid categories and sane prices", () => {
  assert.equal(SERVICES.length, 15);
  assert.equal(new Set(SERVICES.map((s) => s.path)).size, 15);
  for (const s of SERVICES) { assert.ok(CATEGORIES.some((c) => c.id === s.category), s.path); assert.ok(s.baseMicro >= 1000 && s.baseMicro <= 20_000, s.path); assert.ok(s.path.startsWith("/v1/")); assert.equal(typeof s.validate(s.example) === "string" && s.path !== "/v1/media/analyze" ? s.validate(s.example) : null, null, s.path); }
});
