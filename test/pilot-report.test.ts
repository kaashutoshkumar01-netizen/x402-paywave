import test from "node:test";
import assert from "node:assert/strict";
import { buildPilotReport } from "../src/pilot-report.ts";
import { disputeStats } from "../src/provider-trust.ts";

const W = "0x" + "a".repeat(40), B = (i: number) => "0x" + String(i).padStart(40, "0");
const call = (i: number, api: string) => ({ time: "2026-12-10T10:00:00Z", route: `/gw/${api}`, priceMicro: 5000, buyer: B(i) });

test("empty pilot: says so and invents nothing", () => {
  const md = buildPilotReport({ payments: [], feedback: [], disputes: [], providers: [] });
  assert.match(md, /No provider-API calls and no disputes yet/); assert.match(md, /No published provider APIs/); assert.doesNotMatch(md, /NaN|undefined/);
});
test("disputes and provider trust appear with the real counts", () => {
  const payments = Array.from({ length: 10 }, (_, i) => call(i + 1, "weather"));
  const disputes = [{ apiId: "weather", payer: B(1), time: "2026-12-11T00:00:00Z", status: "refund_approved" as const }, { apiId: "weather", payer: B(2), time: "2026-12-11T00:00:00Z", status: "rejected" as const }, { apiId: "weather", payer: B(3), time: "2026-12-11T00:00:00Z", status: "open" as const }];
  const md = buildPilotReport({ payments, feedback: [], disputes, providers: [{ id: "weather", name: "Weather API", wallet: W }], now: Date.parse("2026-12-13T00:00:00Z") });
  assert.match(md, /Disputes filed \| 3/); assert.match(md, /Refund approved \| 1/); assert.match(md, /Rejected \| 1/); assert.match(md, /Still open \| 1/);
  assert.match(md, /Approved share of decided disputes \| 50%/); assert.match(md, /Disputes per 100 provider-API calls \| 30\.0/);
  assert.match(md, /\| Weather API \|/); assert.match(md, /What this report does not show/);
});
test("disputeStats", () => {
  assert.deepEqual(disputeStats([]), { total: 0, approved: 0, rejected: 0, pending: 0, approvedShareOfDecided: null });
  assert.equal(disputeStats([{ apiId: "a", payer: "x", time: "t", status: "provider_responded" }]).pending, 1);
});
