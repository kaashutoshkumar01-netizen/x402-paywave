import test from "node:test";
import assert from "node:assert/strict";
import { resolveSolana, solTxUrl, isSolAddress, isSolSignature, txUrl, SVM_NETWORKS } from "../src/networks.ts";
import { checkSolanaTransfer } from "../src/verifytx.ts";
import { runPreflight, preflightOk } from "../src/preflight.ts";

const MINT = SVM_NETWORKS["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"].usdcMint, SELLER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", BUYER = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj";
const SIG = "5".repeat(88);
const tx = (pre: string, post: string, err: unknown = null) => ({ meta: { err, preTokenBalances: [{ accountIndex: 1, mint: MINT, owner: SELLER, uiTokenAmount: { amount: pre } }, { accountIndex: 2, mint: MINT, owner: BUYER, uiTokenAmount: { amount: "9000" } }], postTokenBalances: [{ accountIndex: 1, mint: MINT, owner: SELLER, uiTokenAmount: { amount: post } }, { accountIndex: 2, mint: MINT, owner: BUYER, uiTokenAmount: { amount: "7000" } }] } });

test("solana config: off by default, devnet default, mainnet gated", () => {
  assert.equal(resolveSolana({}), null);
  assert.equal(resolveSolana({ SOLANA_PAY_TO: SELLER })!.cfg.production, false);
  assert.throws(() => resolveSolana({ SOLANA_PAY_TO: "nope" }), /base58/);
  assert.throws(() => resolveSolana({ SOLANA_PAY_TO: SELLER, SOLANA_NETWORK: "mainnet" }), /CONFIRM_MAINNET/);
  assert.throws(() => resolveSolana({ SOLANA_PAY_TO: SELLER, SOLANA_NETWORK: "mainnet", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://x402.org/facilitator" }), /production facilitator/);
  assert.equal(resolveSolana({ SOLANA_PAY_TO: SELLER, SOLANA_NETWORK: "mainnet", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://f.example.com" })!.cfg.production, true);
  assert.ok(isSolAddress(SELLER)); assert.ok(!isSolAddress("0x" + "1".repeat(40))); assert.ok(isSolSignature(SIG));
});
test("solana explorer links", () => {
  assert.match(solTxUrl("solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", SIG)!, /cluster=devnet$/);
  assert.ok(!solTxUrl("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", SIG)!.includes("cluster"));
  assert.equal(txUrl("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "short"), null);
});
test("checkSolanaTransfer: amount delta, recipient, mint, failure", () => {
  const want = { mint: MINT, to: SELLER, minMicro: 2000 };
  const ok = checkSolanaTransfer(tx("1000", "3000"), want);
  assert.equal(ok.ok, true); assert.equal(ok.amountMicro, 2000); assert.equal(ok.from, BUYER);
  assert.equal(checkSolanaTransfer(tx("1000", "2500"), want).ok, false); // only +1500
  assert.equal(checkSolanaTransfer(tx("1000", "3000"), { ...want, to: BUYER.replace("7", "8") }).ok, false);
  assert.equal(checkSolanaTransfer(tx("1000", "3000"), { ...want, mint: "So11111111111111111111111111111111111111112" }).ok, false);
  assert.equal(checkSolanaTransfer(tx("1000", "3000", { InstructionError: [0, "Custom"] }), want).ok, false);
  assert.equal(checkSolanaTransfer(null, want).ok, false);
});

const good = (chain: number, sym = "USDC", dec = 6): any => async (m: string, p: any[]) => {
  if (m === "eth_chainId") return "0x" + chain.toString(16);
  if (m === "eth_getCode") return "0x6080604052";
  if (p[0].data === "0x313ce567") return "0x" + dec.toString(16).padStart(64, "0");
  return "0x" + "20".padStart(64, "0") + sym.length.toString(16).padStart(64, "0") + Buffer.from(sym).toString("hex").padEnd(64, "0");
};
const SEL = "0x" + "1".repeat(40);
test("preflight on testnet passes with a correct RPC", async () => {
  const c = await runPreflight({ SELLER_ADDRESS: SEL }, good(84532));
  assert.ok(preflightOk(c)); assert.ok(c.some((x) => x.name === "USDC symbol" && x.level === "pass"));
});
test("preflight catches the wrong chain, wrong decimals and a dead RPC", async () => {
  assert.equal(preflightOk(await runPreflight({ SELLER_ADDRESS: SEL }, good(1))), false);
  assert.equal(preflightOk(await runPreflight({ SELLER_ADDRESS: SEL }, good(84532, "USDC", 18))), false);
  const dead: any = async () => { throw new Error("connection refused"); };
  assert.ok((await runPreflight({ SELLER_ADDRESS: SEL }, dead)).some((x) => x.level === "fail" && /RPC/.test(x.name)));
  assert.equal(preflightOk(await runPreflight({ SELLER_ADDRESS: "0x" + "0".repeat(40) }, good(84532))), false);
});
test("preflight mainnet: every production safeguard is checked", async () => {
  const bad = await runPreflight({ NETWORK: "eip155:8453", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://f.example.com", SELLER_ADDRESS: SEL, SELLER_PRIVATE_KEY: "k", SIGNING_PRIVATE_KEY: "k", ALLOW_HTTP_PROVIDERS: "on" }, good(8453));
  const failed = bad.filter((x) => x.level === "fail").map((x) => x.name);
  for (const n of ["SESSION_SECRET", "DATABASE_URL", "ADMIN_EMAIL", "Key separation", "Dev switches"]) assert.ok(failed.includes(n), n);
  const fine = await runPreflight({ NETWORK: "eip155:8453", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://f.example.com", SELLER_ADDRESS: SEL, NODE_ENV: "production", SESSION_SECRET: "x".repeat(40), DATABASE_URL: "postgres://x", REDIS_URL: "redis://x", CORS_ORIGIN: "https://app.example.com", ADMIN_EMAIL: "a@b.co", METRICS_TOKEN: "t", MAIL_WEBHOOK_URL: "https://m.example.com", SELLER_PRIVATE_KEY: "a", SIGNING_PRIVATE_KEY: "b" }, good(8453));
  assert.ok(preflightOk(fine)); assert.ok(!fine.some((x) => x.level === "warn"));
  assert.equal(preflightOk(await runPreflight({ NETWORK: "eip155:8453" }, good(8453))), false); // no CONFIRM_MAINNET
});
