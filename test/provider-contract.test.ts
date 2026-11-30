import test from "node:test";
import assert from "node:assert/strict";
import { validateSchemaDefinition, validateAgainstSchema, runFunctionalTests } from "../src/provider-contract.ts";
const schema: any = { type: "object", required: ["aqi"], properties: { aqi: { type: "integer", minimum: 0, maximum: 500 }, city: { type: "string", minLength: 2, maxLength: 80 } }, additionalProperties: false };
test("JSON schema subset validates provider contract and rejects unsupported keywords", () => {
  assert.equal(validateSchemaDefinition(schema), null); assert.match(validateSchemaDefinition({ type: "object", $ref: "x" })!, /unsupported/);
  assert.equal(validateAgainstSchema({ aqi: 42, city: "Mysuru" }, schema), null);
  assert.match(validateAgainstSchema({ aqi: 600 }, schema)!, /above maximum/);
  assert.match(validateAgainstSchema({ aqi: 42, secret: true }, schema)!, /unexpected property/);
});
test("functional tests report provider conformance without hiding failures", async () => {
  const r = await runFunctionalTests([{ name: "valid", input: { city: "AB" }, expected: schema }, { name: "bad", input: {}, expected: schema }], async (input: any) => input.city ? { aqi: 30, city: input.city } : { aqi: -1 });
  assert.equal(r.passed, 1); assert.equal(r.failed, 1); assert.equal(r.results[1].ok, false);
});
test("functional test runner limits suite size", async () => { await assert.rejects(() => runFunctionalTests([], async () => ({})), /1 to 20/); });
