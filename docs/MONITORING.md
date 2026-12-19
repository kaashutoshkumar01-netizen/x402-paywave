# Monitoring: health, status page, alerts

## Endpoints
| URL | Who | What |
|---|---|---|
| `/health` | anyone | `{ok:true, uptimeSec}`. Liveness only: use it for Railway's health check |
| `/status` | anyone | Human status page. Refreshes every 15 s |
| `/status.json` | anyone | Same data as JSON: `status` (ok / degraded / down), `checks[]`, last-5-minutes request statistics. Cached 10 s. Shows no wallets, keys or users |
| `/metrics` | `METRICS_TOKEN` bearer or admin | Prometheus text (already existed) |
| `/admin/alerts` | admin | Rule-based alerts from the payment snapshot (already existed) |

## Checks (in `/status.json`)
`server`, `database` (critical), `chain` (RPC answers), `facilitator` (`/supported` answers), `ledger` (hash chain verifies, critical), `payments` (no stuck or failed payments), `cluster` (leader or follower). `off` means "not used here" (for example no database on a laptop). **down** on a critical check makes the overall state `down`; any other problem gives `degraded`.

## Alerts
Set `ALERT_WEBHOOK_URL` (Slack incoming webhook, Discord webhook or any URL that accepts JSON `{text, content}`). Every `ALERT_INTERVAL_SECONDS` (60) the leader server runs the checks. After `ALERT_FAIL_AFTER` (2) bad checks in a row you get one `ALERT: ...` message, one `RECOVERED: ...` when it is fine again, and a reminder every hour while it stays down. https only (http for localhost). No e-mail is ever sent. A failing webhook never breaks the server.
Slack: Apps → Incoming Webhooks. Discord: channel settings → Integrations → Webhooks.

## Uptime monitoring from outside
Point a free external monitor (UptimeRobot, Better Stack) at `https://<your-app>/health`. A server that is down cannot alert about itself; an outside monitor can.

## Tested / not tested
Tested: state logic, request statistics, alert transitions and webhook rules (`test/status.test.ts`); the status page in a real browser against the demo server (`npm run e2e`).
Not tested: the real `seller.ts` status route with a live chain, facilitator and database; a real Slack or Discord delivery.
