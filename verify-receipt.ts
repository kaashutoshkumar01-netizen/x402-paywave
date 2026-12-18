// Check a receipt: does this response body match the commitment (and nonce) you were given?
// Usage: node verify-receipt.ts <commitment> <nonce> <body-file>
//        (or: npx tsx verify-receipt.ts ...). Then compare the commitment with the one on-chain
//        in ReceiptLog (ReceiptRecorded event on the block explorer).
import fs from "node:fs";
import { verifyCommitment } from "./src/commit.ts";

const [commitment, nonce, file] = process.argv.slice(2);
if (!commitment || !nonce || !file) {
  console.log("Usage: node verify-receipt.ts <commitment> <nonce> <body-file>");
  process.exit(2);
}
const body = fs.readFileSync(file, "utf8");
const ok = verifyCommitment(commitment, nonce, body);
console.log(ok ? "MATCH: this body is what the commitment was made for." : "NO MATCH: body, nonce or commitment differs.");
process.exit(ok ? 0 : 1);
