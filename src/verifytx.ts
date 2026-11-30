// Independent check of an on-chain USDC payment, from a transaction receipt.
// "A hash exists" is not enough: the transaction must have succeeded and contain a Transfer of the right token
// to the right recipient for at least the right amount. Pure: pass in the receipt, so it is testable offline.
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export type Receipt = { status: "success" | "reverted" | string; logs: { address: string; topics: string[]; data: string }[] };
export type TxCheck = { ok: boolean; checks: { name: string; ok: boolean; detail: string }[]; amountMicro: number | null; from: string | null };

const addrFromTopic = (t: string) => ("0x" + t.slice(26)).toLowerCase();

export function checkTransfer(r: Receipt | null, want: { token: string; to: string; minMicro: number }): TxCheck {
  const checks: TxCheck["checks"] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  if (!r) { add("Transaction exists", false, "no receipt found on this chain (wrong network, or not mined yet)"); return { ok: false, checks, amountMicro: null, from: null }; }
  add("Transaction exists", true, "receipt found");
  add("Executed successfully", r.status === "success", `status: ${r.status}`);
  const transfers = r.logs.filter((l) => l.topics?.[0] === TRANSFER_TOPIC && l.topics.length === 3);
  const sameToken = transfers.filter((l) => l.address.toLowerCase() === want.token.toLowerCase());
  add("Correct token contract", sameToken.length > 0, sameToken.length ? "USDC Transfer event found" : "no Transfer from the expected USDC contract");
  const toRecipient = sameToken.filter((l) => addrFromTopic(l.topics[2]) === want.to.toLowerCase());
  add("Correct recipient", toRecipient.length > 0, toRecipient.length ? "recipient matches" : "no transfer to the expected wallet");
  let best: { amt: bigint; from: string } | null = null;
  for (const l of toRecipient) { const amt = BigInt(l.data); if (!best || amt > best.amt) best = { amt, from: addrFromTopic(l.topics[1]) }; }
  const amountMicro = best ? Number(best.amt) : null; // USDC has 6 decimals, so raw units = micro-USD
  add("Correct amount", amountMicro !== null && amountMicro >= want.minMicro, amountMicro === null ? "no amount" : `${amountMicro} micro-USDC (needed at least ${want.minMicro})`);
  return { ok: checks.every((c) => c.ok), checks, amountMicro, from: best?.from ?? null };
}

// ---------- Solana ----------
// Input: the JSON of `getTransaction` with encoding "jsonParsed". The receiver's USDC balance must rise by at least minMicro.
export function checkSolanaTransfer(tx: any | null, want: { mint: string; to: string; minMicro: number }): TxCheck {
  const checks: TxCheck["checks"] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  if (!tx) { add("Transaction exists", false, "not found on this cluster (wrong network, or not finalized yet)"); return { ok: false, checks, amountMicro: null, from: null }; }
  add("Transaction exists", true, "found");
  const err = tx.meta?.err ?? null;
  add("Executed successfully", err === null, err === null ? "no error" : `error: ${JSON.stringify(err)}`);
  const pre: any[] = tx.meta?.preTokenBalances ?? [], post: any[] = tx.meta?.postTokenBalances ?? [];
  const mintPost = post.filter((b) => b.mint === want.mint);
  add("Correct token contract", mintPost.length > 0, mintPost.length ? "USDC mint balances found" : "no balance changes for the expected USDC mint");
  const mine = mintPost.filter((b) => b.owner === want.to);
  add("Correct recipient", mine.length > 0, mine.length ? "recipient matches" : "recipient has no USDC balance in this transaction");
  let gained = 0;
  for (const b of mine) {
    const before = pre.find((x) => x.accountIndex === b.accountIndex && x.mint === want.mint);
    gained += Number(BigInt(b.uiTokenAmount?.amount ?? "0") - BigInt(before?.uiTokenAmount?.amount ?? "0"));
  }
  const amountMicro = mine.length ? gained : null; // USDC has 6 decimals on Solana too
  add("Correct amount", amountMicro !== null && amountMicro >= want.minMicro, amountMicro === null ? "no amount" : `${amountMicro} micro-USDC received (needed at least ${want.minMicro})`);
  const payer = post.find((b) => b.mint === want.mint && b.owner !== want.to && (() => { const p = pre.find((x) => x.accountIndex === b.accountIndex); return p && BigInt(p.uiTokenAmount.amount) > BigInt(b.uiTokenAmount.amount); })());
  return { ok: checks.every((c) => c.ok), checks, amountMicro, from: payer?.owner ?? null };
}
