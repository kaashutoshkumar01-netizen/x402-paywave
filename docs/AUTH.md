# Sign in and sign up

Paywave has accounts for the dashboard and for publishing APIs. **Paying for an API does not need an account**: an agent or buyer pays with a wallet and nothing else.

## What you see
- The top bar of the home page and of every dashboard page has **Sign in** and **Sign up**. When you are signed in it shows your email and role with a **Log out** button.
- `signup.html`: choose **Pay for APIs** (buyer) or **Sell my API** (provider), enter an email and a password (at least 10 characters, a letter and a digit), confirm it.
- `login.html`: email and password. After signing in you go to the page you asked for, or the dashboard.
- If email verification is on and you have not verified yet, the sign-in page says so and offers **Send it again**.

## Settings (`.env`, see `.env.example`)
| Setting | Default | Meaning |
|---|---|---|
| `AUTH_GATE` | `off` | `on`: the HTML pages redirect to the sign-in page until you sign in. `login`, `signup`, `feedback` and `students` stay public. APIs, paid routes and scripts stay open so agents keep working. |
| `EMAIL_VERIFY` | `on` | `off`: new accounts are verified at once and signed in. Use it for a demo with no email service. Anyone can then sign up with any address. |
| `SESSION_SECRET` | random | Required in production. Sessions end when the server restarts if it is not set. |
| `ADMIN_EMAIL` | empty | The account with this email becomes admin when it signs up. |
| `MAIL_WEBHOOK_URL` | empty | Where verification emails are sent. With none, the verification link is printed in the seller console (and returned to the page when `SHOW_EMAIL_TOKENS=on` on a local run). |

The Ubuntu proxy (`paywave-dashboard-proxy.mjs`, port 8083) serves the pages itself, so it asks the seller whether the gate is on and whether you are signed in. Start the seller with the same `.env`.

## How it is kept safe
- Passwords are stored only as salted scrypt hashes. The session is an HMAC-signed `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production) that lasts 8 hours.
- Sign-in is rate limited (5 per minute per address and email) and fails closed. A wrong email and a wrong password give the same message.
- Changing calls must be JSON, so a plain cross-site form cannot send them.
- The "go to this page after signing in" value accepts only a page of this site (never another address).
- "Send it again" always gives the same answer, so it cannot be used to find out who has an account.

## Not built
Forgot-password and change-password, sign in with Google, two-factor codes. Until a reset exists, a forgotten password means a new account (or the admin editing `registry.json`).
