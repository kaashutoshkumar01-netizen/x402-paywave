PAYWAVE ZIP 7: SIGN IN / SIGN UP
================================
Copy these files into your project (same folders), replacing the ones that exist. Zips 1-6 first, then this one.

NEW
  public/login.html        Sign in page
  public/signup.html       Sign up page (Buyer or Provider)
  public/auth.js           shared code: Sign in / Sign up buttons, account chip, Log out
  public/auth.css          styles for the pages and the header buttons
  src/auth-gate.ts         rules for the optional sign-in gate (pure code)
  test/auth-gate.test.ts   tests for it
  docs/AUTH.md             how it works, settings, what is not built
CHANGED
  seller.ts                /auth/config, /auth/resend, auto-verify option, sign-in gate, verify page links to login.html
  paywave-dashboard-proxy.mjs  the Ubuntu proxy (port 8083) applies the same gate
  public/index.html        Sign in / Sign up (or your email + Log out) in the top bar; "Railway Demo" chip and "Railway demo ledger" text removed
  demo-server.ts           the yellow "DEMO MODE ... real x402 flow" banner is removed from every page
  public/home.html         "Public demo transfers..." note removed
  public/dashboard.css     its unused style rule removed
  e2e/run.mjs              login and signup pages added to the browser checks
  .env.example             AUTH_GATE, EMAIL_VERIFY
  README.md, docs/TESTING.md   one line / one section added

WHAT TO DO
  1. Copy the files. No npm install needed beyond what you already have.
  2. In .env (Ubuntu) and in the Railway variables, choose:
       EMAIL_VERIFY=off   -> sign up works at once, you are signed in (good for a class demo with no email service)
       EMAIL_VERIFY=on    -> the verification link is printed in the seller console; with SHOW_EMAIL_TOKENS=on (local only) it is also shown on the page
       AUTH_GATE=on       -> opening the site first asks you to sign in
       AUTH_GATE=off      -> the pages open freely and Sign in / Sign up are buttons in the top bar
  3. Restart:  npm run seller   (and the proxy if you use port 8083), then hard refresh (Ctrl+Shift+R).
  4. Ubuntu and Railway keep separate accounts, because each has its own registry.json.
  5. On Railway set SESSION_SECRET (a long random string); otherwise sessions end at every restart.
  6. Set ADMIN_EMAIL to your email, then sign up with it to get the admin role.

TESTED HERE
  node --test (295 pass), node e2e/run.mjs (28 pass), Chromium: sign up, sign in, wrong password, duplicate email,
  verification + resend, ?next= redirect, evil next ignored, gate on/off, phone width (390 px), Log out.
  The local proxy gate was run against a fake backend.

NOT TESTED HERE (please try once)
  seller.ts itself (express is not installed here; it was only syntax-checked, the browser test used a stub that runs the real
  Registry / session / gate code), Railway, a real email service, Safari, password managers.

NOT BUILT
  Forgot password / change password, sign in with Google, two-factor codes.
