// Basic mode: used only when no AI key is set, so the chat still answers Paywave questions.
// Fixed English answers, matched by keywords. It cannot talk about other topics, remember the chat, or use other languages.
type Entry = { keys: string[]; answer: string };

const FAQ: Entry[] = [
  { keys: ["x402", "402", "what is paywave", "pay per request", "pay-per-request"], answer: "Paywave is a pay-per-request API marketplace built on x402. A buyer calls an API, the server answers HTTP 402 with a price, the buyer pays test USDC, and the call is repeated and succeeds. Every paid call gets a receipt and is written to a tamper-evident ledger." },
  { keys: ["pay now", "how do i pay", "buyer", "buy ", "metamask", "connect wallet"], answer: "To pay as a buyer: open Pay, choose MetaMask or the Automatic test wallet, enter a receiver address and an amount, and press Pay Now. With MetaMask, switch to the network shown on the Dashboard and approve the transaction. When the chain confirms it you get a transaction hash, and the payment appears under Receipts & Proof." },
  { keys: ["seller", "provider", "publish", "sell ", "list my api", "earn"], answer: "To sell as a provider: open Provider, create an account (password of 10 or more characters with letters and digits), add your API URL, name and price, and publish it. Buyers find it in the Marketplace. Your earnings show on the Dashboard once payments settle." },
  { keys: ["receipt", "verify", "commitment", "nonce", "proof"], answer: "A receipt commitment is SHA-256 of the nonce bytes followed by the exact response body. On the Dashboard, open Verify a Receipt, paste the commitment, nonce and body, and press Verify. If any of them was changed it says Does not match. On Receipts & Proof, Verify on chain asks the blockchain again about a payment." },
  { keys: ["pending", "failed", "not paid", "stuck", "confirm"], answer: "Pending means the transaction was sent but the chain has not confirmed it yet; it is not counted as paid until it confirms, and it is settled automatically later. Not paid means the transfer was rejected, for example not enough funds, and no money moved. Check the status and hash on Receipts & Proof and press Verify on chain." },
  { keys: ["refund"], answer: "A refund is a new transfer from the seller back to the payer. The payer opens a refund request on Disputes & refunds for a payment that is in a sealed ledger block, signing with the wallet that paid. After approval the seller wallet sends the amount back and the payer balance is checked." },
  { keys: ["dispute", "complain", "wrong data", "did not work"], answer: "If a paid call did not work, open Disputes & refunds within 30 days, enter the ledger entry number and describe the problem, then sign with the wallet that paid. This costs no gas. The provider can respond once and an admin approves or rejects." },
  { keys: ["network", "chain", "hardhat", "base sepolia", "switch", "wrong network"], answer: "The wallet panel on the Dashboard shows which network this server uses (for example Hardhat 31338 locally or Base Sepolia on the hosted site). If MetaMask is on another chain, press the Switch button to change it. Only test tokens are used." },
  { keys: ["earnings", "revenue", "mismatch", "ledger total", "settlement"], answer: "The Earnings check card compares four sources: verified revenue, the audit ledger, the payment log and on-chain transfers. If they differ it shows a note, for example a transfer that is still pending. Settlements lists payments confirmed on chain." },
  { keys: ["ledger", "merkle", "block", "tamper", "blockchain"], answer: "A blockchain is a list of records where each one includes the hash of the previous one, so changing an old record breaks everything after it. Paywave groups paid calls into blocks and builds a Merkle tree for each block, so you can prove one payment is inside a block without revealing the others. Try Security to verify the chain and tamper with a record in the demo." },
  { keys: ["test token", "real money", "mainnet", "testnet", "usdc"], answer: "Paywave uses test tokens only. No real money is involved, and the server refuses real-money chains. Never paste a private key or seed phrase anywhere." },
  { keys: ["sign up", "sign-up", "password", "log in", "login", "too many", "account"], answer: "A provider password needs 10 or more characters with letters and digits. After 5 sign-ups from one address in an hour the server says Too many sign-ups; wait an hour and try again." },
  { keys: ["theme", "dark", "light mode"], answer: "Use the Light mode / Dark mode button at the top of the page. Your choice is remembered in this browser." },
  { keys: ["draw", "picture", "image", "video"], answer: "Drawing pictures and AI chat on any topic need the owner to add a free GROQ_API_KEY or GEMINI_API_KEY on the server. Video generation is not available." },
];

export const BASIC_NOTE = "Basic mode: I can answer Paywave questions only. For any topic, longer answers and drawings, the server owner must add a free GROQ_API_KEY or GEMINI_API_KEY (see docs/ASSISTANT.md).";

export function basicAnswer(question: string): string {
  const q = " " + question.toLowerCase() + " ";
  let best: Entry | null = null, bestScore = 0;
  for (const e of FAQ) { const s = e.keys.reduce((n, k) => n + (q.includes(k) ? 1 : 0), 0); if (s > bestScore) { best = e; bestScore = s; } }
  return best ? best.answer : "I can help with paying as a buyer, selling as a provider, receipts and proof, pending or failed payments, disputes and refunds, networks and wallets, and how the ledger works. Please ask about one of these. " + BASIC_NOTE;
}
