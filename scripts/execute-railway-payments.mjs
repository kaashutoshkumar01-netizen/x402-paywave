import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = process.cwd();
const FILE = path.join(ROOT, "data/railway-payment-requests.json");
const BUDGET = path.join(ROOT, "scripts/payment-budget.mjs");
const RPC = process.env.LOCAL_RPC || "http://127.0.0.1:8545";
const CHAIN = 31338;
const RAILWAY = "https://x402-paywave-production.up.railway.app";

const read = () => {
  try { return JSON.parse(fs.readFileSync(FILE, "utf8")); }
  catch { return []; }
};

const write = data => {
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
};

async function rpc(method, params = []) {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(10000)
  });
  const j = await r.json();
  if (j.error) throw Error(j.error.message);
  return j.result;
}

async function budget(action, id, value = "") {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [BUDGET, action, id, String(value)], {
      cwd: ROOT, env: process.env, shell: false
    });
    let out = "", err = "";
    p.stdout.on("data", x => out += x);
    p.stderr.on("data", x => err += x);
    p.on("close", code => code === 0 ? resolve(out.trim()) : reject(Error(err.trim() || out.trim())));
  });
}

async function updateRailway(id, status, message, tx) {
  const secret = process.env.PAYWAVE_SYNC_SECRET;
  if (!secret) throw Error("PAYWAVE_SYNC_SECRET is missing");
  const r = await fetch(`${RAILWAY}/internal/payment-requests/${encodeURIComponent(id)}/status`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${secret}`
    },
    body: JSON.stringify({ status, message, ...(tx ? { transactionHash: tx } : {}) }),
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw Error(`Railway status update failed: HTTP ${r.status}`);
}

async function execute(item, all) {
  const id = item.id;
  if (!id || item.localStatus !== "awaiting_review") return;

  if (!item.expiresAt || Date.parse(item.expiresAt) <= Date.now()) {
    item.localStatus = "expired";
    write(all);
    return;
  }

  const amount = Number(item.amountMicro);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 20000)
    throw Error("Request amount is outside the configured payment limit");

  const chain = Number(BigInt(await rpc("eth_chainId", [])));
  if (chain !== CHAIN) throw Error(`Wrong local chain: ${chain}`);

  const pathOnly = String(item.path || "");
  if (!/^\/v1\/[a-zA-Z0-9/_-]+$/.test(pathOnly))
    throw Error("Request route is not allowlisted");

  const query = item.query && typeof item.query === "object"
    ? new URLSearchParams(item.query).toString() : "";
  const route = pathOnly + (query ? `?${query}` : "");

  await budget("reserve", id, amount);

  item.localStatus = "processing";
  item.startedAt = new Date().toISOString();
  write(all);

  try {
    let output = "";
    const child = spawn(process.execPath, [
      "node_modules/tsx/dist/cli.mjs", "buyer.ts", route, "1"
    ], { cwd: ROOT, env: process.env, shell: false });

    child.stdout.on("data", x => output += x.toString());
    child.stderr.on("data", x => output += x.toString());

    const code = await new Promise(resolve => child.on("close", resolve));
    const match = output.match(/transaction hash:\s*(0x[a-fA-F0-9]{64})/);
    const tx = match?.[1];

    if (tx) {
      const receipt = await rpc("eth_getTransactionReceipt", [tx]);
      if (!receipt || receipt.status !== "0x1") {
        item.localStatus = "payment_uncertain";
        item.transactionHash = tx;
        item.message = "Transaction found but successful settlement is not yet verified. Budget remains reserved.";
        write(all);
        return;
      }

      await budget("settle", id, tx);
      item.localStatus = "paid";
      item.transactionHash = tx;
      item.paidAt = new Date().toISOString();
      item.message = "Payment verified on local Hardhat 31338.";
      write(all);
      if (item.source !== "local") await updateRailway(id, "paid", item.message, tx);
      console.log(`PAID ${id}: ${tx}`);
      return;
    }

    if (code !== 0 || !tx) {
      item.localStatus = "payment_uncertain";
      item.message = output.slice(-1000) || "No transaction hash returned. Reservation retained for safety.";
      write(all);
      if (item.source !== "local") {
        try { await updateRailway(id, "failed", item.message); } catch {}
      }
      return;
    }
  } catch (error) {
    item.localStatus = "payment_uncertain";
    item.message = String(error.message || error);
    write(all);
    console.error(`PAYMENT UNCERTAIN ${id}:`, item.message);
  }
}

if (!process.env.PAYWAVE_SYNC_SECRET) throw Error("Missing Railway sync secret");

const requests = read();
for (const item of requests) {
  if (item.localStatus === "awaiting_review") {
    try { await execute(item, requests); }
    catch (e) {
      console.error(`Request ${item.id}: ${e.message}`);
    }
  }
}
write(requests);
