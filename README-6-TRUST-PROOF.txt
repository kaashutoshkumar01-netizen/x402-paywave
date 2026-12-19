Paywave Zip 6 - TRUST, PROOF AND AGENT SAFETY (changes only)
Merge AFTER Zip 5: copy these files over your project (same paths). Nothing is deleted. No .env, keys or data files are included.

NEW:  src/trace-baseline.ts, src/trust-compare.ts, src/pilot-report.ts, public/students.html, scripts/trust-compare.ts, scripts/pilot-report.ts,
      docs/NICHE.md, docs/PILOT-PLAN.md, docs/TRUST-COMPARISON.md, test/{trust-compare,pilot-report}.test.ts,
      src/provider-trust.ts, src/binding.ts, src/onchain-audit.ts, src/rpc-receipt.ts, src/agent-guard.ts, public/trust.html, scripts/trust-sim.ts,
      docs/TRUST-AND-PROOF.md, test/{provider-trust,binding,onchain-audit,onchain-audit-anvil,agent-guard}.test.ts
EDIT: e2e/run.mjs (students + trust pages), public/trust.html (dispute stats), seller.ts (/trust adds dispute counts; binding header, /trust, /settlements/verification, audit loop, "settlements" status check), buyer.ts, src/payclient.ts,
      src/assistant.ts, public/status.html (one link), package.json (trust:sim), .env.example, README.md, docs/TESTING.md

Try it: npm test   |   npm run trust:sim   |   npm run trust:compare   |   npm run pilot:report (after your classmates pilot)   |   npm run seller, pay once with npm run buyer, open /trust.html and /settlements/verification

TESTED here: all new unit tests, a real settlement audit on local anvil, the attack simulation.
NOT tested here: seller.ts start-up with the new routes (syntax check only), buyer.ts against a live seller, any public testnet.

NOTE: the comparison uses synthetic data and OUR re-implementation of a TraceRank-style baseline. It shows a known weakness (a new honest provider ranks last under every method). Real-user results exist only after you run docs/PILOT-PLAN.md.
