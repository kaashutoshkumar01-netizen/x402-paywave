import test from "node:test";
import assert from "node:assert/strict";
import { Invoices, InvoiceError, type Invoice, type Verify } from "../src/invoices.ts";

const TOKEN = "0x" + "a".repeat(40), PAYEE = "0x" + "b".repeat(40), PAYER = "0x" + "c".repeat(40);
const TX = (n: number) => "0x" + n.toString(16).padStart(64, "0");
function setup() {
  let t = Date.parse("2026-12-18T10:00:00Z"); const doc = { invoices: [] as Invoice[] };
  const store = { load: async () => structuredClone(doc), save: async (d: { invoices: Invoice[] }) => { doc.invoices = structuredClone(d.invoices); } };
  const inv = new Invoices(store, { chainId: 84532, token: TOKEN }, () => new Date(t));
  const ok = (amountMicro: number, to = PAYEE): Verify => async (tx) => ({ id: "cp_" + tx.slice(2, 8), amountMicro, sender: PAYER, to, txHash: tx, block: 7 });
  return { inv, advance: (min: number) => { t += min * 60_000; }, ok };
}
const rejects = (p: Promise<unknown>, status: number) => assert.rejects(p, (e: any) => e instanceof InvoiceError && e.status === status);

test("create validates receiver, amount, expiry and cleans the label", async () => {
  const { inv } = setup();
  await rejects(inv.create({ payee: "nope", amountMicro: 5000 }), 400);
  await rejects(inv.create({ payee: "0x" + "0".repeat(40), amountMicro: 5000 }), 400);
  await rejects(inv.create({ payee: TOKEN, amountMicro: 5000 }), 400);
  await rejects(inv.create({ payee: PAYEE, amountMicro: 500 }), 400);
  await rejects(inv.create({ payee: PAYEE, amountMicro: 30000 }), 400);
  await rejects(inv.create({ payee: PAYEE, amountMicro: 5000, ttlMin: 0 }), 400);
  await rejects(inv.create({ payee: PAYEE, amountMicro: 5000, ttlMin: 61 }), 400);
  assert.equal((await inv.create({ payee: PAYEE, amountMicro: 5000, ttlMin: 1 })).status, "open");
  const i = await inv.create({ payee: PAYEE.toUpperCase().replace("0X", "0x"), amountMicro: 5000, label: "  Tea <b>x</b>\n\n for  two " + "z".repeat(100) });
  assert.match(i.id, /^[a-z0-9]{16}$/); assert.equal(i.status, "open"); assert.equal(i.payee, PAYEE);
  assert.ok(!/[<>\n]/.test(i.label) && i.label.length <= 60);
});

test("ids are unique and unknown or malformed ids are not found", async () => {
  const { inv } = setup(); const a = await inv.create({ payee: PAYEE, amountMicro: 5000 }), b = await inv.create({ payee: PAYEE, amountMicro: 5000 });
  assert.notEqual(a.id, b.id); assert.equal(await inv.get("x"), null); assert.equal(await inv.get("a".repeat(16)), null);
});

test("an open invoice turns expired after its time", async () => {
  const { inv, advance } = setup(); const i = await inv.create({ payee: PAYEE, amountMicro: 5000, ttlMin: 10 });
  assert.equal((await inv.get(i.id))!.status, "open"); advance(11); assert.equal((await inv.get(i.id))!.status, "expired");
});

test("claim marks it paid once; the same transaction again is a duplicate, another transaction is refused", async () => {
  const { inv, ok } = setup(); const i = await inv.create({ payee: PAYEE, amountMicro: 5000 });
  const r = await inv.claim(i.id, TX(1), ok(5000)); assert.equal(r.duplicate, false); assert.equal(r.invoice.status, "paid"); assert.equal(r.invoice.paidBy, PAYER); assert.equal(r.invoice.block, 7);
  assert.equal((await inv.claim(i.id, TX(1), ok(5000))).duplicate, true);
  await rejects(inv.claim(i.id, TX(2), ok(5000)), 409);
  assert.equal((await inv.get(i.id))!.status, "paid");
});

test("wrong amount or wrong receiver is not marked paid", async () => {
  const { inv, ok } = setup(); const i = await inv.create({ payee: PAYEE, amountMicro: 5000 });
  await rejects(inv.claim(i.id, TX(3), ok(4000)), 422);
  await rejects(inv.claim(i.id, TX(3), ok(5000, "0x" + "d".repeat(40))), 422);
  assert.equal((await inv.get(i.id))!.status, "open");
});

test("one transaction cannot pay two invoices", async () => {
  const { inv, ok } = setup(); const a = await inv.create({ payee: PAYEE, amountMicro: 5000 }), b = await inv.create({ payee: PAYEE, amountMicro: 5000 });
  await inv.claim(a.id, TX(4), ok(5000)); await rejects(inv.claim(b.id, TX(4), ok(5000)), 409); assert.equal((await inv.get(b.id))!.status, "open");
});

test("a payment confirmed within the grace period counts, later does not", async () => {
  const { inv, advance, ok } = setup(); const i = await inv.create({ payee: PAYEE, amountMicro: 5000, ttlMin: 5 });
  advance(9); assert.equal((await inv.claim(i.id, TX(5), ok(5000))).invoice.status, "paid");
  const j = await inv.create({ payee: PAYEE, amountMicro: 5000, ttlMin: 5 }); advance(16); await rejects(inv.claim(j.id, TX(6), ok(5000)), 410);
});

test("while the transaction is not mined the chain error passes through and the invoice stays open", async () => {
  const { inv } = setup(); const i = await inv.create({ payee: PAYEE, amountMicro: 5000 });
  const notMined: Verify = async () => { throw new InvoiceError(404, "transaction not found or not mined yet"); };
  await rejects(inv.claim(i.id, TX(7), notMined), 404); assert.equal((await inv.get(i.id))!.status, "open");
  await rejects(inv.claim(i.id, "0x12", notMined), 400); await rejects(inv.claim("a".repeat(16), TX(7), notMined), 404);
});
