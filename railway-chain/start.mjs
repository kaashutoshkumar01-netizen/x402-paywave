// Railway "chain" service: runs a private anvil node and deploys MockUSDC. Keep this service PRIVATE (no public domain):
// the seller reaches it over Railway's internal network. Chain id must not be a real network.
import { spawn } from "node:child_process";
import { rpcCall, deployMockUsdc } from "./deploy.mjs";
const CHAIN_ID = Number(process.env.CHAIN_ID || 31339);
if ([1, 10, 56, 137, 8453, 42161, 43114, 84532, 11155111].includes(CHAIN_ID)) throw new Error("CHAIN_ID is a real network");
const PORT = process.env.RPC_PORT || "8545";
const SENDER = process.env.CHAIN_PAY_SENDER || "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"; // anvil dev account #1 (public test key, worthless)
const anvil = spawn("anvil", ["--host", "0.0.0.0", "--port", PORT, "--chain-id", String(CHAIN_ID), "--block-time", "1"], { stdio: "inherit" });
anvil.on("exit", (c) => process.exit(c ?? 1));
const rpc = rpcCall(`http://127.0.0.1:${PORT}`);
for (let i = 0; i < 60; i++) { try { await rpc("eth_chainId"); break; } catch { await new Promise((s) => setTimeout(s, 500)); } }
const [deployer] = await rpc("eth_accounts");
const token = await deployMockUsdc(rpc, deployer, SENDER);
console.log(`\nPRIVATE CHAIN READY  chainId=${CHAIN_ID}\nCHAIN_PAY_TOKEN=${token}\nCHAIN_PAY_SENDER=${SENDER}\nSet these on the seller service. RPC (internal): http://<chain-service>.railway.internal:${PORT}\n`);
