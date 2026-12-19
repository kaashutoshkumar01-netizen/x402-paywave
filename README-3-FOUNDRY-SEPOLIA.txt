Paywave ZIP 3 - Foundry + Ethereum Sepolia (changes only)

MERGE ORDER: Zip 1 (assistant) -> Zip 2 (multi-server/decentralized) -> this Zip 3.
Unzip over the project folder (same paths). Overwrites: seller.ts, src/assistant.ts, src/networks.ts, package.json, .gitignore,
.env.example, README.md, docs/TESTING.md, facilitator.mjs, contracts/foundry.toml, public/{pay-now-widget,paywave-lib,dashboard}.js.
If you edited seller.ts / package.json / .env.example / README.md yourself after Zip 2, merge by hand (small changes:
grep "customAsset", "foundry", "11155111").

Then:  npm test      (231 tests; the Foundry one is skipped if forge/anvil are not installed)
       npm run foundry:test
       npm run foundry:up                  (anvil 31338 + deploy + .env lines)
       npm run foundry:sepolia-rehearsal   (offline rehearsal of Ethereum Sepolia)
Real Sepolia: docs/ETHEREUM-SEPOLIA.md  (own facilitator: npm run facilitator; x402.org does not support Ethereum Sepolia)

NOT TESTED: real seller.ts / facilitator.mjs start (viem and @x402 not installable in the build sandbox), any payment on the real
Ethereum Sepolia, Etherscan verify, Circle's real USDC behaviour, browser paywall on Sepolia. Test money only. Nothing secret inside.
