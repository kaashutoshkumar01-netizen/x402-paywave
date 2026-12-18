import test from "node:test";
import assert from "node:assert/strict";
import { EXTRA_EVM, resolveExtraEvm, rpcFor, readTokenDomain, facilitatorSupports, tokenFor } from "../src/evm-networks.ts";
import { txUrl, addressUrl } from "../src/networks.ts";

test("table: unique ids, valid addresses, explorer links per chain", () => {
  const all = Object.values(EXTRA_EVM);
  assert.ok(all.length >= 10); assert.equal(new Set(all.map((x) => x.usdc.toLowerCase())).size, all.length);
  for (const n of all) { assert.match(n.usdc, /^0x[0-9a-fA-F]{40}$/); assert.equal(n.id, `eip155:${n.chainId}`); assert.match(n.explorer, /^https:\/\//); }
  const h = "0x" + "ab".repeat(32);
  assert.equal(txUrl("eip155:137", h), `https://polygonscan.com/tx/${h}`);
  assert.equal(addressUrl("eip155:42161", "0x" + "1".repeat(40)), "https://arbiscan.io/address/0x" + "1".repeat(40));
});
test("resolveExtraEvm: off by default, unknown refused, mainnets gated", () => {
  assert.deepEqual(resolveExtraEvm({}), []);
  assert.throws(() => resolveExtraEvm({ EXTRA_NETWORKS: "eip155:999" }), /unknown network/);
  assert.equal(resolveExtraEvm({ EXTRA_NETWORKS: "eip155:80002, eip155:421614" }).length, 2); // testnets need nothing extra
  assert.throws(() => resolveExtraEvm({ EXTRA_NETWORKS: "eip155:137" }), /CONFIRM_MAINNET/);
  assert.throws(() => resolveExtraEvm({ EXTRA_NETWORKS: "eip155:137", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://x402.org/facilitator" }), /production facilitator/);
  assert.equal(resolveExtraEvm({ EXTRA_NETWORKS: "eip155:137,eip155:137", CONFIRM_MAINNET: "yes", FACILITATOR_URL: "https://f.example.com" }).length, 1); // de-duplicated
  assert.equal(resolveExtraEvm({ EXTRA_NETWORKS: "eip155:84532", NETWORK: "eip155:84532" }).length, 0); // the main network is not repeated
  assert.equal(rpcFor(EXTRA_EVM["eip155:137"], { RPC_URL_137: "https://my.rpc" }), "https://my.rpc");
  assert.equal(rpcFor(EXTRA_EVM["eip155:137"], {}), EXTRA_EVM["eip155:137"].rpcDefault);
});
const strHex = (s: string) => "0x" + "20".padStart(64, "0") + s.length.toString(16).padStart(64, "0") + Buffer.from(s).toString("hex").padEnd(64, "0");
test("readTokenDomain reads name/version/decimals and refuses wrong tokens", async () => {
  const rpc = (name: string, ver: string | null, dec: number) => async (_m: string, p: any[]) => {
    const d = p[0].data; if (d === "0x06fdde03") return strHex(name); if (d === "0x54fd4d50") { if (ver === null) throw new Error("revert"); return strHex(ver); } return "0x" + dec.toString(16).padStart(64, "0");
  };
  assert.deepEqual(await readTokenDomain(rpc("USD Coin", "2", 6), "0x1"), { name: "USD Coin", version: "2", decimals: 6 });
  assert.equal((await readTokenDomain(rpc("USDC", null, 6), "0x1")).version, "2"); // version() missing -> "2"
  await assert.rejects(readTokenDomain(rpc("X", "1", 18), "0x1"), /decimals/);
  await assert.rejects(readTokenDomain(rpc("", "1", 6), "0x1"), /wrong address/);
});
test("facilitatorSupports lists which networks the facilitator can settle", async () => {
  const f = (async () => new Response(JSON.stringify({ kinds: [{ scheme: "exact", network: "eip155:84532" }, { scheme: "exact", network: "eip155:137" }, { scheme: "upto", network: "eip155:42161" }] }))) as unknown as typeof fetch;
  assert.deepEqual(await facilitatorSupports("https://f.example.com/", ["eip155:84532", "eip155:137", "eip155:42161"], f), { supported: ["eip155:84532", "eip155:137"], missing: ["eip155:42161"] });
  await assert.rejects(facilitatorSupports("https://f.example.com", ["x"], (async () => new Response("", { status: 500 })) as unknown as typeof fetch), /HTTP 500/);
});
test("tokenFor picks the right token per network", () => {
  const base = { id: "eip155:84532", usdc: "0xBASE" };
  assert.equal(tokenFor("eip155:84532", base), "0xBASE"); assert.equal(tokenFor("eip155:137", base), EXTRA_EVM["eip155:137"].usdc);
  assert.equal(tokenFor("solana:abc", base, "MINT"), "MINT"); assert.equal(tokenFor("eip155:5", base), null);
});
