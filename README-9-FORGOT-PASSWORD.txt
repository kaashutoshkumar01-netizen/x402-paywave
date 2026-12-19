PAYWAVE ZIP 9: FORGOT PASSWORD
==============================
Copy these files into your project (same folders), replacing the ones that exist. Zips 1-8 first, then this one.

NEW
  public/forgot.html            "Forgot your password?" page (enter email)
  public/reset.html             "Choose a new password" page (opened from the emailed link)
  src/auth-reset.ts             trusted link address + mail text (pure code)
  test/password-reset.test.ts   13 tests for the whole reset logic
  examples/mail-relay.mjs       small email relay (Resend) so the reset mail really arrives
CHANGED
  seller.ts                     POST /auth/forgot, /auth/reset-check, /auth/reset; old sign-ins end after a reset
  src/providers.ts              Registry: requestReset, checkResetToken, resetPassword (token stored only as a hash)
  src/auth.ts                   SESSION_TTL_MS
  src/auth-gate.ts, paywave-dashboard-proxy.mjs   forgot + reset pages are public
  public/login.html             "Forgot password?" link; "Password changed" message after a reset
  public/auth.css, public/auth.js
  demo-server.ts                answers /auth/config
  e2e/run.mjs, .env.example, README.md, docs/AUTH.md, docs/TESTING.md

HOW IT WORKS
  Sign in page -> Forgot password? -> type email -> link by email (works once, 30 minutes)
  -> new password (same rules as sign-up) -> sign in. Every older sign-in is ended and a "password changed" mail is sent.
  The page gives the same answer for known and unknown emails.

WHAT TO DO
  1. Copy the files, restart the seller (npm run seller) and the proxy, hard refresh.
  2. Make the email really arrive (otherwise nothing is mailed):
       a. Make a free Resend account, create an API key.
       b. Run the relay somewhere you control (a second Railway service works):
            RESEND_API_KEY=re_...  RELAY_TOKEN=<long random>  MAIL_FROM="Paywave <onboarding@resend.dev>"  node examples/mail-relay.mjs
       c. In Paywave's .env / Railway variables:
            MAIL_WEBHOOK_URL=https://<your relay address>/    MAIL_WEBHOOK_TOKEN=<same RELAY_TOKEN>
            PUBLIC_URL=https://<your Railway address>     (Ubuntu: http://localhost:8083)
       Resend's test sender mails only the address your Resend account was made with; verify a domain there to mail anyone.
  3. No email service yet? The forgot page says so, and the link is printed once in the seller log
     ("[email] password reset link for ..."; Railway: Deployments > Logs). Fine for a class demo, not for real users.
  4. Ubuntu and Railway keep separate accounts, as before.

TESTED HERE
  node --test: 320 pass, 0 fail. node e2e/run.mjs: 36/36. Chromium (stub with the real Registry, session and reset-link code):
  22/22 - bad email, same answer for unknown and known email, mail carries the link and no password, token removed from the address bar,
  weak and mismatched passwords blocked, old password stops working, new one works, an older signed-in browser is signed out,
  a used link shows "invalid", no token shows "invalid", phone width, no page errors.
  The relay was run against a fake Resend server (good token, wrong token, two recipients refused).

NOT TESTED / NOT VERIFIED
  The real seller.ts (express is not installed here: syntax-check only; the browser test used a stub with the same routes).
  A real Resend account and a real inbox, spam folders, Railway live, other mail providers.
  Not built: change password while signed in, sign in with Google, two-factor codes.
