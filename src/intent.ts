// Intent planner: turns a plain-language request into an ordered plan over the service catalog.
// Rule-based and deterministic (no LLM call, so it is free, testable and cannot invent services). An LLM planner can be added behind the same Plan type.
import { GAZETTEER, cityKey, type Service } from "./services.ts";

export type ParamValue = string | { ref: string }; // { ref: "s1.lat" } = a field of an earlier step's result
export type PlanStep = { id: string; service: string; why: string; params: Record<string, ParamValue> };
export type Plan = { intent: string; steps: PlanStep[]; unmatched: boolean; suggestions: { service: string; score: number }[]; source?: "rules" | "llm" | "rules-fallback" };

const STOP = new Set("the a an of to in for and or is are be me my on at by with from this that it as please need want show give get tell find what how".split(" "));
const tokens = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
const LANGS: Record<string, string> = { spanish: "es", french: "fr", german: "de", hindi: "hi", es: "es", fr: "fr", de: "de", hi: "hi" };

function citiesIn(text: string): string[] {
  const t = ` ${cityKey(text)} `;
  return Object.keys(GAZETTEER).map((k) => ({ k, i: t.indexOf(` ${k} `) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i).map((x) => x.k);
}
const quoted = (text: string) => text.match(/"([^"]{3,2000})"|'([^']{3,2000})'|:\s*([^\n]{3,2000})$/s);
const quotedText = (text: string) => { const m = quoted(text); return m ? (m[1] ?? m[2] ?? m[3]).trim() : null; };

export function planIntent(intent: string, services: Pick<Service, "path" | "name" | "description" | "category">[], maxSteps = 6): Plan {
  const text = intent.trim().slice(0, 1000), low = text.toLowerCase();
  const has = (p: string) => services.some((s) => s.path === p);
  const steps: PlanStep[] = [];
  const add = (service: string, why: string, params: Record<string, ParamValue>) => { if (has(service) && steps.length < maxSteps) { steps.push({ id: `s${steps.length + 1}`, service, why, params }); return `s${steps.length}`; } return null; };
  const cities = citiesIn(text);

  if (/\b(distance|far|between|route|bearing)\b/.test(low) && cities.length >= 2) {
    const a = add("/v1/maps/geocode", `find ${cities[0]}`, { q: cities[0] }), b = add("/v1/maps/geocode", `find ${cities[1]}`, { q: cities[1] });
    if (a && b) add("/v1/maps/distance", `distance between ${cities[0]} and ${cities[1]}`, { lat1: { ref: `${a}.lat` }, lng1: { ref: `${a}.lng` }, lat2: { ref: `${b}.lat` }, lng2: { ref: `${b}.lng` } });
  }
  if (/\b(weather|temperature|rain|forecast|climate|air)\b/.test(low) && cities.length >= 1) add("/v1/weather/current", `current weather in ${cities[0]}`, { city: cities[0] });

  const cur = low.match(/(\d+(?:\.\d+)?)\s*([a-z]{3})\s*(?:to|in|into)\s*([a-z]{3})\b/);
  if (cur) add("/v1/finance/convert", `convert ${cur[1]} ${cur[2].toUpperCase()} to ${cur[3].toUpperCase()}`, { amount: cur[1], from: cur[2].toUpperCase(), to: cur[3].toUpperCase() });

  const nums = text.match(/-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?){1,}/);
  if (nums && /\b(stat|statistic|statistics|mean|median|average|deviation|quartile)/.test(low)) add("/v1/data/stats", "descriptive statistics of the numbers", { values: nums[0].replace(/\s+/g, "") });

  const v = text.match(/[^\s@]+@[^\s@]+\.[^\s@]+/), u = text.match(/https?:\/\/\S+/), ip = text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/), ev = text.match(/\b0x[0-9a-fA-F]{40}\b/), iban = text.match(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/);
  if (/\b(validate|valid|verify|check)\b/.test(low)) {
    const hit = v ? ["email", v[0]] : ev ? ["evm_address", ev[0]] : iban ? ["iban", iban[0]] : ip ? ["ipv4", ip[0]] : u ? ["url", u[0]] : null;
    if (hit) add("/v1/data/validate", `check the ${hit[0]}`, { type: hit[0], value: hit[1] });
  }

  const lang = Object.keys(LANGS).find((l) => new RegExp(`\\b${l}\\b`).test(low));
  if (/\btranslat/.test(low) && lang) { const t = quotedText(text); if (t) add("/v1/translate", `translate to ${LANGS[lang]}`, { text: t.slice(0, 500), to: LANGS[lang], from: "en" }); }
  else if (/\b(analy[sz]e|sentiment|keywords|summari[sz]e)\b/.test(low) && !steps.some((s) => s.service === "/v1/data/stats")) {
    const t = quotedText(text); if (t) add(/\b(document|markdown|report)\b/.test(low) ? "/v1/documents/analyze" : "/v1/ai/analyze", "analyse the text", { text: t });
  }
  if (/\bcsv\b/.test(low) && text.includes("\n")) { const body = text.slice(text.indexOf("\n") + 1); add("/v1/data/process", "summarise the CSV", { csv: body }); }

  // Nothing matched: rank services by word overlap so the caller can see what is closest (no steps are invented).
  let suggestions: Plan["suggestions"] = [];
  if (!steps.length) {
    const want = new Set(tokens(text));
    suggestions = services.map((s) => ({ service: s.path, score: tokens(`${s.name} ${s.description} ${s.category}`).filter((w) => want.has(w)).length })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
  }
  return { intent: text, steps, unmatched: steps.length === 0, suggestions, source: "rules" };
}
