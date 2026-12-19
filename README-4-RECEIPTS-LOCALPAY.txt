Paywave ZIP 4 - small follow-up (changes only). Merge AFTER Zip 3.
1) On-chain receipts (ReceiptLog) also on Base Sepolia / Ethereum Sepolia: set RECEIPT_LOG_ADDRESS + RECEIPT_LOG_PRIVATE_KEY (dedicated throw-away key).
   Private chain 31338 behaves as before.
2) Pay Now on localhost now shows for chain 31338, 84532 or 11155111 (CHAIN_PAY_CHAIN_ID in that machine's .env).
Files: src/receipts.ts, src/receipts-config.ts (new), public/pay-now-widget.js, .env.example, docs/ETHEREUM-SEPOLIA.md, test/receipts-config.test.ts
If you changed .env.example or docs/ETHEREUM-SEPOLIA.md yourself, merge by hand. Tests: npm test (234).
NOT TESTED: sending a real receipt on Base Sepolia / Ethereum Sepolia, widget in a browser, real seller start. Test money only.
