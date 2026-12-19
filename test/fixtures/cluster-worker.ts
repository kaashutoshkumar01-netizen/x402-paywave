// One "server" for test/cluster.test.ts: a separate OS process that adds ledger entries to the shared database.
import { Cluster, SyncedDoc } from "../../src/cluster.ts";
import { Ledger } from "../../src/ledger.ts";
import { PgStore } from "../../src/store.ts";
import { psqlDb } from "../psql-db.ts";
const [key, name, count] = process.argv.slice(2);
const c = new Cluster(psqlDb, { nodeId: name }); await c.init();
const live = new Ledger();
const doc = new SyncedDoc(c, new PgStore(psqlDb), key, live, (l, raw) => l.adopt(raw), (l) => l.dump());
const ids: number[] = [];
for (let i = 0; i < Number(count); i++) {
  ids.push(await doc.mutate((l) => { const e = l.add({ time: new Date().toISOString(), route: "/v1/x", priceMicro: 1000, buyer: "0x" + "1".repeat(40), commitment: "c".repeat(64), tier: name }); if (l.pending.length >= 5) l.seal(new Date().toISOString()); return e.id; }));
}
console.log(JSON.stringify(ids));
