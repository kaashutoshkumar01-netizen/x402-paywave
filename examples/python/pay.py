# Python: see the x402 Python SDK (https://x402.org, docs.x402.org). This example only shows the 402 step,
# which needs no wallet. Signing and retrying is done by the SDK's client; check its docs for the current API.
import base64, json, urllib.request, urllib.error

url = "http://localhost:4021/v1/finance/convert?amount=100&from=USD&to=INR"
try:
    urllib.request.urlopen(url)
except urllib.error.HTTPError as e:
    print("HTTP", e.code)
    hdr = e.headers.get("payment-required")
    if hdr:
        print(json.dumps(json.loads(base64.b64decode(hdr)), indent=2))
