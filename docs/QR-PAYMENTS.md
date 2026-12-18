# QR payments (scan and pay)

A receiver makes a payment request, shows its QR code, and the payer scans it and pays from a wallet. This is the wallet version of "scan and pay".

## The flow
1. **Receiver:** dashboard > **Receive (QR)**. Enter the amount ($0.001 to $0.02), what it is for (pick any API from the list, which comes live from the server and fills its price when it is in range, or choose Other and type your own), the receiver wallet, and how long it is valid (set with the up and down arrows; the QR shows a live countdown in seconds, so 3 minutes shows 180 sec). Press **Create QR code**.
2. **Payer:** scans the QR with the phone camera. `pay.html` opens and shows the amount, the receiver and the network.
3. The payer presses **Pay with wallet**, approves in MetaMask (or Coinbase Wallet). If the browser has no wallet, the page offers **Open in MetaMask** / **Coinbase Wallet**, which reopen the same page inside the wallet app.
4. The wallet sends a token transfer. The page sends the transaction hash to the server, which asks the **chain** if it is mined, successful, and went to the receiver for exactly the invoice amount. Only then it shows **Paid**.
5. The receiver's screen turns to **Paid** by itself. The payment also appears in the dashboard's Recent payments and in Receipts & Proof, like any other chain payment.

"I already paid" on the pay page accepts a transaction hash, for a payment made from the wallet app directly.

## Turn it on (Ubuntu and Railway)
It uses the existing Chain Pay settings, so it works wherever Chain Pay works:
- `CHAIN_PAY=on` plus `CHAIN_PAY_RPC`, `CHAIN_PAY_CHAIN_ID`, `CHAIN_PAY_TOKEN` (test USDC) and `CHAIN_PAY_SENDER`. See `.env.example`.
- `CHAIN_PAY_RECEIVER` (or `SELLER_ADDRESS`) becomes the default receiver wallet on the Receive page.
- **Railway:** Base Sepolia. The payer's phone needs MetaMask on Base Sepolia with a little test ETH and test USDC. The QR opens the address you opened the dashboard from, so nothing else to set.
- **Ubuntu (private chain 31338):** a phone cannot open `localhost`. Start the seller with `BIND_HOST=0.0.0.0`, set `PUBLIC_URL=http://192.168.1.5:8083` (this computer's Wi-Fi address) in `.env` so the QR uses it, and set `CHAIN_PAY_PUBLIC_RPC` to an address of the chain that the phone can reach, because the phone's wallet must add chain 31338. On the same computer, a desktop browser with MetaMask works without any of this: press **Open pay page**.
- Without `CHAIN_PAY=on` the Receive page says QR payments are not available.

## Rules the server enforces
- The invoice id is random (about 80 bits). The amount must match exactly; a different amount is **not** marked paid (the transfer is still recorded as a chain payment).
- One transaction can pay only one invoice, and an invoice can be paid once.
- An invoice expires after the chosen time (1 to 60 minutes). A payment confirmed within 10 minutes after expiry still counts, so a payer who paid just before the deadline is not punished.
- Creating a request is limited to 10 per minute per address. The pay page needs no account (`pay` is a public page even when `AUTH_GATE=on`).
- The server never holds the payer's key and never moves money for a QR payment. The existing daily test-payment cap and amount range of Chain Pay apply.

## How it differs from GPay / PhonePe / Paytm
UPI moves rupees between bank accounts and can be reversed by the bank. Here the payer needs a crypto wallet with test USDC (and a little gas on the network), the transfer settles on a blockchain and cannot be reversed by the server; refunds go through the project's own refund flow. Do not describe it as a UPI replacement. It is a testnet demo of QR wallet payments.

## Not built / not tested
- QR codes that open a wallet directly without a web page (EIP-681 / WalletConnect). The QR opens a web page that talks to the wallet.
- A payment sent from a wallet app by scanning an EIP-681 code is not detected automatically; use "I already paid" and paste the hash.
- Not tested here: a real phone, real MetaMask or Coinbase Wallet, Base Sepolia, Safari/iOS wallet browsers, and `seller.ts` itself (express is not installed here; it was syntax-checked, and the browser test used a stub that runs the real invoice code with a fake chain). The QR image was checked by decoding it back with OpenCV (standard and ArUco detectors).
- A rare QR pattern (mask 5 at version 9, 150+ byte links) is not read by one of OpenCV's two detectors but is read by the other; real links are 60 to 110 bytes (versions 4 to 6).
