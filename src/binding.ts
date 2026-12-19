// Delivery binding: one signed statement that ties together WHO paid, WHAT they asked for, WHAT they got and HOW MUCH they paid.
// Why: x402 settles a payment for a resource URL, but nothing in the protocol lets the buyer prove, later, that the response they
// received is the one that was paid for (a server can answer a paid request with another resource, or with nothing). The server signs this
// statement with its dedicated ed25519 delivery key and sends it in the X-Paywave-Binding header. The buyer checks it locally.
//   requestHash  = sha256 of the method + path + sorted query the buyer asked for (detects cross-resource substitution)
//   bodyHash     = sha256 of the exact response body (detects tampering and substitution)
//   commitment   = the same value that goes into the Merkle audit ledger entry and, optionally, on-chain (ties this to the ledger)
//   paymentRef   = sha256 of the signed payment the buyer sent (ties it to ONE payment, so it cannot be reused for another)
// It is NOT an on-chain proof by itself and it cannot force a dishonest server to deliver: it gives the buyer signed evidence for a
// dispute and makes silent substitution detectable. Pure and unit-tested.
import { canonical, sha256, verifyReceipt, type Signer, type SignedReceipt } from "./delivery.ts";

export type Binding = {
  kind: "paywave-binding"; v: 1; buyer: string; method: string; route: string; requestHash: string; bodyHash: string;
  commitment: string; amountMicro: number; paymentRef: string; network: string; apiId: string | null; issuedAt: string;
};
export type SignedBinding = { body: Binding; signature: string; keyId: string; algorithm: "ed25519" };

/** Same on both sides: method + path + query pairs sorted, so the order of query parameters does not matter. */
export function requestHashOf(method: string, pathAndQuery: string): string {
  const u = new URL(pathAndQuery, "http://x");
  const q = [...u.searchParams.entries()].sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  return sha256(canonical({ method: method.toUpperCase(), path: u.pathname, query: q }));
}

export function makeBinding(signer: Pick<Signer, "sign">, i: { buyer: string; method: string; pathAndQuery: string; route: string; body: string; commitment: string; amountMicro: number; paymentSignature: string; network: string; apiId?: string | null; now?: Date }): SignedBinding {
  const body: Binding = {
    kind: "paywave-binding", v: 1, buyer: i.buyer.toLowerCase(), method: i.method.toUpperCase(), route: i.route,
    requestHash: requestHashOf(i.method, i.pathAndQuery), bodyHash: sha256(i.body), commitment: i.commitment, amountMicro: i.amountMicro,
    paymentRef: sha256(i.paymentSignature), network: i.network, apiId: i.apiId ?? null, issuedAt: (i.now ?? new Date()).toISOString(),
  };
  const r = signer.sign(body as any) as SignedReceipt;
  return { body, signature: r.signature, keyId: r.keyId, algorithm: "ed25519" };
}

export const encodeBinding = (b: SignedBinding) => Buffer.from(JSON.stringify(b), "utf8").toString("base64url");
export function decodeBinding(s: string | null | undefined): SignedBinding | null {
  if (!s || s.length > 4096) return null;
  try {
    const j = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    return j?.body?.kind === "paywave-binding" && typeof j.signature === "string" && typeof j.keyId === "string" ? (j as SignedBinding) : null;
  } catch { return null; }
}

export type BindingCheck = { ok: boolean; checks: { name: string; ok: boolean; detail: string }[] };
/** The buyer's local check. `expect` is what the buyer itself knows: what it asked for, what it received, who it is, what it agreed to pay. */
export function verifyBinding(sb: SignedBinding | null, publicKeyPem: string, expect: { method: string; pathAndQuery: string; body: string; buyer?: string; maxAmountMicro?: number; maxAgeSec?: number; now?: Date; paymentSignature?: string; commitment?: string }): BindingCheck {
  const checks: BindingCheck["checks"] = []; const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  if (!sb) { add("Binding present", false, "no valid X-Paywave-Binding header"); return { ok: false, checks }; }
  add("Binding present", true, "header decoded");
  const signedOk = verifyReceipt(sb as unknown as SignedReceipt, publicKeyPem) && sb.body.kind === "paywave-binding" && sb.body.v === 1;
  add("Signature", signedOk, signedOk ? "signed by the server's delivery key" : "signature does not match this public key");
  if (!signedOk) return { ok: false, checks };
  const b = sb.body;
  add("Same request", b.requestHash === requestHashOf(expect.method, expect.pathAndQuery), b.requestHash === requestHashOf(expect.method, expect.pathAndQuery) ? "the answer was bound to the request you made" : "the server bound this answer to a DIFFERENT request (substitution)");
  const bodyOk = b.bodyHash === sha256(expect.body);
  add("Same response", bodyOk, bodyOk ? "the body you received is the one that was signed" : "the body you received differs from the signed one");
  if (expect.buyer) add("Same payer", b.buyer === expect.buyer.toLowerCase(), b.buyer === expect.buyer.toLowerCase() ? "your wallet" : "the binding names another wallet");
  if (expect.maxAmountMicro !== undefined) add("Amount", b.amountMicro <= expect.maxAmountMicro, `${b.amountMicro} micro-USDC (you allowed ${expect.maxAmountMicro})`);
  if (expect.paymentSignature) add("Same payment", b.paymentRef === sha256(expect.paymentSignature), b.paymentRef === sha256(expect.paymentSignature) ? "bound to your payment" : "bound to a different payment");
  if (expect.commitment) add("Ledger link", b.commitment === expect.commitment, b.commitment === expect.commitment ? "same commitment as the audit-ledger entry" : "commitment differs from the ledger entry");
  if (expect.maxAgeSec !== undefined) { const age = ((expect.now ?? new Date()).getTime() - Date.parse(b.issuedAt)) / 1000; add("Fresh", age >= -60 && age <= expect.maxAgeSec, `issued ${Math.round(age)} s ago`); }
  return { ok: checks.every((c) => c.ok), checks };
}
