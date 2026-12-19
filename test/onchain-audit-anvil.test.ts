// Real-chain check of the independent auditor: a real EIP-3009 settlement on a local anvil chain is re-read through plain JSON-RPC
// and must verify; a wrong amount or wrong recipient must be flagged. Local chain only; says nothing about a public testnet. Skipped without Foundry.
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

import { auditOne } from "../src/onchain-audit.ts";
import { makeRpc, fetchReceipt } from "../src/rpc-receipt.ts";

test("auditor against a real chain: settlement verifies, wrong amount / recipient / replay are flagged", { skip: !have && "Foundry (anvil/forge/cast) not installed", timeout: 180000 }, async () => {
  const port = 8900 + Math.floor(Math.random() * 300);
  const { child, env } = await up(["--sepolia-rehearsal"], port);
  try {
    const url = `http://127.0.0.1:${port}`;
    const buyer = cast("wallet", "address", "--private-key", env.BUYER_PRIVATE_KEY);
    const to = "0x" + "ab".repeat(20), other = "0x" + "cd".repeat(20); const nonce = "0x" + randomBytes(32).toString("hex"); const value = 1000;
    const typed = { types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
      TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
      primaryType: "TransferWithAuthorization", domain: { name: "USDC", version: "2", chainId: 11155111, verifyingContract: CIRCLE },
      message: { from: buyer, to, value, validAfter: 0, validBefore: 4102444800, nonce } };
    const file = path.join(process.env.TMPDIR || "/tmp", `typed-audit-${port}.json`); fs.writeFileSync(file, JSON.stringify(typed));
    const sig = cast("wallet", "sign", "--private-key", env.BUYER_PRIVATE_KEY, "--data", "--from-file", file); fs.rmSync(file);
    const r = "0x" + sig.slice(2, 66), s = "0x" + sig.slice(66, 130), v = String(parseInt(sig.slice(130, 132), 16));
    const sent = cast("send", CIRCLE, "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)", buyer, to, String(value), "0", "4102444800", nonce, v, r, s, "--private-key", env.FACILITATOR_PRIVATE_KEY, "--rpc-url", url, "--json");
    const tx = JSON.parse(sent).transactionHash as string;
    const rpcCall = makeRpc(url);
    const st = { time: new Date().toISOString(), transaction: tx, payer: buyer, network: "eip155:11155111", route: "/v1/data/stats" };
    const deps = (recipient: string, expected: number) => ({ receiptFor: (h: string) => fetchReceipt(rpcCall, h), token: CIRCLE, sellerWallet: recipient, providerWallet: () => null, expectedMicro: () => expected });
    const good = await auditOne(st, deps(to, 1000)); assert.equal(good.state, "verified", good.detail); assert.equal(good.paidMicro, 1000);
    assert.equal((await auditOne(st, deps(to, 5000))).state, "mismatch");              // facilitator claims 5000, chain moved 1000
    assert.equal((await auditOne(st, deps(other, 1000))).state, "mismatch");           // paid someone else
    assert.equal((await auditOne({ ...st, transaction: "0x" + "11".repeat(32) }, deps(to, 1000))).state, "not_found");
    assert.equal((await auditOne(st, { ...deps(to, 1000), token: "0x" + "ee".repeat(20) })).state, "mismatch"); // wrong token contract
  } finally { child.kill(); }
});
