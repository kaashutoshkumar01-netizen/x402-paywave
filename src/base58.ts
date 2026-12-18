// Base58 (Bitcoin alphabet, as used by Solana) and a throwaway Solana keypair, using only node:crypto.
import crypto from "node:crypto";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = "1" + out; else break; }
  return out;
}
export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) { const i = ALPHABET.indexOf(ch); if (i < 0) throw new Error("invalid base58 character"); n = n * 58n + BigInt(i); }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch === "1") bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}

// Solana secret keys are 64 bytes: the 32-byte ed25519 seed followed by the 32-byte public key. Addresses are base58(publicKey).
export function newSolanaKeypair(): { address: string; secretKey: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { address: base58Encode(pub), secretKey: base58Encode(Buffer.concat([seed, pub])) };
}
// Check that a secret key string is a well-formed Solana key and return its address (no network).
export function solanaAddressOf(secretKey: string): string {
  const b = base58Decode(secretKey);
  if (b.length !== 64) throw new Error("a Solana secret key is 64 bytes (base58)");
  const seed = Buffer.from(b.subarray(0, 32)), pub = Buffer.from(b.subarray(32));
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const derived = crypto.createPublicKey(crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" }).subarray(-32);
  if (!derived.equals(pub)) throw new Error("secret key is inconsistent (public half does not match the seed)");
  return base58Encode(pub);
}
