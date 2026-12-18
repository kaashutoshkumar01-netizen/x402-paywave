// Hash commitments for receipts (idea from the textbook, section 9.1: secure timestamping).
// commitment = SHA-256(nonce || body). Publishing only the commitment on-chain proves later
// that exactly this response existed at that time, without revealing it. Pure, no dependencies.
import { createHash, randomBytes } from "node:crypto";

export type Commitment = { commitment: `0x${string}`; nonce: string };

function digest(nonceHex: string, body: string): string {
  return createHash("sha256").update(Buffer.from(nonceHex, "hex")).update(body, "utf8").digest("hex");
}

export function makeCommitment(body: string, nonceHex: string = randomBytes(32).toString("hex")): Commitment {
  return { commitment: `0x${digest(nonceHex, body)}`, nonce: nonceHex };
}

export function verifyCommitment(commitment: string, nonceHex: string, body: string): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(nonceHex)) return false;
  return commitment.toLowerCase() === `0x${digest(nonceHex, body)}`;
}
