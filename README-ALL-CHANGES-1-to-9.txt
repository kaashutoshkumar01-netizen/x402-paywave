PAYWAVE: ALL CHANGES, ZIPS 1 TO 9, IN ONE ZIP
=============================================
For a project folder that is the ORIGINAL GitHub version (it has none of Zips 1-9 yet).
Unzip OVER the project folder (rsync -a or unzip -o). .env, registry.json, ledger.json, payments.json, data/ are not in it and stay untouched.

1. Delete four old files:
     rm -f src/hospital-workflow.ts src/protocol-adapters.ts test/hospital-workflow.test.ts test/protocol-adapters.test.ts
2. npm install
3. npm run typecheck && npm test
4. Settings: README-7-LOGIN-SIGNUP.txt, README-8-QR-PAYMENTS.txt, README-9-FORGOT-PASSWORD.txt (+ the older README-1..6 files).

Why this zip: seller.ts is one file that holds the work of every zip (cluster, status, feedback, trust, receipts, QR, forgot password ...).
Putting only Zip 9 over the original project leaves seller.ts pointing at files that are not there (src/cluster.ts, src/status.ts ...): that was the typecheck error.
