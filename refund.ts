// Refund tool.   npm run refund -- list
//                npm run refund -- request <entryId> [reason]    (payer: signs with BUYER_PRIVATE_KEY)
//                npm run refund -- pay <refundId>                (owner: sends USDC back with SELLER_PRIVATE_KEY)
//                npm run refund -- reject <refundId> [note]      (owner)
// Testnet only: the private Hardhat chain (set LOCAL_CHAIN_ID, LOCAL_USDC, LOCAL_RPC, as the seller does) or Base Sepolia. The owner commands read and write refunds.json in this folder, next to the seller.
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { RefundBook, refundMessage } from "./src/refunds.ts";
import { executeRefund } from "./src/refund-pay.ts";
import { makeRpcChain } from "./src/chain-pay.ts";
import { localNetwork } from "./src/networks.ts";
import { friendlyError } from "./src/errors.ts";

// Same network choice as the seller: a private chain when LOCAL_CHAIN_ID is set, otherwise Base Sepolia.
const LOCAL = localNetwork(process.env);
const NET = LOCAL ?? { chainId: 84532, name: "Base Sepolia", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", explorer: "https://sepolia.basescan.org", rpcDefault: "https://sepolia.base.org" };
const txLink = (hash: string) => (NET.explorer ? `${NET.explorer}/tx/${hash}` : `(private chain ${NET.chainId}, no explorer) ${hash}`);
const FILE = path.resolve("refunds.json");
const API = (process.env.SELLER_URL ?? "http://localhost:4021").replace(/\/$/, "");
const RPC = LOCAL ? (process.env.LOCAL_RPC ?? NET.rpcDefault) : process.env.BASE_SEPOLIA_RPC_URL || NET.rpcDefault;
const book = () => RefundBook.load(fs.existsSync(FILE) ? fs.readFileSync(FILE, "utf8") : null);

const LOCK = FILE + ".lock";
function saveBook(b: RefundBook) {
  const tmp = FILE + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, b.dump(), { flag: "wx", mode: 0o600 });
  fs.renameSync(tmp, FILE);
}
function acquireLock(): () => void {
  const fd = fs.openSync(LOCK, "wx", 0o600);
  fs.writeFileSync(fd, String(process.pid));
  return () => {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(LOCK); } catch {}
  };
}
const [cmd, a, ...rest] = process.argv.slice(2);

async function main() {
  if (cmd === "list") {
    const b = book();
    if (!b.items.length) return console.log("No refund requests yet.");
    for (const r of b.items) console.log(`#${r.id} entry ${r.entryId}  $${(r.amountMicro / 1e6).toFixed(4)}  ${r.status.padEnd(8)}  ${r.payer}  "${r.reason}"${r.tx ? "  " + txLink(r.tx) : ""}`);
    return;
  }
  if (cmd === "request") {
    const key = process.env.BUYER_PRIVATE_KEY as `0x${string}` | undefined;
    if (!key || !a) throw new Error("Usage: npm run refund -- request <entryId> [reason]   (needs BUYER_PRIVATE_KEY)");
    const entryId = Number(a);
    const p = await fetch(`${API}/ledger/proof/${entryId}`);
    if (!p.ok) throw new Error("Entry not found or not sealed yet. Try again after the next block.");
    const { entry } = (await p.json()) as { entry: { id: number; commitment: string } };
    const account = privateKeyToAccount(key);
    const signature = await account.signMessage({ message: refundMessage(entry.id, entry.commitment) });
    const res = await fetch(`${API}/refunds/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ entryId, reason: rest.join(" ") || "Reply was not what I expected", signature }) });
    console.log(res.status, await res.text());
    return;
  }
  if (cmd === "pay" || cmd === "reject") {
    const release = acquireLock();
    process.on("exit", release);
    const b = book();
    const r = b.get(Number(a));
    if (!r) throw new Error(`No refund #${a}. Run: npm run refund -- list`);
    if (r.status !== "pending") throw new Error(`Refund #${r.id} is already ${r.status}.`);
    if (cmd === "reject") { b.reject(r.id, rest.join(" ") || "Rejected"); saveBook(b); return console.log(`Rejected #${r.id}`); }
    const key = process.env.SELLER_PRIVATE_KEY as `0x${string}` | undefined;
    if (!key) throw new Error("Set SELLER_PRIVATE_KEY in .env (the seller wallet) to send refunds.");
    const account = privateKeyToAccount(key);
    const chainDef = defineChain({ id: NET.chainId, name: NET.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
    const wallet = createWalletClient({ account, chain: chainDef, transport: http(RPC) });
    const rpc = async (method: string, params: unknown[] = []) => { const j: any = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); if (j.error) throw new Error(j.error.message); return j.result; };
    if (Number(BigInt(await rpc("eth_chainId"))) !== NET.chainId) throw new Error(`RPC is not chain ${NET.chainId}. Refusing to send.`);
    const chain = makeRpcChain({ rpc, chainId: NET.chainId, token: NET.usdc, sender: account.address, send: (to, data) => wallet.sendTransaction({ to: to as `0x${string}`, data: data as `0x${string}` }) });
    if (!b.markProcessing(r.id, new Date().toISOString()))
      throw new Error("Refund reservation failed.");
    saveBook(b);
    console.log(`Paying refund #${r.id} on ${NET.name}…`);
    const done = await executeRefund(chain, r); // simulate-free: checks funds, sends, waits for the receipt, checks the payer balance rose
    const hash = done.tx;
    const fresh = book(); // re-read in case the seller added requests meanwhile
    if (!fresh.markRefunded(r.id, hash))
      throw new Error(`Transaction ${hash} succeeded but state update failed. Reconcile manually; do not retry.`);
    saveBook(fresh);
    console.log(`Refunded $${(r.amountMicro / 1e6).toFixed(4)} to ${r.payer}\n${txLink(hash)}`);
    return;
  }
  console.log("Commands: list | request <entryId> [reason] | pay <refundId> | reject <refundId> [note]");
}
main().catch((e) => { console.error("Refund tool:", friendlyError(e)); process.exit(1); });
