// Friendly error mapping (course: lib/errors.ts turns raw errors into readable toasts).
export function friendlyError(e: unknown): string {
  const msg = String((e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? e);
  if (/NotOwner/i.test(msg)) return "Only the seller wallet can record receipts.";
  if (/user rejected|denied|4001/i.test(msg)) return "Request cancelled in your wallet.";
  if (/insufficient funds|exceeds the balance/i.test(msg)) return "Not enough ETH for gas.";
  if (/nonce too low|replacement/i.test(msg)) return "Transaction clash, try again.";
  if (/fetch failed|ECONN|timeout|network/i.test(msg)) return "Network problem, check your connection or RPC.";
  return msg.slice(0, 140);
}
