// Pay for any Paywave API from JavaScript (mirrors src/payclient.ts, per docs.x402.org buyer quickstart).
// Use a throwaway TEST wallet funded with Base Sepolia USDC.
//   npm i @x402/fetch @x402/core @x402/evm viem   then   BUYER_PRIVATE_KEY=0x... node pay.mjs
import { wrapFetchWithPayment } from "@x402/fetch";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const signer = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY);
const client = x402Client.fromConfig({
  schemes: [{ network: "eip155:*", client: new ExactEvmScheme(signer) }],
  spendControls: { maxAmountPerPayment: "$0.02" }, // never pay more than 2 cents per call
});
const pay = wrapFetchWithPayment(fetch, client);
const res = await pay(process.env.URL ?? "http://localhost:4021/v1/data/validate?type=email&value=ada@example.com");
console.log(res.status, await res.json());
