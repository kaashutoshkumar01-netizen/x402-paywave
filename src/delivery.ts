// Cryptographic delivery receipts. Only hashes and metadata are recorded, never the user's data.
import fs from "node:fs";
import { createHash, generateKeyPairSync, sign, verify, createPublicKey, createPrivateKey, randomUUID, type KeyObject } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
// Stable JSON: keys sorted, so the same data always hashes the same.
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

export type StepRecord = { id: string; service: string; provider: string; requestHash: string; responseHash: string | null; priceMicro: number; status: "ok" | "failed" | "blocked" | "skipped"; reason?: string; ms: number };
export type ReceiptBody = { version: 1; taskId: string; intentHash: string; steps: StepRecord[]; totalMicro: number; paymentTx: string | null; escrowId?: string | null; issuedAt: string; verificationLevel: number };
export type SignedReceipt = { body: ReceiptBody; signature: string; keyId: string; algorithm: "ed25519" };

export type Signer = { publicKeyPem: string; keyId: string; ephemeral: boolean; source: "env" | "file" | "ephemeral"; sign: (body: ReceiptBody) => SignedReceipt };

// Key order: DELIVERY_SIGNING_KEY (base64 of a PKCS#8 PEM ed25519 key, a DEDICATED key, never a wallet key) -> a key file kept next to the server
// (created on first start, so receipts still verify after a restart) -> in production the key is REQUIRED and the server refuses to start without it.
export function makeSigner(env: Record<string, string | undefined> = process.env, opts: { keyFile?: string; production?: boolean } = {}): Signer {
  let priv: KeyObject, ephemeral = false, source: Signer["source"] = "env";
  if (env.DELIVERY_SIGNING_KEY) priv = createPrivateKey(Buffer.from(env.DELIVERY_SIGNING_KEY, "base64").toString("utf8"));
  else if (opts.production) throw new Error("DELIVERY_SIGNING_KEY is required in production (a dedicated ed25519 key). See .env.example for the one-line generator.");
  else if (opts.keyFile) {
    source = "file";
    if (fs.existsSync(opts.keyFile)) priv = createPrivateKey(fs.readFileSync(opts.keyFile, "utf8"));
    else { priv = generateKeyPairSync("ed25519").privateKey; fs.writeFileSync(opts.keyFile, priv.export({ type: "pkcs8", format: "pem" }).toString(), { mode: 0o600 }); }
  } else { priv = generateKeyPairSync("ed25519").privateKey; ephemeral = true; source = "ephemeral"; }
  const publicKeyPem = createPublicKey(priv).export({ type: "spki", format: "pem" }).toString();
  const keyId = sha256(publicKeyPem).slice(0, 16);
  return { publicKeyPem, keyId, ephemeral, source, sign: (body) => ({ body, signature: sign(null, Buffer.from(canonical(body)), priv).toString("base64"), keyId, algorithm: "ed25519" }) };
}
export function verifyReceipt(r: SignedReceipt, publicKeyPem: string): boolean {
  try { return verify(null, Buffer.from(canonical(r.body)), createPublicKey(publicKeyPem), Buffer.from(r.signature, "base64")); } catch { return false; }
}
export const newTaskId = () => randomUUID();
// The bytes32 an escrow contract stores for this receipt (TaskEscrow.confirmDelivery): sha256 of the canonical receipt body.
export const receiptDigest = (r: SignedReceipt) => `0x${sha256(canonical(r.body))}` as const;
