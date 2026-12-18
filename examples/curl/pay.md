# cURL
```bash
# 1. Ask without paying: you get HTTP 402 and a PAYMENT-REQUIRED header (base64 JSON with price, token, network, payTo)
curl -i "http://localhost:4021/v1/finance/convert?amount=100&from=USD&to=INR"
# 2. Free catalogue
curl http://localhost:4021/marketplace
# 3. Check a payment on-chain (token, recipient, amount, status)
curl "http://localhost:4021/verify-tx/0xYOUR_TX_HASH?to=0xSELLER&minMicro=1000"
```
Signing the payment needs a wallet, so use the JavaScript or Python client for step 2 of x402.

## Tasks (plain language, several services in one request)
```
# Free: see the plan, the tier and what it costs
curl "http://localhost:4021/tasks/plan?intent=distance%20between%20Mumbai%20and%20London"
# Paid (needs a wallet, see ../javascript/pay.mjs): URL='http://localhost:4021/v1/tasks/run?intent=distance%20between%20Mumbai%20and%20London&maxBudgetUsd=0.05'
# Verify the receipt you got back
curl -X POST http://localhost:4021/tasks/verify -H 'content-type: application/json' -d @receipt.json
```
