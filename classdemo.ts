// Class demo with many wallets.
//   npm run classdemo -- fund 10 [usdEach]     create N throwaway wallets and send each a little test USDC (from BUYER_PRIVATE_KEY)
//   npm run classdemo -- run  [rounds]         every wallet pays for calls on its own; watch blockchain.html fill up live
//   npm run classdemo -- list                  show the wallet addresses
// TESTNET ONLY (Base Sepolia). Wallet keys are saved in classdemo-wallets.json (git-ignored). Never put real funds in them.
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, fallback, http, parseAbi } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { SpendingGuard } from "./src/guard.ts";
import { createPayer } from "./src/payclient.ts";
import { formatUsd, parseUsd } from "./src/pricing.ts";
import { SERVICES, exampleUrl } from "./src/catalog.ts";
import { friendlyPayError } from "./src/x402errors.ts";
import { fundingPlan, mulberry32, pickRoute, runLimited, summarize, type CallResult, type DemoWallet } from "./src/classdemo.ts";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const erc20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const FILE = path.resolve("classdemo-wallets.json");
const base = (process.env.SELLER_URL ?? "http://localhost:4021").replace(/\/$/, "");
const transport = fallback([...(process.env.BASE_SEPOLIA_RPC_URL ? [http(process.env.BASE_SEPOLIA_RPC_URL)] : []), http()]);
const pub = createPublicClient({ chain: baseSepolia, transport });
const [cmd, a, b] = process.argv.slice(2);

const load = (): DemoWallet[] => (fs.existsSync(FILE) ? (JSON.parse(fs.readFileSync(FILE, "utf8")) as DemoWallet[]) : []);

async function fund() {
  const n = Number(a ?? 5);
  const eachMicro = parseUsd(b ?? "0.05");
  const key = process.env.BUYER_PRIVATE_KEY as `0x${string}` | undefined;
  if (!key) throw new Error("Set BUYER_PRIVATE_KEY in .env: the funder wallet that holds test USDC and a little test ETH for gas.");
  const funder = privateKeyToAccount(key);
  const bal = await pub.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [funder.address] });
  const plan = fundingPlan(n, eachMicro, Number(bal));
  if (!plan.ok) throw new Error(plan.reason);
  const wallets = load();
  while (wallets.length < n) {
    const pk = generatePrivateKey();
    wallets.push({ name: `student-${wallets.length + 1}`, address: privateKeyToAccount(pk).address, privateKey: pk });
  }
  fs.writeFileSync(FILE, JSON.stringify(wallets, null, 2));
  const wallet = createWalletClient({ account: funder, chain: baseSepolia, transport });
  console.log(`Funding ${n} wallets with ${formatUsd(eachMicro)} each (total ${formatUsd(plan.totalMicro)}) from ${funder.address}`);
  for (const w of wallets.slice(0, n)) {
    const have = await pub.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [w.address] });
    if (Number(have) >= eachMicro) { console.log(`${w.name} already funded`); continue; }
    // one at a time: the funder's nonce must not clash. simulate -> write -> wait
    const { request } = await pub.simulateContract({ account: funder, address: USDC, abi: erc20, functionName: "transfer", args: [w.address, BigInt(eachMicro - Number(have))] });
    const hash = await wallet.writeContract(request);
    await pub.waitForTransactionReceipt({ hash });
    console.log(`${w.name} ${w.address} funded  https://sepolia.basescan.org/tx/${hash}`);
  }
  console.log("Done. Now run: npm run classdemo -- run 2");
}

async function run() {
  const wallets = load();
  if (!wallets.length) throw new Error("No wallets yet. Run: npm run classdemo -- fund 10");
  const rounds = Number(a ?? 1);
  const rng = mulberry32(Number(process.env.DEMO_SEED ?? Date.now()));
  const paths = SERVICES.map(exampleUrl); // every service, called with its example input
  const maxCall = process.env.MAX_PER_CALL_USD ?? "0.02";
  const payers = wallets.map((w) => ({ w, p: createPayer(w.privateKey, new SpendingGuard(parseUsd(maxCall), parseUsd(process.env.DAILY_BUDGET_USD ?? "0.10")), maxCall) }));
  const tasks: (() => Promise<CallResult>)[] = [];
  for (let r = 0; r < rounds; r++) for (const { w, p } of payers) {
    const route = pickRoute(paths, rng);
    tasks.push(async () => {
      try {
        const res = await p.fetchWithPayment(`${base}${route}`);
        if (!res.ok) return { wallet: w.name, route, ok: false, error: `HTTP ${res.status}` };
        const body = (await res.json()) as { pricedAt?: string };
        const micro = body.pricedAt ? parseUsd(body.pricedAt.replace("$", "")) : 0;
        console.log(`${w.name} paid ${body.pricedAt ?? "?"} for ${route}`);
        return { wallet: w.name, route, ok: true, paidMicro: micro };
      } catch (e) {
        return { wallet: w.name, route, ok: false, error: friendlyPayError(e) };
      }
    });
  }
  const results = await runLimited(tasks, Number(process.env.DEMO_CONCURRENCY ?? 4));
  const s = summarize(results);
  console.log(`\n${s.paid}/${s.calls} paid calls from ${s.wallets} wallets, ${formatUsd(s.spentMicro)} spent, ${s.failed} failed.`);
  for (const r of results.filter((x) => !x.ok).slice(0, 5)) console.log(`  failed ${r.wallet} ${r.route}: ${r.error}`);
  console.log(`Open ${base}/blockchain.html to see the blocks.`);
}

const fns: Record<string, () => Promise<void>> = {
  fund,
  run,
  list: async () => { for (const w of load()) console.log(`${w.name}  ${w.address}`); },
};
(fns[cmd] ?? (async () => console.log("Commands: fund <n> [usdEach] | run [rounds] | list")))().catch((e) => { console.error("Class demo:", friendlyPayError(e)); process.exit(1); });
