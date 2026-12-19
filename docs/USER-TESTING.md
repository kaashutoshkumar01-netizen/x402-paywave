# Real users: how to run a 5 to 10 person test and report it

Goal: show that people other than the authors used Paywave, with numbers and honest feedback.

## Before
1. Deploy on Railway (test network, test USDC). Open `/status`: it must say "All systems working".
2. Decide the tasks. Buyers: "pay for one API call and open the receipt". Providers: "register an API and see it in the marketplace". Give each tester the two links: the app and `/feedback.html`.
3. Give testers test money only: tell them to use a throw-away wallet and **never** share a seed phrase or key with anyone (including us).
4. Set `METRICS_TOKEN` on the server (`npm run keys:rotate` prints one).

## During (20 minutes each, in a lab or on Meet)
- Do not explain. Watch where they get stuck and write it down: that is your best material.
- Ask them to fill `/feedback.html` at the end (1 minute). The form asks role, rating, ease, "did it work", comments and an optional label like `riya-cse`. No e-mail is collected and e-mail addresses in comments are refused.

## After: build the numbers
```bash
# Ubuntu (local files)
npm run report:usage -- --out report-usage.md
# Railway
npm run report:usage -- --url https://<your-app>.up.railway.app --token <METRICS_TOKEN> --out report-usage.md
```
You get a Markdown section: paid calls, distinct wallets, volume, calls per day, route table, feedback averages, rating distribution, comments (lowest first). Paste it in the report. Wallets are hashed in the export. Feedback comments are shown as typed: read them first and remove anything personal.

## What to write in the report
- How many testers, roles, dates. The table above.
- Three things people liked, three things that confused them, and **what you changed because of it** (one concrete fix beats ten averages).
- Honest limits: small sample, classmates not strangers, test money.

## Not tested
The feedback form and report script are tested with the demo server and unit tests. The Railway export (`/feedback/export`, `/export/payments`) was not run against a live server.
