import test from "node:test";
import assert from "node:assert/strict";
import { RateLimiter } from "../src/ratelimit.ts";

test("allows up to max per window then blocks", () => {
  const r = new RateLimiter(3, 1000);
  assert.ok(r.allow("a", 0) && r.allow("a", 1) && r.allow("a", 2));
  assert.equal(r.allow("a", 3), false);
  assert.ok(r.allow("b", 3), "other keys are independent");
});
test("window slides", () => {
  const r = new RateLimiter(1, 1000);
  assert.ok(r.allow("a", 0));
  assert.equal(r.allow("a", 500), false);
  assert.ok(r.allow("a", 1001));
});
