// Refund tool.   npm run refund -- list
//                npm run refund -- request <entryId> [reason]    (payer: signs with BUYER_PRIVATE_KEY)
//                npm run refund -- pay <refundId>                (owner: sends USDC back with SELLER_PRIVATE_KEY)
//                npm run refund -- reject <refundId> [note]      (owner)
// Testnet only (Base Sepolia). The owner commands read and write refunds.json in this folder, next to the seller.
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, fallback, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { RefundBook, refundMessage } from "./src/refunds.ts";
import { friendlyError } from "./src/errors.ts";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"; // Base Sepolia USDC
const erc20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const FILE = path.resolve("refunds.json");
const API = (process.env.SELLER_URL ?? "http://localhost:4021").replace(/\/$/, "");
const transport = fallback([...(process.env.BASE_SEPOLIA_RPC_URL ? [http(process.env.BASE_SEPOLIA_RPC_URL)] : []), http()]);
const book = () => RefundBook.load(fs.existsSync(FILE) ? fs.readFileSync(FILE, "utf8") : null);
const [cmd, a, ...rest] = process.argv.slice(2);

async function main() {
  if (cmd === "list") {
    const b = book();
    if (!b.items.length) return console.log("No refund requests yet.");
    for (const r of b.items) console.log(`#${r.id} entry ${r.entryId}  $${(r.amountMicro / 1e6).toFixed(4)}  ${r.status.padEnd(8)}  ${r.payer}  "${r.reason}"${r.tx ? "  https://sepolia.basescan.org/tx/" + r.tx : ""}`);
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
    const b = book();
    const r = b.get(Number(a));
    if (!r) throw new Error(`No refund #${a}. Run: npm run refund -- list`);
    if (r.status !== "pending") throw new Error(`Refund #${r.id} is already ${r.status}.`);
    if (cmd === "reject") { b.reject(r.id, rest.join(" ") || "Rejected"); fs.writeFileSync(FILE, b.dump()); return console.log(`Rejected #${r.id}`); }
    const key = process.env.SELLER_PRIVATE_KEY as `0x${string}` | undefined;
    if (!key) throw new Error("Set SELLER_PRIVATE_KEY in .env (the seller wallet) to send refunds.");
    const account = privateKeyToAccount(key);
    const pub = createPublicClient({ chain: baseSepolia, transport });
    const wallet = createWalletClient({ account, chain: baseSepolia, transport });
    const bal = await pub.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [account.address] });
    if (bal < BigInt(r.amountMicro)) throw new Error(`Seller wallet has ${Number(bal) / 1e6} USDC, needs ${r.amountMicro / 1e6}.`);
    // Course pattern: simulate -> write -> wait for the receipt.
    const { request } = await pub.simulateContract({ account, address: USDC, abi: erc20, functionName: "transfer", args: [r.payer as `0x${string}`, BigInt(r.amountMicro)] });
    const hash = await wallet.writeContract(request);
    console.log(`Sent. Waiting for confirmation… ${hash}`);
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`Refund transaction reverted: ${hash}`);
    const fresh = book(); // re-read in case the seller added requests meanwhile
    fresh.markRefunded(r.id, hash);
    fs.writeFileSync(FILE, fresh.dump());
    console.log(`Refunded $${(r.amountMicro / 1e6).toFixed(4)} to ${r.payer}\nhttps://sepolia.basescan.org/tx/${hash}`);
    return;
  }
  console.log("Commands: list | request <entryId> [reason] | pay <refundId> | reject <refundId> [note]");
}
main().catch((e) => { console.error("Refund tool:", friendlyError(e)); process.exit(1); });
