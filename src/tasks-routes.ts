// Free (unpaid) endpoints around the paid /v1/tasks/run: preview a plan and its cost, verify receipts, see trust levels and service descriptions.
import type express from "express";
import type { Planner } from "./llm-planner.ts";
import { parsePolicy } from "./policy.ts";
import { plannedCost, priceOf } from "./orchestrator.ts";
import { verifyReceipt, type SignedReceipt, type Signer } from "./delivery.ts";
import { verificationLevel, reputation, type EvidenceTracker } from "./trust.ts";
import { describeService } from "./descriptor.ts";
import { tierFor, TIERS } from "./services-tasks.ts";
import { str, type Service } from "./services.ts";
import type { EscrowConfig } from "./escrow.ts";
import { receiptDigest } from "./delivery.ts";
import { checkEscrowForTask } from "./escrow.ts";

export function registerTaskRoutes(app: express.Express, base: Service[], signer: Signer, tracker: EvidenceTracker, networks: string[], planner: Planner & { llmEnabled: boolean }, getEscrow: () => EscrowConfig | undefined = () => undefined) {
  app.get("/tasks/plan", async (req, res) => {
    const intent = str(req.query.intent, 1000).trim();
    if (intent.length < 5) return res.status(400).json({ error: "intent is required (5 to 1000 characters)" });
    const pol = parsePolicy(req.query as Record<string, unknown>); if ("error" in pol) return res.status(400).json({ error: pol.error });
    const plan = await planner(intent, 7);
    const tier = tierFor(plan.steps.length);
    res.json({ ...plan, steps: plan.steps.map((s) => { const sv = base.find((x) => x.path === s.service)!; return { ...s, name: sv.name, priceMicro: priceOf(sv) }; }), meteredMicro: plannedCost(plan, base), tier: tier ? { route: tier.path, maxSteps: tier.maxSteps, feeMicro: tier.feeMicro } : null, tiers: TIERS, freeLanguage: planner.llmEnabled, free: true, note: tier ? "Preview only. Nothing is charged until you call the tier route." : plan.steps.length ? "Too many steps for any tier." : "No plan found." });
  });
  // Retry the on-chain confirmation from a signed receipt (e.g. when the first attempt failed). Safe to repeat: the contract only accepts an Open escrow.
  app.post("/tasks/escrow/confirm", async (req, res) => {
    const esc = getEscrow(); if (!esc) return res.status(404).json({ error: "no escrow configured on this server" });
    const r = req.body as SignedReceipt | undefined;
    if (!r?.body || !verifyReceipt(r, signer.publicKeyPem)) return res.status(400).json({ error: "send a receipt signed by this server" });
    const id = r.body.escrowId; if (!id) return res.status(400).json({ error: "this receipt has no escrow" });
    if (r.body.steps.some((s) => s.status !== "ok") || r.body.steps.length === 0) return res.status(409).json({ error: "task was not fully delivered; delivery is not confirmed" });
    try {
      const bad = checkEscrowForTask(await esc.chain.getTask(id), { provider: esc.provider, token: esc.token, minAmount: 1n, nowSec: Math.floor(Date.now() / 1000), marginSec: 0 });
      if (bad) return res.status(409).json({ error: bad });
      res.json({ confirmTx: await esc.chain.confirmDelivery(id, receiptDigest(r)), digest: receiptDigest(r) });
    } catch (e) { res.status(502).json({ error: (e as Error).message }); }
  });
  app.get("/tasks/pubkey", (_req, res) => res.json({ algorithm: "ed25519", keyId: signer.keyId, publicKeyPem: signer.publicKeyPem, ephemeral: signer.ephemeral, source: signer.source, warning: signer.ephemeral ? "Throwaway key: receipts stop verifying after a restart. Set DELIVERY_SIGNING_KEY." : undefined }));
  app.post("/tasks/verify", (req, res) => {
    const r = req.body as SignedReceipt | undefined;
    if (!r?.body || typeof r.signature !== "string") return res.status(400).json({ error: "send the receipt JSON (body, signature)" });
    res.json({ valid: verifyReceipt(r, signer.publicKeyPem), keyId: signer.keyId });
  });
  const level = (s: Service) => verificationLevel({ httpsResponds: true, ownershipProven: true, schemaValidated: s.validate(s.example) === null, functionalTestsPassed: false, paidExecutions: tracker.paid(s.path) });
  app.get("/trust", (_req, res) => res.json({ services: base.map((s) => { const l = level(s); return { id: s.path, name: s.name, verification: l, reputation: reputation(tracker.metrics(s.path, l.level)) }; }), note: "Scores come from measured evidence only; price and payment never raise a score. Little data stays near 0.5." }));
  app.get("/descriptors", (_req, res) => res.json({ descriptors: base.map((s) => describeService(s, networks, { paidExecutions: tracker.paid(s.path) })) }));
}
