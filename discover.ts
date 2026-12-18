// `npm run discover` - find paid services in the x402 Bazaar (docs.x402.org/extensions/bazaar).
// Code follows the buyer quickstart, step "Discover Available Services". Needs internet.
// Usage: npx tsx discover.ts [maxPriceUsd]   (default 0.10)
const maxUsd = Number(process.argv[2] ?? 0.1);
const url = process.env.BAZAAR_URL ?? "https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources";

const res = await fetch(url);
if (!res.ok) { console.error(`Discovery failed: HTTP ${res.status}`); process.exit(1); }
const data = (await res.json()) as { items?: any[] };
const items = data.items ?? [];

// amount is in the token's smallest unit; USDC has 6 decimals.
const cheap = items.filter((it) => (it.accepts ?? []).some((a: any) => Number(a.amount) < maxUsd * 1e6));
console.log(`${items.length} services listed, ${cheap.length} under $${maxUsd}\n`);
for (const it of cheap.slice(0, 15)) {
  const a = it.accepts[0];
  console.log(`${it.type ?? "http"}  $${(Number(a.amount) / 1e6).toFixed(4)}  ${a.network}  ${it.resource}`);
}
