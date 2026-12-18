Copy these files over your Paywave project folder (same paths). Nothing else changes.
NEW:     public/home.html  public/dashboard.html  public/icons.js  public/embed.js  docs/WEBSITE-REDESIGN.md
CHANGED: public/index.html (now the single-page shell)  public/dashboard.css  public/pay-now-widget.js
         public/ubuntu-requests.html and the page headers of app, blockchain, disputes, docs, how, marketplace,
         provider, receipts, spec, tasks (.html)   demo-server.ts (one id on the demo banner)
Not touched: seller.ts, dashboard.js, src/, contracts/, database/, .env, .delivery-key.
Run: npm run seller (or npm run demo for the demo server), then open http://localhost:4021/
