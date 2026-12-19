// Narrated demo for the teacher: several nodes, a mempool, Proof of Work and Proof of Stake, every node checking everything itself.
//   npm run minichain
import { makeNetwork, signTx, expectedProposer } from "./src/minichain.ts";

const line = (s = "") => console.log(s);
const short = (h: string) => h.slice(0, 10);
const bal = (n: any, a: string) => n.state.balances.get(a) ?? 0;

line("=== 1. PROOF OF WORK: 5 nodes, nobody trusts anybody ===");
{
  const { net, users } = makeNetwork({ mode: "pow", nodes: 5, users: 2, difficulty: 4 });
  const [alice, bob] = users;
  line("Alice sends 100 to Bob. She tells only node3.");
  net.nodes[3].receiveTx(signTx(alice, { to: bob.address, amount: 100, nonce: 1 }));
  line("Mempool sizes now: " + net.nodes.map((n) => `${n.id}=${n.mempool.size}`).join("  ") + "   (the transaction was passed on, and every node checked it first)");
  line("node2 mines: it tries nonces until the block hash starts with 0000 ...");
  const t0 = Date.now(); const b = net.nodes[2].mine()!;
  line(`found block ${b.height}: hash ${short(b.hash)}... after ${b.nonce + 1} tries (${Date.now() - t0} ms). Every other node re-checked the work, the signatures and the balances.`);
  line("Same head on all nodes: " + net.agree() + ". Bob has " + net.nodes.map((n) => bal(n, bob.address)).join(", ") + " on the 5 nodes.");
  line("\nA cheater (node4) builds a block that pays Bob 5000 from Alice's 900, with real Proof of Work:");
  const evil = net.nodes[4] as any; const stolen = signTx(alice, { to: bob.address, amount: 5000, nonce: 2 }); evil.pick = () => [stolen];
  const cheat = evil.mine()!;
  for (const n of net.nodes.slice(0, 4)) n.acceptBlock(JSON.parse(JSON.stringify(cheat)));
  line("node0 says: " + net.nodes[0].rejected.at(-1));
  line("Honest nodes stayed at height " + net.nodes[0].head.height + ".");
}

line("\n=== 2. A SPLIT NETWORK (fork) ===");
{
  const { net, users } = makeNetwork({ mode: "pow", nodes: 5, users: 2, difficulty: 3 });
  net.partition(["node0", "node1"], ["node2", "node3", "node4"]);
  net.nodes[0].mine(); net.nodes[2].mine(); net.nodes[3].mine();
  line(`Cable cut. Left side head height ${net.nodes[0].head.height}, right side ${net.nodes[2].head.height}.`);
  net.heal();
  line(`Cable fixed. All nodes agree: ${net.agree()}, all at height ${net.nodes[0].head.height}: the heavier (longer) chain won.`);
  void users;
}

line("\n=== 3. PROOF OF STAKE: 4 validators, stakes 40/20/20/20 ===");
{
  const { net, users, genesis } = makeNetwork({ mode: "pos", nodes: 4, users: 2, stakes: [40, 20, 20, 20] });
  net.nodes[0].receiveTx(signTx(users[0], { to: users[1].address, amount: 50, nonce: 1 }));
  for (let h = 1; h <= 3; h++) {
    const prop = expectedProposer(genesis, net.nodes[0].head.hash, h, 0);
    const who = net.nodes.find((n) => n.address === prop)!;
    const b = who.propose()!;
    line(`height ${h}: every node computed the proposer = ${who.id}. It built the block, the other validators checked it and signed (${b.votes.length}/4 signatures).`);
  }
  line("All nodes agree: " + net.agree());
  net.partition(["node0", "node1"], ["node2", "node3"]);
  for (let r = 0; r < 4; r++) net.nodes.forEach((n) => n.propose(50, r));
  line(`Network cut into two halves: each has only 50% of the stake (less than 2/3), so NO new block is made: height stays ${net.nodes[0].head.height}. Safety before progress.`);
}

line("\n=== 4. A PAYWAVE LEDGER BLOCK ROOT ON THE NETWORK ===");
{
  const { net, users } = makeNetwork({ mode: "pow", nodes: 4, users: 1, difficulty: 3 });
  const root = "9f".repeat(32);
  net.nodes[1].receiveTx(signTx(users[0], { to: "ledger", amount: 0, nonce: 1, kind: "anchor", data: `ledger-block-7:${root}` }));
  net.nodes[0].mine();
  line("All 4 nodes now store: " + net.nodes.map((n) => n.state.anchors[0]?.data.slice(0, 20) + "...").join(" | "));
}
line("\nThis is a teaching simulation in one process. A real public EVM network (Base Sepolia) and witness nodes: see docs/DECENTRALIZED-NODES.md.");
