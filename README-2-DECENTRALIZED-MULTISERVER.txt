Zip 2 of 2: multi-server + decentralized nodes (merge AFTER zip 1: seller.ts and src/assistant.ts here include the assistant work)
Unzip over your project folder, then:
  npm install
  npm run minichain      # teaching demo: multi-node blockchain, mempool, PoW + PoS
  npm run witness        # a witness node (docs/DECENTRALIZATION.md)
  npm run verify:anchors # check the ledger against the blockchain
Read: docs/MULTI-SERVER.md, docs/DECENTRALIZATION.md, docs/DECENTRALIZED-NODES.md
package.json gets 3 new scripts; if you edited package.json yourself, copy only the "witness", "minichain" and "verify:anchors" lines.
For several servers: same DATABASE_URL and SESSION_SECRET on all of them. No secrets are included.
