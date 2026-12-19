# Sign in and sign up

Paywave has accounts for the dashboard and for publishing APIs. **Paying for an API does not need an account**: an agent or buyer pays with a wallet and nothing else.

## What you see
- The top bar of the home page and of every dashboard page has **Sign in** and **Sign up**. When you are signed in it shows your email and role with a **Log out** button.
- `signup.html`: choose **Pay for APIs** (buyer) or **Sell my API** (provider), enter an email and a password (at least 10 characters, a letter and a digit), confirm it.
- `login.html`: email and password. After signing in you go to the page you asked for, or the dashboard.
- If email verification is on and you have not verified yet, the sign-in page says so and offers **Send it again**.
- **Forgot password?** (under the password box on the sign-in page): enter your email on `forgot.html`, open the link that arrives, and choose a new password on `reset.html`. See "Forgot password" below.

## Settings (`.env`, see `.env.example`)
| Setting | Default | Meaning |
|---|---|---|
| `AUTH_GATE` | `off` | `on`: the HTML pages redirect to the sign-in page until you sign in. `login`, `signup`, `forgot`, `reset`, `feedback`, `students` and `pay` stay public. APIs, paid routes and scripts stay open so agents keep working. |
| `EMAIL_VERIFY` | `on` | `off`: new accounts are verified at once and signed in. Use it for a demo with no email service. Anyone can then sign up with any address. |
| `SESSION_SECRET` | random | Required in production. Sessions end when the server restarts if it is not set. |
| `ADMIN_EMAIL` | empty | The account with this email becomes admin when it signs up. |
| `MAIL_WEBHOOK_URL` | empty | Where verification and password-reset emails are sent (a relay you control; `examples/mail-relay.mjs` is a ready one for Resend). With none, the links are printed in the seller console (and returned to the page when `SHOW_EMAIL_TOKENS=on` on a local run). |
| `PUBLIC_URL` | empty | The address put in emailed links, for example `https://your-app.up.railway.app`. In production the reset link is built only from this or from Railway's own `RAILWAY_PUBLIC_DOMAIN`, never from the request's Host header. |

The Ubuntu proxy (`paywave-dashboard-proxy.mjs`, port 8083) serves the pages itself, so it asks the seller whether the gate is on and whether you are signed in. Start the seller with the same `.env`.

## How it is kept safe
- Passwords are stored only as salted scrypt hashes. The session is an HMAC-signed `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production) that lasts 8 hours.
- Sign-in is rate limited (5 per minute per address and email) and fails closed. A wrong email and a wrong password give the same message.
- Changing calls must be JSON, so a plain cross-site form cannot send them.
- The "go to this page after signing in" value accepts only a page of this site (never another address).
- "Send it again" always gives the same answer, so it cannot be used to find out who has an account.

## Forgot password
1. `forgot.html`: the person enters their email. The answer is always "If an account exists for that email, a reset link has been sent", whether or not the account exists.
2. The server makes a random 256-bit token, stores **only its SHA-256 hash**, and emails a link `…/reset.html?token=…`. The link works **once** and for **30 minutes**. A new request replaces the old link; one request per account per minute, and 5 requests per hour per address.
3. `reset.html` checks the link first (an expired link shows "invalid, expired or already used" and a "Get a new link" button), removes the token from the address bar, and asks for a new password with the same rules as sign-up. A weak password is refused and the link stays usable.
4. On success: the password hash is replaced, the link is used up, the email counts as verified (the link reached the mailbox), **every older sign-in stops working** (`sessionsFrom`), a "your password was changed" email is sent, and the person signs in with the new password.
5. Suspended accounts cannot reset.

**Where the email goes**
- With `MAIL_WEBHOOK_URL` set, the mail relay sends it. `examples/mail-relay.mjs` forwards to Resend: `RESEND_API_KEY=… RELAY_TOKEN=<long random> MAIL_FROM="Paywave <onboarding@resend.dev>" node examples/mail-relay.mjs`, then set `MAIL_WEBHOOK_URL` (the relay's https address) and `MAIL_WEBHOOK_TOKEN` (the same `RELAY_TOKEN`) in Paywave. Resend's test sender can only mail the address your Resend account was created with; verify a domain in Resend to mail anyone.
- With no `MAIL_WEBHOOK_URL`, nothing is emailed. The forgot page says so, and the link is printed once in the seller log (`[email] password reset link for …`) so the site owner can hand it over (on Railway: Deployments, then Logs). Anyone who can read your logs can reset passwords, so connect an email service for anything beyond a class demo.
- On Ubuntu, open the app through the proxy and set `PUBLIC_URL=http://localhost:8083` so the emailed link points at the proxy (the proxy talks to the seller as `127.0.0.1:4021`, which would otherwise end up in the link).
- Local runs can set `SHOW_EMAIL_TOKENS=on` (ignored in production) to show the link on the page.

## Not built
Change-password while signed in, sign in with Google, two-factor codes.
