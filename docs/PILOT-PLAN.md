# Pilot plan: 7 days with 5 to 10 classmates

Goal: replace "simulated" with a small amount of real usage data: payments, disputes, trust levels, feedback. Test network and test money only.

## Setup (you, once)
1. Deploy (Railway, Base Sepolia) or run locally. Make sure `/status` shows ok and `.env` has `METRICS_TOKEN`.
2. Give each tester a throwaway wallet with test funds (never a wallet that holds real money; never share seed phrases).
3. Share the link to `students.html` and `feedback.html`.

## Roles
- 2 to 3 providers: register a small API (`provider.html`), prove the endpoint and wallet. One should be deliberately flaky (returns an empty or wrong answer sometimes) so the dispute path gets exercised. Say so in your report.
- 3 to 7 buyers: each makes at least 10 paid calls over several days (Pay Now, or `npm run buyer`), files a dispute for at least one bad answer, and fills the feedback form.

## Days
- Day 1: setup and first calls. Days 2 to 6: normal use, at least 2 calls per buyer per day. Day 3: dispute round (admin decides each). Day 7: feedback and report.

## Report
Copy `payments.json`, `feedback.json`, `disputes.json` and `registry.json` from the server into one folder (Railway: use the export endpoints or the volume), then run `npm run pilot:report -- --out report-pilot.md`. It prints usage, feedback, dispute counts, and provider trust. It never invents numbers; with no data it says so.

## What to say in the project report
Report the numbers as they are. A 7-day pilot will mostly show trust levels "new" or "building" (the score needs wallet age and spend); say that. State that testers are classmates and that one provider was made flaky on purpose.
