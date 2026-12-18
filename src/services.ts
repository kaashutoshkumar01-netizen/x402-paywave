// Paywave's built-in universal services: real, working, deterministic, no external API or key.
// They show the platform end to end. Providers add their own APIs through the gateway (src/providers.ts).
// Each service has a validate() that runs BEFORE the paywall, so nobody pays for an invalid request.
import { haversineM, validLatLng } from "./geo.ts";

export type Category = "ai" | "finance" | "data" | "maps" | "developer" | "automation" | "media" | "weather" | "research" | "healthcare" | "iot" | "communication" | "cloud";

export const CATEGORIES: { id: Category; name: string; examples: string; sensitive?: boolean }[] = [
  { id: "ai", name: "AI & Machine Learning", examples: "text analysis, classification, summarization" },
  { id: "finance", name: "Finance & Business", examples: "currency conversion, market data, analytics", sensitive: true },
  { id: "data", name: "Data & Analytics", examples: "validation, statistics, dataset access" },
  { id: "maps", name: "Maps & Location", examples: "distance, geocoding, geospatial" },
  { id: "weather", name: "Weather & Environment", examples: "weather, air quality" },
  { id: "developer", name: "Developer Tools", examples: "code analysis, API testing, inspection" },
  { id: "media", name: "Media Processing", examples: "image, audio and video processing" },
  { id: "research", name: "Research & Education", examples: "search, translation, document analysis" },
  { id: "healthcare", name: "Healthcare & Medical Data", examples: "reference data (needs privacy safeguards)", sensitive: true },
  { id: "iot", name: "IoT & Industrial", examples: "sensor readings, device status" },
  { id: "communication", name: "Communication & Notifications", examples: "email, SMS, push" },
  { id: "cloud", name: "Cloud Computing", examples: "compute jobs, file conversion" },
  { id: "automation", name: "Automation & Productivity", examples: "workflow execution, notifications" },
];

export type Query = Record<string, unknown>;
export type Service = {
  path: string;
  category: Category;
  name: string;
  baseMicro: number; // base price in micro-USD (1 USD = 1,000,000)
  description: string;
  example: Record<string, string>;
  validate: (q: Query) => string | null; // error text, or null when the request is fine
  handler: (q: Query) => unknown | Promise<unknown>; // may call an upstream; throw UpstreamError to answer 502 (buyer not charged)
};

export class UpstreamError extends Error {}

export const str = (v: unknown, max = 2000) => String(v ?? "").slice(0, max);
export const num = (v: unknown) => (v === undefined || v === "" ? NaN : Number(v));

// ---- Data validation ($0.001) ----
export function luhn(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}
export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}
export const CHECKS: Record<string, (v: string) => boolean> = {
  email: (v) => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254,
  url: (v) => { try { const u = new URL(v); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; } },
  ipv4: (v) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(v),
  uuid: (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v),
  json: (v) => { try { JSON.parse(v); return true; } catch { return false; } },
  evm_address: (v) => /^0x[0-9a-fA-F]{40}$/.test(v),
  iban: ibanValid,
  card_luhn: (v) => luhn(v.replace(/[\s-]/g, "")),
};

// ---- Currency conversion ($0.001). Reference rates are SAMPLE data; a real provider would plug in a live feed. ----
export const SAMPLE_RATES_PER_USD: Record<string, number> = { USD: 1, EUR: 0.92, GBP: 0.79, INR: 83.2, JPY: 151.5, AUD: 1.53, CAD: 1.36, CHF: 0.88, SGD: 1.34, AED: 3.6725 };
export function convert(amount: number, from: string, to: string) {
  const f = SAMPLE_RATES_PER_USD[from], t = SAMPLE_RATES_PER_USD[to];
  if (!f || !t) return null;
  const rate = t / f;
  return { amount, from, to, rate: Number(rate.toFixed(6)), result: Number((amount * rate).toFixed(4)) };
}

// ---- Text analysis ($0.002). Rule-based, honest about it: no ML model. ----
const POS = new Set("good great excellent love happy fast easy best amazing useful clear reliable nice win thanks perfect".split(" "));
const NEG = new Set("bad poor terrible hate slow hard worst broken useless confusing unreliable fail error bug problem angry".split(" "));
const STOP = new Set("the a an and or but of to in on for with is are was were be it this that as at by from not you we they i".split(" "));
export function analyzeText(text: string) {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  const sentences = Math.max(1, (text.match(/[.!?]+(\s|$)/g) ?? []).length);
  let pos = 0, neg = 0;
  const freq = new Map<string, number>();
  for (const w of words) {
    if (POS.has(w)) pos++;
    if (NEG.has(w)) neg++;
    if (w.length > 2 && !STOP.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  }
  const score = words.length ? (pos - neg) / Math.sqrt(words.length) : 0;
  return {
    words: words.length,
    sentences,
    avgWordsPerSentence: Number((words.length / sentences).toFixed(1)),
    sentiment: score > 0.15 ? "positive" : score < -0.15 ? "negative" : "neutral",
    sentimentScore: Number(score.toFixed(3)),
    keywords: [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([word, count]) => ({ word, count })),
    method: "rule-based lexicon (not a machine-learning model)",
  };
}

// ---- Distance ($0.002) ----
export function bearingDeg(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(r(b.lng - a.lng)) * Math.cos(r(b.lat));
  const x = Math.cos(r(a.lat)) * Math.sin(r(b.lat)) - Math.sin(r(a.lat)) * Math.cos(r(b.lat)) * Math.cos(r(b.lng - a.lng));
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

// ---- Statistics ($0.003) ----
export function stats(values: number[]) {
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
  const q = (p: number) => { const i = (n - 1) * p; const lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); };
  return { count: n, min: sorted[0], max: sorted[n - 1], mean: Number(mean.toFixed(6)), median: q(0.5), stdDev: Number(Math.sqrt(variance).toFixed(6)), p25: q(0.25), p75: q(0.75), sum: Number(values.reduce((s, v) => s + v, 0).toFixed(6)) };
}
export function parseNumbers(raw: string): number[] | null {
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length < 1 || parts.length > 1000) return null;
  const nums = parts.map(Number);
  return nums.every(Number.isFinite) ? nums : null;
}

// ---- Developer inspect ($0.005): format JSON, decode JWT (never verifies a signature), decode base64 ----
export function inspect(kind: string, input: string) {
  if (kind === "json") {
    const v = JSON.parse(input);
    return { valid: true, type: Array.isArray(v) ? "array" : typeof v, pretty: JSON.stringify(v, null, 2), bytes: Buffer.byteLength(input) };
  }
  if (kind === "jwt") {
    const [h, p] = input.split(".");
    const dec = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    const payload = dec(p);
    const exp = typeof payload.exp === "number" ? new Date(payload.exp * 1000).toISOString() : null;
    return { header: dec(h), payload, expiresAt: exp, signatureVerified: false, note: "decoded only; the signature is NOT checked" };
  }
  const buf = Buffer.from(input, "base64");
  return { base64Decoded: buf.toString("utf8").slice(0, 2000), bytes: buf.length };
}


// ---- Geocoding ($0.002): an OFFLINE gazetteer of major cities. Honest scope: not street-level, not a live geocoder. ----
export const GAZETTEER: Record<string, { lat: number; lng: number; country: string }> = {
  "bengaluru": { lat: 12.9716, lng: 77.5946, country: "IN" }, "delhi": { lat: 28.6139, lng: 77.209, country: "IN" }, "mumbai": { lat: 19.076, lng: 72.8777, country: "IN" },
  "chennai": { lat: 13.0827, lng: 80.2707, country: "IN" }, "kolkata": { lat: 22.5726, lng: 88.3639, country: "IN" }, "hyderabad": { lat: 17.385, lng: 78.4867, country: "IN" },
  "london": { lat: 51.5074, lng: -0.1278, country: "GB" }, "paris": { lat: 48.8566, lng: 2.3522, country: "FR" }, "berlin": { lat: 52.52, lng: 13.405, country: "DE" },
  "madrid": { lat: 40.4168, lng: -3.7038, country: "ES" }, "rome": { lat: 41.9028, lng: 12.4964, country: "IT" }, "new york": { lat: 40.7128, lng: -74.006, country: "US" },
  "san francisco": { lat: 37.7749, lng: -122.4194, country: "US" }, "los angeles": { lat: 34.0522, lng: -118.2437, country: "US" }, "chicago": { lat: 41.8781, lng: -87.6298, country: "US" },
  "toronto": { lat: 43.6532, lng: -79.3832, country: "CA" }, "mexico city": { lat: 19.4326, lng: -99.1332, country: "MX" }, "sao paulo": { lat: -23.5505, lng: -46.6333, country: "BR" },
  "buenos aires": { lat: -34.6037, lng: -58.3816, country: "AR" }, "lagos": { lat: 6.5244, lng: 3.3792, country: "NG" }, "cairo": { lat: 30.0444, lng: 31.2357, country: "EG" },
  "nairobi": { lat: -1.2921, lng: 36.8219, country: "KE" }, "johannesburg": { lat: -26.2041, lng: 28.0473, country: "ZA" }, "dubai": { lat: 25.2048, lng: 55.2708, country: "AE" },
  "singapore": { lat: 1.3521, lng: 103.8198, country: "SG" }, "tokyo": { lat: 35.6762, lng: 139.6503, country: "JP" }, "seoul": { lat: 37.5665, lng: 126.978, country: "KR" },
  "beijing": { lat: 39.9042, lng: 116.4074, country: "CN" }, "sydney": { lat: -33.8688, lng: 151.2093, country: "AU" }, "jakarta": { lat: -6.2088, lng: 106.8456, country: "ID" },
};
export const cityKey = (q: string) => q.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z ]/g, "").trim();

// ---- CSV processing ($0.003) ----
export function parseCsvText(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; } else if (c === "\n") { row.push(f.replace(/\r$/, "")); rows.push(row); row = []; f = ""; } else f += c;
  }
  if (f || row.length) { row.push(f.replace(/\r$/, "")); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}
export function processCsv(text: string) {
  const [header, ...body] = parseCsvText(text);
  const columns = header.map((h) => h.trim());
  const rows = body.map((r) => Object.fromEntries(columns.map((c, i) => [c, (r[i] ?? "").trim()])));
  const numeric: Record<string, ReturnType<typeof stats>> = {};
  columns.forEach((c) => { const nums = rows.map((r) => r[c]).filter((v) => v !== "" && Number.isFinite(Number(v))).map(Number); if (nums.length && nums.length === rows.filter((r) => r[c] !== "").length) numeric[c] = stats(nums); });
  return { rowCount: rows.length, columns, numericSummary: numeric, preview: rows.slice(0, 5) };
}

// ---- Workflow runner ($0.010): a fixed whitelist of safe text steps. It never runs code. ----
import { createHash } from "node:crypto";
export const STEPS: Record<string, (s: string) => string> = {
  trim: (s) => s.trim(), lowercase: (s) => s.toLowerCase(), uppercase: (s) => s.toUpperCase(), reverse: (s) => [...s].reverse().join(""),
  slug: (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""),
  dedupe_words: (s) => [...new Set(s.split(/\s+/).filter(Boolean))].join(" "), base64: (s) => Buffer.from(s).toString("base64"), sha256: (s) => createHash("sha256").update(s).digest("hex"),
};
export function runWorkflow(input: string, steps: string[]) {
  const trace: { step: string; output: string }[] = []; let cur = input;
  for (const st of steps) { cur = STEPS[st](cur); trace.push({ step: st, output: cur.slice(0, 500) }); }
  return { output: cur.slice(0, 2000), trace };
}

export const SERVICES: Service[] = [
  {
    path: "/v1/data/validate", category: "data", name: "Data Validation", baseMicro: 1_000,
    description: "Validate a value: email, url, ipv4, uuid, json, evm_address, iban or card_luhn",
    example: { type: "email", value: "ada@example.com" },
    validate: (q) => (str(q.type) in CHECKS ? (str(q.value).length ? null : "value is required") : `type must be one of: ${Object.keys(CHECKS).join(", ")}`),
    handler: (q) => ({ type: str(q.type), valid: CHECKS[str(q.type)](str(q.value)), note: str(q.type) === "card_luhn" ? "Checksum only. Paywave never stores the value." : undefined }),
  },
  {
    path: "/v1/finance/convert", category: "finance", name: "Currency Conversion", baseMicro: 1_000,
    description: "Convert an amount between currencies (sample reference rates)",
    example: { amount: "100", from: "USD", to: "INR" },
    validate: (q) => (!(num(q.amount) >= 0) ? "amount must be a number >= 0" : !SAMPLE_RATES_PER_USD[str(q.from).toUpperCase()] || !SAMPLE_RATES_PER_USD[str(q.to).toUpperCase()] ? `from/to must be one of: ${Object.keys(SAMPLE_RATES_PER_USD).join(", ")}` : null),
    handler: (q) => ({ ...convert(num(q.amount), str(q.from).toUpperCase(), str(q.to).toUpperCase()), ratesNote: "Sample reference rates for the demo, not live market prices." }),
  },
  {
    path: "/v1/ai/analyze", category: "ai", name: "Text Analysis", baseMicro: 2_000,
    description: "Word and sentence counts, sentiment and top keywords for a text",
    example: { text: "Paywave is a great way to pay for an API. Fast and easy." },
    validate: (q) => (str(q.text).trim().length < 3 ? "text is required (3 to 2000 characters)" : null),
    handler: (q) => analyzeText(str(q.text)),
  },
  {
    path: "/v1/maps/distance", category: "maps", name: "Distance & Bearing", baseMicro: 2_000,
    description: "Great-circle distance and compass bearing between two coordinates",
    example: { lat1: "12.9716", lng1: "77.5946", lat2: "28.6139", lng2: "77.2090" },
    validate: (q) => (validLatLng(num(q.lat1), num(q.lng1)) && validLatLng(num(q.lat2), num(q.lng2)) ? null : "lat1, lng1, lat2, lng2 are required numbers"),
    handler: (q) => {
      const a = { lat: num(q.lat1), lng: num(q.lng1) }, b = { lat: num(q.lat2), lng: num(q.lng2) };
      const m = haversineM(a, b);
      return { distanceKm: Number((m / 1000).toFixed(2)), distanceMiles: Number((m / 1609.344).toFixed(2)), bearingDegrees: bearingDeg(a, b), note: "Coordinates are used for this answer only and are never stored." };
    },
  },
  {
    path: "/v1/data/stats", category: "data", name: "Descriptive Statistics", baseMicro: 3_000,
    description: "Count, mean, median, quartiles and standard deviation for a list of numbers",
    example: { values: "4,8,15,16,23,42" },
    validate: (q) => (parseNumbers(str(q.values, 20000)) ? null : "values must be 1 to 1000 comma-separated numbers"),
    handler: (q) => stats(parseNumbers(str(q.values, 20000))!),
  },
  {
    path: "/v1/dev/inspect", category: "developer", name: "Developer Inspect", baseMicro: 5_000,
    description: "Pretty-print JSON, decode a JWT (no signature check) or decode base64",
    example: { kind: "json", input: '{"a":1,"b":[2,3]}' },
    validate: (q) => {
      const kind = str(q.kind), input = str(q.input);
      if (!["json", "jwt", "base64"].includes(kind)) return "kind must be json, jwt or base64";
      if (!input) return "input is required";
      try { inspect(kind, input); return null; } catch { return `input is not valid ${kind}`; }
    },
    handler: (q) => inspect(str(q.kind), str(q.input)),
  },
  {
    path: "/v1/maps/geocode", category: "maps", name: "City Geocoding (offline)", baseMicro: 2_000,
    description: "Coordinates for 30 major world cities from a built-in gazetteer (not street-level)",
    example: { q: "Bengaluru" },
    validate: (q) => (GAZETTEER[cityKey(str(q.q, 60))] ? null : `city not in the gazetteer. Available: ${Object.keys(GAZETTEER).join(", ")}`),
    handler: (q) => { const k = cityKey(str(q.q, 60)); return { query: str(q.q, 60), match: k, ...GAZETTEER[k], precision: "city centre" }; },
  },
  {
    path: "/v1/data/process", category: "data", name: "CSV Processing", baseMicro: 3_000,
    description: "Parse CSV text: row count, columns, numeric summaries and a 5-row preview",
    example: { csv: "name,score\nAda,90\nBo,70\nCy,80" },
    validate: (q) => { const t = str(q.csv, 20000); return t.length && parseCsvText(t).length >= 2 ? null : "csv must have a header row and at least one data row (max 20000 characters)"; },
    handler: (q) => processCsv(str(q.csv, 20000)),
  },
  {
    path: "/v1/automation/run", category: "automation", name: "Workflow Runner", baseMicro: 10_000,
    description: "Run a pipeline of safe text steps (trim, lowercase, uppercase, reverse, slug, dedupe_words, base64, sha256)",
    example: { input: "  Hello Paywave World  ", steps: "trim,slug" },
    validate: (q) => { const steps = str(q.steps, 200).split(",").map((x) => x.trim()).filter(Boolean); if (!str(q.input, 5000).length) return "input is required"; if (steps.length < 1 || steps.length > 8 || steps.some((x) => !(x in STEPS))) return `steps: 1 to 8 of ${Object.keys(STEPS).join(", ")}`; return null; },
    handler: (q) => runWorkflow(str(q.input, 5000), str(q.steps, 200).split(",").map((x) => x.trim()).filter(Boolean)),
  },
];

export function findService(p: string) { return SERVICES.find((s) => s.path === p); }

// "/v1/data/validate?type=email&value=..." : a ready-to-call URL path for a service's example input.
export function exampleUrl(s: Service): string { return `${s.path}?${new URLSearchParams(s.example).toString()}`; }
