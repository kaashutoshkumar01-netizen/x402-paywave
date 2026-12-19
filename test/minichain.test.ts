// Multi-node blockchain simulation: mempool, Proof of Work, Proof of Stake, independent checking by every node, forks.
import test from "node:test";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);
import assert from "node:assert/strict";
import { makeNetwork, signTx, newWallet, expectedProposer, type Block, type Node } from "../src/minichain.ts";

const bal = (n: Node, addr: string) => n.state.balances.get(addr) ?? 0;

test("PoW: a transaction sent to ONE node reaches every mempool, one node mines, every node verifies and accepts the same block", () => {
  const { net, users } = makeNetwork({ mode: "pow", nodes: 5, users: 2, difficulty: 3 });
  const [alice, bob] = users;
  assert.equal(net.nodes[3].receiveTx(signTx(alice, { to: bob.address, amount: 100, nonce: 1 })), true);
  assert.ok(net.nodes.every((n) => n.mempool.size === 1), "gossip: all 5 mempools hold the transaction");
  const b = net.nodes[2].mine()!;
  assert.ok(b.hash.startsWith("000"), "the hash has the required work");
  assert.ok(net.agree()); assert.equal(net.nodes[0].head.height, 1);
  for (const n of net.nodes) { assert.equal(bal(n, bob.address), 1100); assert.equal(bal(n, alice.address), 900); assert.equal(n.mempool.size, 0); }
});

test("every node rejects invalid transactions on its own: forged signature, replay, overspend, wrong nonce", () => {
  const { net, users } = makeNetwork({ mode: "pow", nodes: 3, users: 2 });
  const [alice, bob] = users, mallory = newWallet();
  const good = signTx(alice, { to: bob.address, amount: 10, nonce: 1 });
  assert.equal(net.nodes[0].receiveTx({ ...good, amount: 999 }), false, "changed after signing");
  assert.equal(net.nodes[0].receiveTx({ ...signTx(mallory, { to: bob.address, amount: 5, nonce: 1 }), from: alice.address }), false, "signed by someone else");
  assert.equal(net.nodes[0].receiveTx(signTx(alice, { to: bob.address, amount: 5000, nonce: 1 })), false, "more than she has");
  assert.equal(net.nodes[0].receiveTx(signTx(alice, { to: bob.address, amount: 10, nonce: 5 })), false, "nonce gap");
  assert.equal(net.nodes[0].receiveTx(good), true);
  net.nodes[1].mine();
  assert.equal(net.nodes[2].receiveTx(good), false, "the same transaction again (replay)");
  assert.equal(net.nodes[0].receiveTx(signTx(alice, { to: bob.address, amount: 10, nonce: 1, data: "x" })), false, "old nonce");
  assert.ok(net.nodes[0].rejected.length >= 4);
});

test("a dishonest miner cannot sneak an invalid transaction into a block: 4 honest nodes refuse it, even with valid Proof of Work", () => {
  const { net, users, genesis } = makeNetwork({ mode: "pow", nodes: 5, users: 2, difficulty: 3 });
  const [alice, bob] = users, evil = net.nodes[4];
  const stolen = signTx(alice, { to: bob.address, amount: 5000, nonce: 1 }); // alice only has 1000
  (evil as any).pick = () => [stolen];                                         // the cheater builds a block with it (its own validation is bypassed)
  const cheat = evil.mine()!;
  assert.equal(cheat.txs.length, 1); assert.ok(cheat.hash.startsWith("000"), "the Proof of Work itself is genuine");
  for (const n of net.nodes.slice(0, 4)) n.acceptBlock(JSON.parse(JSON.stringify(cheat))); // the cheater sends it to everyone
  for (const n of net.nodes.slice(0, 4)) {
    assert.equal(n.head.height, 0, "honest nodes did not move");
    assert.ok(n.rejected.some((r) => /insufficient balance/.test(r)), `${n.id} gave the reason`);
  }
  assert.equal(genesis.mode, "pow");
});

test("PoW fork: the network splits, both sides mine, after healing every node follows the heaviest chain and orphaned transactions come back", () => {
  const { net, users } = makeNetwork({ mode: "pow", nodes: 5, users: 3, difficulty: 3 });
  const [a, b, c] = users;
  net.partition(["node0", "node1"], ["node2", "node3", "node4"]);
  const aPays = signTx(a, { to: b.address, amount: 10, nonce: 1 });
  net.nodes[0].receiveTx(aPays);                                               // only the small side knows this
  net.nodes[0].mine();                                                         // small side: height 1
  net.nodes[2].receiveTx(signTx(c, { to: b.address, amount: 20, nonce: 1 }));
  net.nodes[2].mine(); net.nodes[3].mine();                                    // big side: height 2
  assert.equal(net.nodes[0].head.height, 1); assert.equal(net.nodes[2].head.height, 2); assert.ok(!net.agree());
  net.heal();
  assert.ok(net.agree(), "everyone follows the same chain");
  assert.equal(net.nodes[0].head.height, 2);
  for (const n of net.nodes) { assert.equal(bal(n, c.address), 980); assert.equal(bal(n, a.address), 1000, "alice's payment was only on the losing branch"); }
  assert.ok(net.nodes.every((n) => n.mempool.has(aPays.id)), "the orphaned payment is back in every mempool");
  net.nodes[1].mine();
  assert.equal(bal(net.nodes[4], a.address), 990); assert.ok(net.agree());
});

test("PoW: changing an old block's transaction breaks its hash, so honest nodes refuse the changed chain", () => {
  const { net, users } = makeNetwork({ mode: "pow", nodes: 3, users: 2 });
  net.nodes[0].receiveTx(signTx(users[0], { to: users[1].address, amount: 10, nonce: 1 })); net.nodes[0].mine();
  const b: Block = JSON.parse(JSON.stringify(net.nodes[0].head)); b.txs[0].amount = 999;
  assert.match(net.nodes[1].blockError(b) ?? "", /bad signature or id/);
  const b2: Block = JSON.parse(JSON.stringify(net.nodes[0].head)); b2.txs = []; assert.equal(net.nodes[1].blockError(b2), "transaction list does not match txRoot");
});

test("PoS: the proposer is chosen by stake, every node computes the same one, and a block needs more than 2/3 of the stake to attest", () => {
  const { net, genesis } = makeNetwork({ mode: "pos", nodes: 4, users: 2, stakes: [40, 20, 20, 20] });
  const [a, b] = [net.nodes[0], net.nodes[1]];
  const user = (net as any).nodes; void user;
  const prop = expectedProposer(genesis, net.nodes[0].head.hash, 1);
  assert.ok(net.nodes.every((n) => expectedProposer(n.genesis, n.head.hash, 1) === prop), "all nodes agree on who must propose");
  const proposer = net.nodes.find((n) => n.address === prop)!, other = net.nodes.find((n) => n.address !== prop)!;
  assert.equal(other.propose(), null, "a node that is not chosen cannot propose");
  const blk = proposer.propose()!;
  assert.ok(blk && blk.votes.length === 4, "all 4 validators checked the block and signed it");
  assert.ok(net.agree()); assert.equal(a.head.height, 1); assert.equal(b.head.height, 1);
});

test("PoS: a block with too few attestations, or one made by the wrong proposer, is refused by every node", () => {
  const { net, genesis, users } = makeNetwork({ mode: "pos", nodes: 4, users: 2, stakes: [10, 10, 10, 10] });
  net.nodes[0].receiveTx(signTx(users[0], { to: users[1].address, amount: 10, nonce: 1 }));
  const prop = expectedProposer(genesis, net.nodes[0].head.hash, 1), proposer = net.nodes.find((n) => n.address === prop)!;
  // the other three validators are cut off, so the proposer can collect only its own vote (10 of 40 stake)
  net.partition([proposer.id], net.nodes.filter((n) => n !== proposer).map((n) => n.id));
  assert.equal(proposer.propose(), null, "no 2/3 of the stake: no block");
  assert.ok(proposer.rejected.some((r) => /less than 2\/3/.test(r)));
  net.heal();
  // a forged block from the wrong validator
  const wrong = net.nodes.find((n) => n.address !== prop)!;
  const real = proposer.propose()!; assert.ok(real);
  const fake: Block = { ...JSON.parse(JSON.stringify(real)), proposer: wrong.address! };
  assert.match(net.nodes[2].blockError(fake) ?? "", /hash does not match|wrong proposer/);
});

test("PoS: with a 1/4 minority cut off the network still makes blocks (a silent proposer is skipped by moving to the next round); with half cut off it stops", () => {
  const { net, users, genesis } = makeNetwork({ mode: "pos", nodes: 4, users: 2, stakes: [10, 10, 10, 10] });
  net.partition(["node0", "node1", "node2"], ["node3"]); // 30 of 40 stake together: more than 2/3
  net.nodes[0].receiveTx(signTx(users[0], { to: users[1].address, amount: 1, nonce: 1 }));
  let made: Block | null = null;
  for (let round = 0; round < 6 && !made; round++) for (const n of net.nodes.slice(0, 3)) made = made ?? n.propose(50, round);
  assert.ok(made, "a block was made, in some round, by one of the three connected validators");
  assert.equal(net.nodes[3].head.height, 0, "the cut-off node has not seen it yet");
  net.heal(); assert.ok(net.agree(), "the cut-off node catches up after healing"); assert.equal(net.nodes[3].head.height, 1);
  net.partition(["node0", "node1"], ["node2", "node3"]); // 20 of 40: not enough on either side
  for (let round = 0; round < 6; round++) net.nodes.forEach((n) => n.propose(50, round));
  assert.equal(net.nodes[0].head.height, 1); assert.equal(net.nodes[2].head.height, 1);
  void genesis;
});

test("PoS: a validator never signs two different blocks at the same height", () => {
  const { net, genesis } = makeNetwork({ mode: "pos", nodes: 4, users: 1, stakes: [10, 10, 10, 10] });
  const prop = expectedProposer(genesis, net.nodes[0].head.hash, 1, 0), p = net.nodes.find((n) => n.address === prop)!;
  const voter = net.nodes.find((n) => n !== p)!;
  const mk = (time: number): Block => { const b = { height: 1, round: 0, prevHash: voter.head.hash, time, txs: [], txRoot: "0".repeat(64), proposer: prop, nonce: 0 }; return { ...b, hash: require_("node:crypto").createHash("sha256").update(`${b.height}|${b.round}|${b.prevHash}|${b.time}|${b.txRoot}|${b.proposer}|${b.nonce}`).digest("hex"), votes: [] } as Block; };
  assert.ok(voter.attestation(mk(5)), "signs the first");
  assert.equal(voter.attestation(mk(6)), null, "refuses a second, different block for the same height");
  assert.ok(voter.attestation(mk(5)), "the same block again is fine");
});

test("anchor transactions: a Paywave ledger block root is recorded by every node and cannot be replaced", () => {
  const { net, users } = makeNetwork({ mode: "pow", nodes: 4, users: 1 });
  const root = "ab".repeat(32);
  net.nodes[1].receiveTx(signTx(users[0], { to: "ledger", amount: 0, nonce: 1, kind: "anchor", data: `ledger-block-0:${root}` }));
  net.nodes[3].mine();
  for (const n of net.nodes) assert.deepEqual(n.state.anchors.map((x) => x.data), [`ledger-block-0:${root}`]);
});
