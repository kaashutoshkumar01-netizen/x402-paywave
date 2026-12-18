import test from "node:test";
import assert from "node:assert/strict";
import { reconcileEarnings } from "../src/earnings.ts";

const c0 = { settled: 0, pending: 0, failed: 0, settledMicro: 0 };
test("earnings: all sources agree -> ok, verified is primary", () => {
  const r = reconcileEarnings({ logMicro: 5000, ledgerMicro: 5000, verifiedMicro: 5000, chain: c0 });
  assert.equal(r.ok, true); assert.equal(r.primarySource, "verified"); assert.equal(r.primaryMicro, 5000); assert.deepEqual(r.notes, []);
});
test("earnings: log higher than ledger/verified is flagged, the shown number is the verified one", () => {
  const r = reconcileEarnings({ logMicro: 12000, ledgerMicro: 10000, verifiedMicro: 9000, chain: c0 });
  assert.equal(r.ok, false); assert.equal(r.primaryMicro, 9000);
  assert.ok(r.notes.some((n) => /log has \$0\.0020 more/.test(n))); assert.ok(r.notes.some((n) => /\$0\.0010 in the ledger is not verified/.test(n)));
});
test("earnings: no database -> ledger is primary; pending and failed wallet payments are reported, not counted", () => {
  const r = reconcileEarnings({ logMicro: 3000, ledgerMicro: 3000, verifiedMicro: null, chain: { settled: 1, pending: 1, failed: 2, settledMicro: 3000 } });
  assert.equal(r.primarySource, "ledger"); assert.equal(r.verifiedUsd, null); assert.equal(r.ok, false);
  assert.ok(r.notes.some((n) => /waiting for chain confirmation/.test(n))); assert.ok(r.notes.some((n) => /2 wallet payment\(s\) failed/.test(n)));
});

test("earnings: failed payment attempts are excluded without deleting audit history", () => {
  const r = reconcileEarnings({
    logMicro: 15000, ledgerMicro: 15000, verifiedMicro: 9000, failedMicro: 6000,
    chain: c0
  });
  assert.equal(r.ok, true);
  assert.equal(r.primaryMicro, 9000);
  assert.equal(r.logUsd, 0.009);
  assert.equal(r.ledgerUsd, 0.009);
  assert.equal(r.verifiedUsd, 0.009);
  assert.ok(r.notes.some((n) => /\$0\.0060 from failed payment attempts is excluded/.test(n)));
});
