PAYWAVE ZIP 8: QR PAYMENTS (scan and pay)
=========================================
Apply after Zips 1-7 (it replaces seller.ts, index.html, auth-gate.ts, the proxy and e2e/run.mjs from Zip 7 with versions that include everything).

NEW
  public/receive.html      "Receive (QR)" section in the dashboard: make a payment request, show the QR, see it turn Paid
  public/pay.html          the page the payer's phone opens after scanning (works without a dashboard login)
  public/pay.css           styles for both
  public/qr.js             QR code generator (no libraries), checked by decoding with OpenCV
  src/invoices.ts          payment requests: amount, receiver, expiry, "paid only after the chain confirms"
  test/invoices.test.ts    8 tests          test/qr.test.ts   5 tests
  docs/QR-PAYMENTS.md      how it works, settings, limits, what is not built
CHANGED
  seller.ts                /invoices/config, POST /invoices, GET /invoices/:id, POST /invoices/:id/claim
  public/index.html        "Receive (QR)" in the menu       public/embed.js   new section registered
  src/auth-gate.ts, test/auth-gate.test.ts, paywave-dashboard-proxy.mjs   "pay" stays public when AUTH_GATE=on
  e2e/run.mjs, docs/TESTING.md, README.md

WHAT TO DO
  1. Copy the files (same folders). No npm install needed.
  2. It needs Chain Pay on, the same as the Pay Now card: CHAIN_PAY=on and CHAIN_PAY_RPC / CHAIN_PAY_CHAIN_ID / CHAIN_PAY_TOKEN / CHAIN_PAY_SENDER,
     and CHAIN_PAY_RECEIVER (default receiver wallet). Railway: Base Sepolia. Without it the Receive page says QR payments are not available.
  3. Restart  npm run seller  and hard refresh (Ctrl+Shift+R). Open  Dashboard > Receive (QR).
  4. Ubuntu: a phone cannot open localhost. Use  BIND_HOST=0.0.0.0  and  PUBLIC_URL=http://192.168.x.x:8083  (your Wi-Fi address) in .env,
     and set CHAIN_PAY_PUBLIC_RPC so the phone's wallet can add chain 31338. On the same PC, "Open pay page" in a MetaMask browser works at once.
  5. Railway: nothing to set, the QR uses the address you opened. The phone needs MetaMask on Base Sepolia with test ETH and test USDC.
  Ubuntu and Railway keep separate invoices (data/invoices.json on each).

TESTED HERE
  node --test (308 pass), node e2e/run.mjs (32 pass). Chromium (21 checks, stub server with the real invoice code, fake chain and fake wallet):
  Valid for is set with the up and down arrows (1 to 60 minutes) and the QR shows a live seconds countdown. create, QR decoded back to the link with OpenCV, pay on a phone-size page, receiver screen turns Paid by itself, wrong amount refused,
  no-wallet page with Open in MetaMask, invalid and unknown links, HTML in a label shown as text, phone width on both pages.
  The local proxy (port 8083) was run against a fake backend: it forwards /invoices and keeps pay.html public with AUTH_GATE=on.

NOT TESTED HERE (please try once on real devices)
  A real phone camera scan, real MetaMask / Coinbase Wallet (deep links), Base Sepolia, iOS Safari, seller.ts itself (express is not installed here; syntax-checked only).

NOT BUILT
  Wallet-native QR (EIP-681) and WalletConnect; payments made that way are not detected automatically (use "I already paid" and paste the hash).
  It is a testnet demo, not a UPI replacement: the payer needs a crypto wallet with test USDC.
