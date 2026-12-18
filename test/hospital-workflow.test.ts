import test from "node:test";
import assert from "node:assert/strict";
import { runHospitalSiteSelection, type HospitalProvider } from "../src/hospital-workflow.ts";
import { makeSigner, verifyReceipt } from "../src/delivery.ts";

const providers: HospitalProvider[] = [
  { id: "p1", name: "Population", capability: "population", priceMicro: 100, verified: true, protocol: "rest" },
  { id: "p2", name: "Traffic", capability: "traffic", priceMicro: 100, verified: true, protocol: "graphql" },
  { id: "p3", name: "Air", capability: "air_quality", priceMicro: 100, verified: true, protocol: "mcp" },
  { id: "p4", name: "Roads", capability: "road_connectivity", priceMicro: 100, verified: true, protocol: "rest" },
  { id: "p5", name: "Hospitals", capability: "healthcare_facilities", priceMicro: 100, verified: true, protocol: "rest" },
];
const signer = makeSigner();
const invoke = async (p: HospitalProvider) => ({ population: { population: 100000 }, traffic: { trafficIndex: 30 }, air_quality: { aqi: 40 }, road_connectivity: { roadConnectivity: 80 }, healthcare_facilities: { healthcareFacilities: 10 } }[p.capability]);

test("five distinct verified providers produce ranked locations and signed receipt", async () => {
  const r = await runHospitalSiteSelection({ input: { candidates: ["A City", "B City"], maxBudgetMicro: 2000, approved: true }, providers, invoke, signer });
  assert.equal(r.status, "completed"); assert.equal(r.providers.length, 10); assert.equal(r.recommendations.length, 2);
  assert.equal(r.spentMicro, 1000); assert.equal(verifyReceipt(r.receipt, signer.publicKeyPem), true);
});
test("does not execute without explicit user approval", async () => {
  let calls = 0;
  await assert.rejects(() => runHospitalSiteSelection({ input: { candidates: ["A City", "B City"], maxBudgetMicro: 2000 }, providers, invoke: async () => { calls++; return {}; }, signer }), /explicit approval/);
  assert.equal(calls, 0);
});
test("blocks task before provider execution when budget is insufficient", async () => {
  let calls = 0;
  await assert.rejects(() => runHospitalSiteSelection({ input: { candidates: ["A City", "B City"], maxBudgetMicro: 999, approved: true }, providers, invoke: async () => { calls++; return {}; }, signer }), /exceeds approved task budget/);
  assert.equal(calls, 0);
});
test("unverified provider is never selected", async () => {
  const bad = providers.map((p) => p.capability === "traffic" ? { ...p, verified: false } : p);
  await assert.rejects(() => runHospitalSiteSelection({ input: { candidates: ["A City", "B City"], maxBudgetMicro: 2000, approved: true }, providers: bad, invoke, signer }), /no verified provider/);
});
test("invalid provider schema yields partial delivery and does not count as spend", async () => {
  const r = await runHospitalSiteSelection({ input: { candidates: ["A City", "B City"], maxBudgetMicro: 2000, approved: true }, providers, invoke: async (p) => p.capability === "air_quality" ? { aqi: -10 } : invoke(p), signer });
  assert.equal(r.status, "partial"); assert.equal(r.recommendations.length, 0); assert.equal(r.spentMicro, 800);
  assert.ok(r.providers.filter((p) => p.status === "failed").length === 2);
});
