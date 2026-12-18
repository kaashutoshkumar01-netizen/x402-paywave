// Deploys MockUSDC on an anvil/Hardhat dev node (unlocked accounts) and mints test funds. Private chain only.
import fs from "node:fs";
export const rpcCall = (url) => async (method, params = []) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
};
const wait = async (rpc, hash) => { for (let i = 0; i < 100; i++) { const r = await rpc("eth_getTransactionReceipt", [hash]); if (r) return r; await new Promise((s) => setTimeout(s, 100)); } throw new Error("no receipt"); };
export async function deployMockUsdc(rpc, deployer, mintTo, mintMicro = 10_000_000_000n) {
  const art = JSON.parse(fs.readFileSync(new URL("./MockUSDC.json", import.meta.url), "utf8"));
  const h = await rpc("eth_sendTransaction", [{ from: deployer, data: art.bytecode, gas: "0x1000000" }]);
  const token = (await wait(rpc, h)).contractAddress;
  const pad = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const m = await rpc("eth_sendTransaction", [{ from: deployer, to: token, data: "0x40c10f19" + pad(mintTo) + mintMicro.toString(16).padStart(64, "0") }]);
  await wait(rpc, m);
  return token;
}
