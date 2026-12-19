import "dotenv/config";
import express from "express";
import { createPublicClient, createWalletClient, defineChain, http, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { x402Facilitator } from "@x402/core/facilitator";
import { registerExactEvmScheme } from "@x402/evm/exact/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";

import { resolveFacilitator } from "./src/facilitator-config.mjs";

const fail = (m) => { console.error("FACILITATOR BLOCKED:", m); process.exit(1); };
let cfg;
try { cfg = resolveFacilitator(process.env); } catch (e) { fail(e.message); }
const { chainId, network, rpc, token, port, host } = cfg;
const chain = defineChain({
  id: chainId, name: cfg.name,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } }
});
const account = privateKeyToAccount(cfg.key);
const publicClient = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) }).extend(publicActions);

const actualChain = await publicClient.getChainId();
if (actualChain !== chainId) fail(`RPC chain ID is ${actualChain}, expected ${chainId}.`);
const code = await publicClient.getCode({ address: token });
if (!code || code === "0x") fail("The token address has no deployed contract code on this chain. Payments remain disabled.");
const gas = await publicClient.getBalance({ address: account.address });
if (gas === 0n) console.warn(`WARNING: the facilitator gas wallet ${account.address} has 0 ETH on chain ${chainId}; settlement will fail until it is funded.`);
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
  networks: [network]
});

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit:"1mb" }));
app.get("/health", (_req,res) => res.json({
  status:"ready", chainId, network,
  token, tokenName, tokenVersion, signer:account.address
}));
app.get("/supported", (_req,res) => res.json({
  kinds: [{ x402Version: 2, scheme: "exact", network }],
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
      if (paymentRequirements.network !== network) {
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
app.listen(port,host,() => {
  console.log(`Paywave facilitator listening on ${host}:${port}`);
  console.log(`Chain ${chainId} | token ${token} | EIP-712 domain ${tokenName} v${tokenVersion}`);
});
