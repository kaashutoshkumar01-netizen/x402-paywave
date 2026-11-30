/** Cross-provider hospital site-selection workflow. Provider calls are injected so production
 * can use registered external endpoints while tests/demo use independent local provider servers.
 */
import { canonical, sha256, newTaskId, type Signer, type SignedReceipt, type StepRecord } from "./delivery.ts";

export type HospitalProvider = {
  id: string; name: string; capability: "population" | "traffic" | "air_quality" | "road_connectivity" | "healthcare_facilities";
  priceMicro: number; verified: boolean; protocol: "rest" | "graphql" | "mcp";
};
export type HospitalInput = { candidates: string[]; maxBudgetMicro: number; maxPerProviderMicro?: number; approved?: boolean };
export type HospitalData = {
  population: number; trafficIndex: number; aqi: number; roadConnectivity: number; healthcareFacilities: number;
};
export type ProviderInvoker = (provider: HospitalProvider, input: { location: string }) => Promise<unknown | { data: unknown; paymentTx?: string }>;
export type HospitalResult = {
  taskId: string; status: "completed" | "partial" | "halted"; spentMicro: number;
  recommendations: { location: string; score: number; factors: HospitalData }[];
  providers: { id: string; capability: string; status: "ok" | "failed" | "blocked"; responseHash: string | null; priceMicro: number; paymentTx?: string; error?: string }[];
  receipt: SignedReceipt;
};

const REQUIRED: HospitalProvider["capability"][] = ["population", "traffic", "air_quality", "road_connectivity", "healthcare_facilities"];
function validateData(capability: HospitalProvider["capability"], raw: any): boolean {
  if (!raw || typeof raw !== "object") return false;
  const n = (k: string, min: number, max: number) => Number.isFinite(raw[k]) && raw[k] >= min && raw[k] <= max;
  switch (capability) {
    case "population": return n("population", 0, 100_000_000);
    case "traffic": return n("trafficIndex", 0, 100);
    case "air_quality": return n("aqi", 0, 500);
    case "road_connectivity": return n("roadConnectivity", 0, 100);
    case "healthcare_facilities": return n("healthcareFacilities", 0, 100_000);
  }
}
function score(d: HospitalData): number {
  // Transparent illustrative weights; not a clinical, planning or regulatory decision.
  const population = Math.min(100, d.population / 10000);
  const traffic = 100 - d.trafficIndex;
  const air = 100 - Math.min(100, d.aqi / 5);
  const roads = d.roadConnectivity;
  const access = Math.min(100, d.healthcareFacilities * 5);
  return Math.round((population * .20 + traffic * .15 + air * .20 + roads * .25 + access * .20) * 100) / 100;
}

export async function runHospitalSiteSelection(opts: {
  input: HospitalInput; providers: HospitalProvider[]; invoke: ProviderInvoker; signer: Signer;
}): Promise<HospitalResult> {
  const { input, providers, invoke, signer } = opts;
  if (!Array.isArray(input.candidates) || input.candidates.length < 2 || input.candidates.length > 10 || input.candidates.some((x) => typeof x !== "string" || x.trim().length < 2 || x.length > 100)) throw new Error("provide 2 to 10 valid candidate locations");
  if (!Number.isSafeInteger(input.maxBudgetMicro) || input.maxBudgetMicro < 1) throw new Error("maxBudgetMicro must be a positive integer");
  const taskId = newTaskId();
  const selected: HospitalProvider[] = [];
  for (const cap of REQUIRED) {
    const matches = providers.filter((p) => p.capability === cap && p.verified).sort((a, b) => a.priceMicro - b.priceMicro);
    if (!matches.length) throw new Error(`no verified provider available for ${cap}`);
    selected.push(matches[0]);
  }
  const seen = new Set(selected.map((p) => p.id));
  if (seen.size !== REQUIRED.length) throw new Error("each capability must be supplied by a distinct provider");
  const planned = selected.reduce((sum, p) => sum + p.priceMicro * input.candidates.length, 0);
  if (selected.some((p) => !Number.isSafeInteger(p.priceMicro) || p.priceMicro < 1 || p.priceMicro > (input.maxPerProviderMicro ?? Number.MAX_SAFE_INTEGER))) throw new Error("provider price exceeds per-provider policy");
  if (planned > input.maxBudgetMicro) throw new Error("planned provider cost exceeds approved task budget");
  if (selected.some((p) => p.priceMicro > 0) && input.approved !== true) throw new Error("explicit approval is required before paid provider execution");

  const records: HospitalResult["providers"] = [];
  const aggregate = new Map<string, Partial<HospitalData>>();
  let spentMicro = 0;
  for (const location of input.candidates) aggregate.set(location, {});
  // One provider per capability; sequential execution gives deterministic spend and audit ordering.
  for (const provider of selected) {
    for (const location of input.candidates) {
      try {
        const invoked = await invoke(provider, { location });
        const wrapped = invoked && typeof invoked === "object" && Object.prototype.hasOwnProperty.call(invoked, "data") ? invoked as { data: unknown; paymentTx?: string } : { data: invoked };
        const data = wrapped.data;
        if (!validateData(provider.capability, data)) throw new Error("provider response failed capability schema validation");
        Object.assign(aggregate.get(location)!, data);
        spentMicro += provider.priceMicro;
        records.push({ id: provider.id, capability: provider.capability, status: "ok", responseHash: sha256(canonical(data)), priceMicro: provider.priceMicro, paymentTx: wrapped.paymentTx });
      } catch (e) {
        records.push({ id: provider.id, capability: provider.capability, status: "failed", responseHash: null, priceMicro: 0, error: (e as Error).message.slice(0, 160) });
      }
    }
  }
  const recommendations = [...aggregate.entries()].flatMap(([location, partial]) => {
    const d = partial as HospitalData;
    if (!REQUIRED.every((k) => typeof (d as any)[({ population: "population", traffic: "trafficIndex", air_quality: "aqi", road_connectivity: "roadConnectivity", healthcare_facilities: "healthcareFacilities" } as any)[k]] === "number")) return [];
    return [{ location, score: score(d), factors: d }];
  }).sort((a, b) => b.score - a.score);
  const successful = records.filter((r) => r.status === "ok").length;
  const status = successful === records.length ? "completed" : successful > 0 ? "partial" : "halted";
  const steps: StepRecord[] = records.map((r, i) => ({ id: `p${i + 1}`, service: `hospital/${r.capability}`, provider: r.id, requestHash: sha256(canonical({ capability: r.capability })), responseHash: r.responseHash, priceMicro: r.priceMicro, status: r.status, reason: r.error, ms: 0, paymentTx: r.paymentTx }));
  const body = { version: 1 as const, taskId, intentHash: sha256(canonical({ candidates: input.candidates })), steps, totalMicro: spentMicro, paymentTx: null, issuedAt: new Date().toISOString(), verificationLevel: status === "completed" ? 4 : 2 };
  return { taskId, status, spentMicro, recommendations, providers: records, receipt: signer.sign(body) };
}
