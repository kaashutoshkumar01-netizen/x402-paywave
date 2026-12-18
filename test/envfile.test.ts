import test from "node:test";
import assert from "node:assert/strict";
import { getEnv, setEnv } from "../src/envfile.ts";

test("setEnv replaces existing and appends missing, keeps comments", () => {
  const out = setEnv("# note\nA=1\nB=\n", { B: "2", C: "3" });
  assert.equal(out, "# note\nA=1\nB=2\nC=3\n");
  assert.equal(getEnv(out, "B"), "2");
  assert.equal(getEnv("X=\n", "X"), undefined);
});
