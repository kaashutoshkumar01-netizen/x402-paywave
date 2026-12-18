# Paywave for providers

Paywave lets any API owner charge per request in USDC, with no subscriptions or API keys for buyers.

## How a paid call flows
Buyer -> `GET /gw/<apiId>` -> 402 with price and your payout wallet -> buyer signs USDC authorization -> facilitator verifies -> Paywave calls your endpoint -> your response goes to the buyer -> facilitator settles USDC **straight to your wallet**. Paywave never holds customer funds.
If your endpoint fails or times out, Paywave answers 502 and x402 does not settle, so the buyer is not charged.

## Publishing steps (all implemented, see `src/providers.ts`)
1. Create an account (`POST /auth/register`), verify email. Passwords are scrypt-hashed; sessions are signed HttpOnly cookies; login is limited to 5 per minute.
2. Register the API: name, description, category, https endpoint, price ($0.0001 to $10), payout wallet.
3. **Domain proof**: serve the challenge text at `https://your-domain/.well-known/paywave-<apiId>.txt`.
4. **Wallet proof**: sign `paywave-ownership:<apiId>:<challenge>` with the payout wallet (MetaMask button in the console).
5. **Admin approval**: an admin approves; only then is it published. Admin can suspend an API or a whole account.
6. Every 30 minutes Paywave health-checks published APIs and re-checks the challenge file; a missing file suspends the API.
Changing the endpoint or wallet sends the API back to step 3.

## Your endpoint must
- Be public https (no localhost, private IPs, odd ports or redirects), answer GET within 8 seconds.
- Return `application/json` or `text/plain`, at most 256 KB. HTML is refused.
- Receive only simple query parameters (max 20). No buyer wallet, cookies or headers are forwarded.
Example: `examples/provider-endpoint.mjs`.

## Sensitive data
Healthcare, finance and personal-data APIs are your responsibility: consent, privacy law, logging. Paywave verifies ownership and payout, not compliance.

## Known limits
DNS is checked before the call but the HTTP client resolves again (a DNS rebinding gap); run the gateway in a network that cannot reach private ranges for production. Email is printed to the server log until you connect a mail service.
