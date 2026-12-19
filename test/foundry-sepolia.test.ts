// Real-chain check: foundry-up.mjs starts anvil with chain id 11155111, deploys with `forge script`, and puts the token at the Circle
// test-USDC address. Then an EIP-3009 transfer is signed with `cast` and settled on that chain. Skipped when Foundry is not installed.
// This proves the contracts and wiring on a LOCAL chain; it does not prove anything about the real Ethereum Sepolia network.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { randomBytes } from "node:crypto";

const bin = (n: string) => (process.env.FOUNDRY_BIN ? path.join(process.env.FOUNDRY_BIN, n) : n);
const have = ["anvil", "forge", "cast"].every((t) => spawnSync(bin(t), ["--version"]).status === 0);
const CIRCLE = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";

async function up(args: string[], port: number) {
  const child = spawn("node", ["scripts/foundry-up.mjs", ...args, "--port", String(port)], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (err += d));
  for (let i = 0; i < 300 && !/READY:/.test(err); i++) await new Promise((r) => setTimeout(r, 200));
  assert.match(err, /READY:/, "foundry-up did not become ready: " + err + out);
  const env: Record<string, string> = {};
  for (const l of out.split("\n")) { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) env[m[1]] = m[2]; }
  return { child, env };
}
const rpc = (url: string) => async (method: string, params: unknown[] = []) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j: any = await r.json(); if (j.error) throw new Error(j.error.message); return j.result as string;
};
const cast = (...a: string[]) => { const r = spawnSync(bin("cast"), a, { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };

test("Ethereum Sepolia rehearsal on anvil: Circle address holds the token, EIP-3009 settles, ReceiptLog + TaskEscrow deployed", { skip: !have && "Foundry (anvil/forge/cast) not installed", timeout: 180000 }, async () => {
  const port = 8600 + Math.floor(Math.random() * 300);
  const { child, env } = await up(["--sepolia-rehearsal", "--no-keep"].filter((x) => x !== "--no-keep"), port);
  try {
    const url = `http://127.0.0.1:${port}`; const call = rpc(url);
    assert.equal(Number(await call("eth_chainId")), 11155111);
    assert.equal(env.NETWORK, "eip155:11155111"); assert.equal(env.FACILITATOR_TOKEN, CIRCLE);
    for (const a of [env.RECEIPT_LOG_ADDRESS, env.ESCROW_ADDRESS, CIRCLE]) assert.notEqual(await call("eth_getCode", [a, "latest"]), "0x");
    // token domain the facilitator and seller read (name / version)
    assert.equal(cast("call", CIRCLE, "name()(string)", "--rpc-url", url).replace(/"/g, ""), "USDC");
    assert.equal(cast("call", CIRCLE, "version()(string)", "--rpc-url", url).replace(/"/g, ""), "2");
    const buyer = cast("wallet", "address", "--private-key", env.BUYER_PRIVATE_KEY);
    const bal0 = BigInt(cast("call", CIRCLE, "balanceOf(address)(uint256)", buyer, "--rpc-url", url).split(" ")[0]);
    assert.equal(bal0, 1_000_000_000_000n);
    // EIP-3009 transferWithAuthorization: the buyer signs, a different wallet (the facilitator) pays gas
    const to = "0x" + "ab".repeat(20); const nonce = "0x" + randomBytes(32).toString("hex"); const value = 1000;
    const typed = { types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
      TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
      primaryType: "TransferWithAuthorization", domain: { name: "USDC", version: "2", chainId: 11155111, verifyingContract: CIRCLE },
      message: { from: buyer, to, value, validAfter: 0, validBefore: 4102444800, nonce } };
    const file = path.join(process.env.TMPDIR || "/tmp", `typed-${port}.json`); fs.writeFileSync(file, JSON.stringify(typed));
    const sig = cast("wallet", "sign", "--private-key", env.BUYER_PRIVATE_KEY, "--data", "--from-file", file); fs.rmSync(file);
    const r = "0x" + sig.slice(2, 66), s = "0x" + sig.slice(66, 130), v = String(parseInt(sig.slice(130, 132), 16));
    const send = (nn: string, vv: string) => spawnSync(bin("cast"), ["send", CIRCLE, "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
      buyer, to, String(value), "0", "4102444800", nn, vv, r, s, "--private-key", env.FACILITATOR_PRIVATE_KEY, "--rpc-url", url], { encoding: "utf8" });
    const ok = send(nonce, v); assert.equal(ok.status, 0, ok.stderr);
    assert.equal(BigInt(cast("call", CIRCLE, "balanceOf(address)(uint256)", to, "--rpc-url", url).split(" ")[0]), 1000n);
    assert.notEqual(send(nonce, v).status, 0, "the same authorization must not settle twice (replay)");
    // a signature made for another chain id must not work here
    const bad = { ...typed, domain: { ...typed.domain, chainId: 31338 }, message: { ...typed.message, nonce: "0x" + randomBytes(32).toString("hex") } };
    fs.writeFileSync(file, JSON.stringify(bad));
    const sig2 = cast("wallet", "sign", "--private-key", env.BUYER_PRIVATE_KEY, "--data", "--from-file", file); fs.rmSync(file);
    const r2 = spawnSync(bin("cast"), ["send", CIRCLE, "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
      buyer, to, String(value), "0", "4102444800", bad.message.nonce, String(parseInt(sig2.slice(130, 132), 16)), "0x" + sig2.slice(2, 66), "0x" + sig2.slice(66, 130), "--private-key", env.FACILITATOR_PRIVATE_KEY, "--rpc-url", url], { encoding: "utf8" });
    assert.notEqual(r2.status, 0, "a signature for chain 31338 must be rejected on chain 11155111");
  } finally { child.kill("SIGTERM"); }
});

test("private chain 31338 flow also deploys through forge script", { skip: !have && "Foundry (anvil/forge/cast) not installed", timeout: 180000 }, async () => {
  const port = 8900 + Math.floor(Math.random() * 90);
  const { child, env } = await up([], port);
  try {
    assert.equal(Number(await rpc(`http://127.0.0.1:${port}`)("eth_chainId")), 31338);
    assert.match(env.LOCAL_USDC, /^0x[0-9a-fA-F]{40}$/); assert.notEqual(env.LOCAL_USDC.toLowerCase(), CIRCLE.toLowerCase());
    assert.equal(env.LOCAL_CHAIN_ID, "31338");
    assert.notEqual(await rpc(`http://127.0.0.1:${port}`)("eth_getCode", [env.LOCAL_USDC, "latest"]), "0x");
  } finally { child.kill("SIGTERM"); }
});
