Paywave ZIP 5 - quality, security, monitoring, user testing (changes only). Merge AFTER Zip 4.
Overwrites: seller.ts, demo-server.ts, src/assistant.ts, package.json, .gitignore, .env.example, README.md, docs/SECURITY.md, docs/TESTING.md,
contracts/foundry.toml. If you edited these yourself after Zip 4, merge by hand (grep "status.json", "feedback", "foundry:fuzz").

NEW: /status page + /status.json + alerts (ALERT_WEBHOOK_URL), /feedback.html + report script, e2e browser test, CI workflow,
secret scan, key rotation script, dependency audit wrapper, TaskEscrow fuzz + invariant tests, threat model and 3 docs.

Run:  npm test                      (250 tests)
      npm run foundry:fuzz          (TaskEscrow fuzz + invariants; plain `forge test` runs everything, ~30 s)
      npm i -D playwright && npx playwright install chromium && npm run e2e     (19 browser checks on the demo server)
      npm run secrets:scan          (scan this folder; also run it on every zip before sharing)
      npm run audit:deps            (needs internet)
      npm run keys:rotate           (prints new secrets; writes nothing)
      npm run report:usage -- --out report-usage.md      (see docs/USER-TESTING.md)

NOT TESTED: real seller.ts start (viem/@x402 not installable in the build sandbox), the real /status route with a live chain +
facilitator + database, a real Slack/Discord alert, /feedback/export and /export/payments on a live server, the GitHub Actions workflow,
npm audit (needs internet). Not done and cannot be done by code: real users (you run the test: docs/USER-TESTING.md), a professional audit.
Test money only. Nothing secret inside.
