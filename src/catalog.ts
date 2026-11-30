// The full service catalog: core services (offline, instant) + extra services (upstream or library based).
import dns from "node:dns/promises";
import { SERVICES as CORE, CATEGORIES, findService as findCore, exampleUrl } from "./services.ts";
import { makeExtraServices, type ExtraDeps } from "./services-extra.ts";
import type { Service } from "./services.ts";
import { makeTaskServices } from "./services-tasks.ts";
import { makePlanner, type LlmConfig } from "./llm-planner.ts";
import { makeSigner } from "./delivery.ts";
import { EvidenceTracker } from "./trust.ts";
import type { EscrowConfig } from "./escrow.ts";

export function defaultDeps(env: Record<string, string | undefined> = process.env): ExtraDeps {
  return {
    fetch,
    net: { lookup: async (h) => (await dns.lookup(h, { all: true })).map((a) => a.address), fetch },
    sharp: async () => { try { return ((await import("sharp" as string)) as any).default; } catch { throw new Error("image analysis needs the sharp package (npm install sharp)"); } },
    weatherUrl: env.WEATHER_API_URL ?? "https://api.open-meteo.com/v1/forecast",
    translateUrl: env.TRANSLATE_API_URL || undefined,
    translateKey: env.TRANSLATE_API_KEY || undefined,
    classifierUrl: env.CLASSIFIER_URL ? (/^https?:\/\//.test(env.CLASSIFIER_URL) ? env.CLASSIFIER_URL : `http://${env.CLASSIFIER_URL}`) : undefined,
    classifierToken: env.CLASSIFIER_TOKEN || undefined,
  };
}
export const BASE_SERVICES: Service[] = [...CORE, ...makeExtraServices(defaultDeps())];
export const signer = makeSigner(process.env, { keyFile: ".delivery-key", production: process.env.NODE_ENV === "production" });
// Free-language planning needs ANTHROPIC_API_KEY (the intent text is sent to Anthropic, so leave it unset if that is not acceptable). Without it the rule-based planner is used.
export const llmConfig: LlmConfig | undefined = process.env.ANTHROPIC_API_KEY ? { apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.PLANNER_MODEL || "claude-haiku-5-5", fetch, perMinute: Number(process.env.PLANNER_PER_MINUTE) || 30, baseUrl: process.env.ANTHROPIC_BASE_URL || undefined } : undefined;
export const planner = makePlanner(BASE_SERVICES, llmConfig);
export const tracker = new EvidenceTracker();
// seller.ts fills this in at startup when ESCROW_ADDRESS is configured.
export const escrowHolder: { current?: EscrowConfig } = {};
export const SERVICES: Service[] = [...BASE_SERVICES, ...makeTaskServices(BASE_SERVICES, signer, tracker, planner, () => escrowHolder.current)];
export const findService = (p: string) => SERVICES.find((s) => s.path === p) ?? findCore(p);
export { CATEGORIES, exampleUrl };
