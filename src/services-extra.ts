// Services that need an upstream or a library: weather, image analysis, document analysis, translation.
// Everything external is INJECTED (fetch, sharp), so the logic is unit-tested offline with fakes.
// Honest scope is stated in each response (`method` / `note`): no ML models are claimed.
import { str, num, GAZETTEER, cityKey, UpstreamError, type Service } from "./services.ts";
import { safeGet, type Deps } from "./gateway.ts";
import { checkProviderUrl } from "./ssrf.ts";
import { validLatLng } from "./geo.ts";

export type ExtraDeps = {
  fetch: typeof fetch;
  net: Deps; // guarded fetch for user-supplied URLs
  sharp: () => Promise<any>; // loads the `sharp` package lazily
  weatherUrl: string;
  translateUrl?: string; // LibreTranslate-compatible endpoint (POST /translate)
  translateKey?: string;
  classifierUrl?: string; // image classifier sidecar (classifier/), enables /v1/media/classify
  classifierToken?: string;
};

// ---------- Weather (Open-Meteo style upstream) ----------
export const WMO: Record<number, string> = { 0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "rime fog", 51: "light drizzle", 53: "drizzle", 55: "dense drizzle", 61: "light rain", 63: "rain", 65: "heavy rain", 71: "light snow", 73: "snow", 75: "heavy snow", 80: "rain showers", 81: "heavy showers", 95: "thunderstorm", 96: "thunderstorm with hail", 99: "severe thunderstorm with hail" };
export function parseWeather(j: any) {
  const c = j?.current;
  if (!c || typeof c.temperature_2m !== "number") throw new UpstreamError("weather provider returned no current data");
  return { temperatureC: c.temperature_2m, humidityPct: c.relative_humidity_2m ?? null, windKmh: c.wind_speed_10m ?? null, condition: WMO[c.weather_code] ?? `code ${c.weather_code}`, observedAt: c.time ?? null };
}
function weatherTarget(q: Record<string, unknown>): { lat: number; lng: number; place: string } | null {
  const city = GAZETTEER[cityKey(str(q.city, 60))];
  if (city) return { lat: city.lat, lng: city.lng, place: cityKey(str(q.city, 60)) };
  const lat = num(q.lat), lng = num(q.lng);
  return validLatLng(lat, lng) ? { lat, lng, place: `${lat},${lng}` } : null;
}

// ---------- Image analysis (sharp): format, size, colours, brightness. NOT object recognition. ----------
export async function analyzeImage(buf: Buffer, sharp: any) {
  const img = sharp(buf, { failOn: "none" });
  const meta = await img.metadata();
  if (!meta.width || !meta.height) throw new UpstreamError("not a readable image");
  const { data } = await sharp(buf).resize(16, 16, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const buckets = new Map<string, number>(); let lum = 0;
  for (let i = 0; i < data.length; i += 3) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const k = [r, g, b].map((v) => Math.min(3, v >> 6)).join(",");
    buckets.set(k, (buckets.get(k) ?? 0) + 1);
  }
  const px = data.length / 3, brightness = Math.round(lum / px);
  const hex = (k: string) => "#" + k.split(",").map((v) => (Number(v) * 85).toString(16).padStart(2, "0")).join("");
  const palette = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => ({ color: hex(k), share: Number((n / px).toFixed(2)) }));
  return {
    format: meta.format, width: meta.width, height: meta.height, megapixels: Number(((meta.width * meta.height) / 1e6).toFixed(2)),
    orientation: meta.width === meta.height ? "square" : meta.width > meta.height ? "landscape" : "portrait", hasAlpha: !!meta.hasAlpha, bytes: buf.length,
    brightness0to255: brightness, tone: brightness < 85 ? "dark" : brightness > 170 ? "bright" : "medium", palette,
    method: "pixel statistics (no machine-learning model, no object recognition)",
  };
}

// ---------- Document analysis (text, markdown, html, json as text). Offline. ----------
const STOP: Record<string, Set<string>> = {
  en: new Set("the and of to in is that it for with as was on are be this by at from or an not have you".split(" ")),
  es: new Set("el la de que y en un una los las del se por con para es no al lo como más pero sus".split(" ")),
  fr: new Set("le la les de des et en un une du que qui dans pour pas sur au est il elle nous vous ce".split(" ")),
  de: new Set("der die das und ist in den von zu mit sich des auf für nicht ein eine dem im auch es".split(" ")),
};
export function guessLanguage(words: string[]): string {
  let best = "unknown", bestN = 0;
  for (const [l, set] of Object.entries(STOP)) { const n = words.filter((w) => set.has(w)).length; if (n > bestN) { best = l; bestN = n; } }
  return bestN >= 2 ? best : "unknown";
}
const syllables = (w: string) => Math.max(1, (w.toLowerCase().replace(/e$/, "").match(/[aeiouy]+/g) ?? []).length);
export function htmlToText(h: string): string { return h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim(); }
export function analyzeDocument(raw: string) {
  const isHtml = /<\s*(html|body|p|div|h1)\b/i.test(raw);
  const text = isHtml ? htmlToText(raw) : raw;
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  const sentences = Math.max(1, (text.match(/[.!?]+(\s|$)/g) ?? []).length);
  const paragraphs = raw.split(/\n\s*\n/).filter((p) => p.trim()).length || 1;
  const freq = new Map<string, number>(); const lang = guessLanguage(words); const stop = STOP[lang] ?? STOP.en;
  for (const w of words) if (w.length > 3 && !stop.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  const syl = words.reduce((n, w) => n + syllables(w), 0);
  const flesch = words.length ? 206.835 - 1.015 * (words.length / sentences) - 84.6 * (syl / words.length) : 0;
  return {
    format: isHtml ? "html" : "text", characters: text.length, words: words.length, sentences, paragraphs, readingMinutes: Number((words.length / 200).toFixed(1)),
    language: lang, fleschReadingEase: lang === "en" ? Math.round(flesch) : null,
    headings: raw.split("\n").filter((l) => /^#{1,6}\s/.test(l)).slice(0, 10).map((l) => l.replace(/^#+\s*/, "").trim()),
    links: (raw.match(/https?:\/\/[^\s<>"')]+/g) ?? []).length, emails: (raw.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? []).length,
    keywords: [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([word, count]) => ({ word, count })),
    method: "rule-based text statistics (no machine-learning model)",
  };
}

// ---------- Translation: LibreTranslate-compatible upstream, or an offline phrasebook ----------
export const LANGS = ["es", "fr", "de", "hi", "en"];
export const PHRASEBOOK: Record<string, Record<string, string>> = {
  hello: { es: "hola", fr: "bonjour", de: "hallo", hi: "नमस्ते" }, "thank you": { es: "gracias", fr: "merci", de: "danke", hi: "धन्यवाद" },
  yes: { es: "sí", fr: "oui", de: "ja", hi: "हाँ" }, no: { es: "no", fr: "non", de: "nein", hi: "नहीं" }, please: { es: "por favor", fr: "s'il vous plaît", de: "bitte", hi: "कृपया" },
  "good morning": { es: "buenos días", fr: "bonjour", de: "guten Morgen", hi: "सुप्रभात" }, "good night": { es: "buenas noches", fr: "bonne nuit", de: "gute Nacht", hi: "शुभ रात्रि" },
  "how are you": { es: "¿cómo estás?", fr: "comment allez-vous ?", de: "wie geht es dir?", hi: "आप कैसे हैं?" }, goodbye: { es: "adiós", fr: "au revoir", de: "auf Wiedersehen", hi: "अलविदा" },
  sorry: { es: "lo siento", fr: "désolé", de: "Entschuldigung", hi: "माफ़ कीजिए" }, water: { es: "agua", fr: "eau", de: "Wasser", hi: "पानी" }, help: { es: "ayuda", fr: "aide", de: "Hilfe", hi: "मदद" },
  welcome: { es: "bienvenido", fr: "bienvenue", de: "willkommen", hi: "स्वागत है" }, "excuse me": { es: "disculpe", fr: "excusez-moi", de: "entschuldigen Sie", hi: "क्षमा कीजिए" },
};
const phraseKey = (t: string) => t.toLowerCase().replace(/[.!?¿¡]/g, "").trim();
export function phrasebookTranslate(text: string, to: string): string | null { return PHRASEBOOK[phraseKey(text)]?.[to] ?? null; }

export type Prediction = { label: string; score: number };
export function parsePredictions(j: any): Prediction[] {
  const p = j?.predictions;
  if (!Array.isArray(p) || !p.length || p.some((x) => typeof x?.label !== "string" || typeof x?.score !== "number")) throw new UpstreamError("classifier returned an unexpected answer");
  return p.slice(0, 5).map((x: any) => ({ label: x.label, score: x.score }));
}

export function makeExtraServices(d: ExtraDeps): Service[] {
  const classify: Service[] = d.classifierUrl ? [{
    path: "/v1/media/classify", category: "ai", name: "Image Classification", baseMicro: 5_000,
    description: "What is in this photo? Top-5 guesses among 1000 everyday object classes (MobileNetV2 / ImageNet). Not for faces or text.",
    example: { url: "https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png" },
    validate: (q) => { const u = checkProviderUrl(str(q.url, 500)); return u.ok ? null : `url: ${u.reason}`; },
    handler: async (q) => {
      const got = await safeGet(str(q.url, 500), d.net, { maxBytes: 5 * 1024 * 1024, timeoutMs: 8000 });
      if (!got.ok) throw new UpstreamError(got.error);
      if (!/^image\//i.test(got.contentType)) throw new UpstreamError("url must return an image");
      let res: Response;
      try { res = await d.fetch(d.classifierUrl!.replace(/\/$/, "") + "/classify", { method: "POST", headers: { "content-type": got.contentType, ...(d.classifierToken ? { authorization: `Bearer ${d.classifierToken}` } : {}) }, body: new Uint8Array(got.body), signal: AbortSignal.timeout(15000) }); }
      catch { throw new UpstreamError("classifier did not answer"); }
      if (res.status === 422) throw new UpstreamError("could not read that image");
      if (!res.ok) throw new UpstreamError(`classifier answered HTTP ${res.status}`);
      const predictions = parsePredictions(await res.json());
      return { top: predictions[0].label, confidence: predictions[0].score, predictions, model: "MobileNetV2 (ImageNet-1k)", note: "Guesses among 1000 everyday classes. Can be wrong: check the score. Not for faces, people or text." };
    },
  }] : [];
  return [
    ...classify,
    {
      path: "/v1/weather/current", category: "weather", name: "Current Weather", baseMicro: 2_000,
      description: "Current temperature, humidity, wind and conditions for a city (30 supported) or any lat/lng",
      example: { city: "Bengaluru" },
      validate: (q) => (weatherTarget(q) ? null : "give city (one of the supported cities) or lat and lng"),
      handler: async (q) => {
        const t = weatherTarget(q)!;
        let res: Response;
        try { res = await d.fetch(`${d.weatherUrl}?latitude=${t.lat}&longitude=${t.lng}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code`, { signal: AbortSignal.timeout(6000) }); }
        catch { throw new UpstreamError("weather provider did not answer"); }
        if (!res.ok) throw new UpstreamError(`weather provider answered HTTP ${res.status}`);
        return { place: t.place, ...parseWeather(await res.json()), source: "Open-Meteo" };
      },
    },
    {
      path: "/v1/media/analyze", category: "media", name: "Image Analysis", baseMicro: 5_000,
      description: "Format, size, orientation, brightness and dominant colours of a public image URL (not object recognition)",
      example: { url: "https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png" },
      validate: (q) => { const u = checkProviderUrl(str(q.url, 500)); return u.ok ? null : `url: ${u.reason}`; },
      handler: async (q) => {
        const got = await safeGet(str(q.url, 500), d.net, { maxBytes: 2 * 1024 * 1024, timeoutMs: 8000 });
        if (!got.ok) throw new UpstreamError(got.error);
        try { return await analyzeImage(got.body, await d.sharp()); } catch (e) { throw new UpstreamError(e instanceof UpstreamError ? e.message : "could not read that image"); }
      },
    },
    {
      path: "/v1/documents/analyze", category: "research", name: "Document Analysis", baseMicro: 5_000,
      description: "Statistics for text, Markdown or HTML (from `text` or a public `url`): words, reading time, language, headings, keywords",
      example: { text: "# Paywave\n\nPaywave lets any API owner charge per request. Buyers pay in USDC without accounts." },
      validate: (q) => { if (str(q.text, 8000).trim().length >= 10) return null; if (q.url) { const u = checkProviderUrl(str(q.url, 500)); return u.ok ? null : `url: ${u.reason}`; } return "give text (10 to 8000 characters) or a public url"; },
      handler: async (q) => {
        if (str(q.text, 8000).trim().length >= 10) return analyzeDocument(str(q.text, 8000));
        const got = await safeGet(str(q.url, 500), d.net, { maxBytes: 256 * 1024 });
        if (!got.ok) throw new UpstreamError(got.error);
        if (!/^(text\/|application\/json)/i.test(got.contentType)) throw new UpstreamError("url must return text, HTML, Markdown or JSON");
        return analyzeDocument(got.body.toString("utf8"));
      },
    },
    {
      path: "/v1/translate", category: "research", name: "Translation", baseMicro: 2_000,
      description: d.translateUrl ? "Translate text (up to 500 characters) with a LibreTranslate-compatible server" : "Translate common phrases (offline phrasebook; set TRANSLATE_API_URL for free text)",
      example: { text: "Thank you", to: "es", from: "en" },
      validate: (q) => {
        const to = str(q.to, 5), text = str(q.text, 600);
        if (!LANGS.includes(to)) return `to must be one of: ${LANGS.join(", ")}`;
        if (!text.trim() || text.length > 500) return "text must be 1 to 500 characters";
        if (!d.translateUrl && (str(q.from, 5) || "en") === "en" && !phrasebookTranslate(text, to)) return `offline mode knows only these phrases: ${Object.keys(PHRASEBOOK).join(", ")}`;
        if (!d.translateUrl && (str(q.from, 5) || "en") !== "en") return "offline mode translates from English only";
        return null;
      },
      handler: async (q) => {
        const text = str(q.text, 500), to = str(q.to, 5), from = str(q.from, 5) || "en";
        if (!d.translateUrl) return { translation: phrasebookTranslate(text, to), from, to, method: "offline phrasebook" };
        let res: Response;
        try { res = await d.fetch(d.translateUrl.replace(/\/$/, "") + "/translate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: text, source: from, target: to, format: "text", ...(d.translateKey ? { api_key: d.translateKey } : {}) }), signal: AbortSignal.timeout(8000) }); }
        catch { throw new UpstreamError("translation server did not answer"); }
        if (!res.ok) throw new UpstreamError(`translation server answered HTTP ${res.status}`);
        const j: any = await res.json();
        if (typeof j.translatedText !== "string") throw new UpstreamError("translation server returned an unexpected answer");
        return { translation: j.translatedText, from, to, method: "LibreTranslate-compatible server" };
      },
    },
  ];
}
