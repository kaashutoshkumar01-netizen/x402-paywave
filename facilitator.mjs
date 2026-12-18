import "dotenv/config";
import express from "express";
import { createPublicClient, createWalletClient, defineChain, http, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { x402Facilitator } from "@x402/core/facilitator";
import { registerExactEvmScheme } from "@x402/evm/exact/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";

const fail = (m) => { console.error("FACILITATOR BLOCKED:", m); process.exit(1); };
const rpc = process.env.LOCAL_RPC || "http://127.0.0.1:8548";
const chainId = Number(process.env.LOCAL_CHAIN_ID || 31338);
const token = process.env.LOCAL_USDC;
const port = 4022;

if (chainId !== 31338) fail("Only isolated Paywave chain 31338 is allowed.");
if (!token || !/^0x[0-9a-fA-F]{40}$/.test(token)) fail("LOCAL_USDC address missing or invalid.");
if (!process.env.SELLER_PRIVATE_KEY) fail("SELLER_PRIVATE_KEY missing.");
const chain = defineChain({
  id: 31338, name: "Paywave Local",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } }
});
const account = privateKeyToAccount(process.env.SELLER_PRIVATE_KEY);
const publicClient = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) }).extend(publicActions);

const actualChain = await publicClient.getChainId();
if (actualChain !== 31338) fail(`RPC chain ID is ${actualChain}, expected 31338.`);
const code = await publicClient.getCode({ address: token });
if (!code || code === "0x") fail("LOCAL_USDC has no deployed contract code. Payments remain disabled.");
const abi = [
  { type:"function", name:"name", stateMutability:"view", inputs:[], outputs:[{type:"string"}] },
  { type:"function", name:"version", stateMutability:"view", inputs:[], outputs:[{type:"string"}] }
];
let tokenName, tokenVersion;
try {
  [tokenName, tokenVersion] = await Promise.all([
    publicClient.readContract({ address:token, abi, functionName:"name" }),
    publicClient.readContract({ address:token, abi, functionName:"version" })
  ]);
} catch {
  fail("Token does not expose EIP-712 name() and version(); EIP-3009 compatibility is unverified.");
}
if (!tokenName || !tokenVersion) fail("Token EIP-712 domain values are empty.");

const facilitator = new x402Facilitator();
registerExactEvmScheme(facilitator, {
  signer: toFacilitatorEvmSigner(wallet),
  networks: ["eip155:31338"]
});

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit:"1mb" }));
app.get("/health", (_req,res) => res.json({
  status:"ready", chainId:31338, network:"eip155:31338",
  token, tokenName, tokenVersion, signer:account.address
}));
app.get("/supported", (_req,res) => res.json({
  kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:31338" }],
  extensions: [],
  signers: { "eip155:*": [account.address] }
}));
for (const action of ["verify","settle"]) {
  app.post("/"+action, async (req,res) => {
    try {
      const { paymentPayload, paymentRequirements } = req.body || {};
      if (!paymentPayload || !paymentRequirements) {
        return res.status(400).json({ error:"paymentPayload and paymentRequirements are required" });
      }
      if (paymentRequirements.network !== "eip155:31338") {
        return res.status(400).json({ error:"Unsupported network" });
      }
      const result = await facilitator[action](paymentPayload, paymentRequirements);
      return res.json(result);
    } catch (e) {
      console.error(`/${action} failed:`, e?.message || "unknown error");
      return res.status(500).json({ error:`${action} failed` });
    }
  });
}
app.listen(port,"127.0.0.1",() => {
  console.log(`Paywave facilitator listening on 127.0.0.1:${port}`);
  console.log(`Chain 31338 | token ${token} | EIP-712 domain ${tokenName} v${tokenVersion}`);
});
