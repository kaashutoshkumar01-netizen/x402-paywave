// Buyer side for Solana: builds the x402 "exact" SVM scheme from a Solana secret key.
// Follows the x402 buyer docs (@x402/svm/exact/client + @solana/kit). Needs: npm i @x402/svm @solana/kit
// Not run by the author (npm is blocked where this was built); the key handling in base58.ts IS tested.
import { base58Decode, solanaAddressOf } from "./base58.ts";

export async function loadSolanaScheme(secretKeyBase58: string): Promise<{ address: string; network: string; client: unknown }> {
  const address = solanaAddressOf(secretKeyBase58); // fails early on a malformed key
  let kit: any, svm: any;
  try {
    kit = await import("@solana/kit" as string);
    svm = await import("@x402/svm/exact/client" as string);
  } catch { throw new Error("Solana payments need: npm i @x402/svm @solana/kit"); }
  const signer = await kit.createKeyPairSignerFromBytes(base58Decode(secretKeyBase58));
  return { address, network: "solana:*", client: new svm.ExactSvmScheme(signer) };
}
