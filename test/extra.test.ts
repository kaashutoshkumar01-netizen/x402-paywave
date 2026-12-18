import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { makeExtraServices, parseWeather, analyzeDocument, guessLanguage, phrasebookTranslate, htmlToText, analyzeImage, type ExtraDeps } from "../src/services-extra.ts";
import { UpstreamError } from "../src/services.ts";

const pub = async () => ["93.184.216.34"];
const jsonRes = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
function deps(over: Partial<ExtraDeps> = {}, f?: (url: string, init?: any) => Response | Promise<Response>): ExtraDeps {
  const fetchFn = (async (u: any, i: any) => f ? f(String(u), i) : jsonRes({})) as unknown as typeof fetch;
  return { fetch: fetchFn, net: { lookup: pub, fetch: fetchFn }, sharp: async () => { throw new Error("no sharp"); }, weatherUrl: "https://wx.example.com/forecast", ...over };
}
const svc = (d: ExtraDeps, path: string) => makeExtraServices(d).find((s) => s.path === path)!;
const rejects = (promise: unknown, expected?: any): Promise<void> => assert.rejects(promise as Promise<unknown>, expected);

test("weather: validation, request URL, parsing and upstream failures", async () => {
  let seen = "";
  const w = svc(deps({}, (u) => { seen = u; return jsonRes({ current: { temperature_2m: 27.4, relative_humidity_2m: 60, wind_speed_10m: 11, weather_code: 2, time: "2026-11-27T12:00" } }); }), "/v1/weather/current");
  assert.ok(w.validate({ city: "Atlantis" })); assert.equal(w.validate({ city: "Bengaluru" }), null); assert.equal(w.validate({ lat: "10", lng: "20" }), null);
  const out: any = await w.handler({ city: "Bengaluru" });
  assert.equal(out.temperatureC, 27.4); assert.equal(out.condition, "partly cloudy"); assert.match(seen, /latitude=12\.9716&longitude=77\.5946/);
  await rejects(svc(deps({}, () => jsonRes({}, 500)), "/v1/weather/current").handler({ city: "Delhi" }), UpstreamError);
  await rejects(svc(deps({}, () => jsonRes({ nothing: 1 })), "/v1/weather/current").handler({ city: "Delhi" }), /no current data/);
  assert.throws(() => parseWeather({}), UpstreamError);
});

test("document analysis: text, markdown, html and language", () => {
  const md = analyzeDocument("# Title\n\nThe quick brown fox jumps over the lazy dog. It is a good day for the fox.\n\nVisit https://example.com or mail a@b.co.");
  assert.equal(md.language, "en"); assert.deepEqual(md.headings, ["Title"]); assert.equal(md.links, 1); assert.equal(md.emails, 1); assert.equal(md.paragraphs, 3);
  assert.equal(analyzeDocument("<html><body><p>Hello <b>big</b> world</p><script>x=1</script></body></html>").format, "html");
  assert.equal(htmlToText("<p>a &amp; b</p><style>p{}</style>"), "a & b");
  assert.equal(guessLanguage("el gato que come en la casa de los perros".split(" ")), "es");
  assert.equal(guessLanguage(["zzz"]), "unknown");
});
test("document service: text, url and refusals", async () => {
  const s = svc(deps({}, () => new Response("Plain text from a url with enough words in it.", { headers: { "content-type": "text/plain" } })), "/v1/documents/analyze");
  assert.ok(s.validate({})); assert.ok(s.validate({ url: "https://127.0.0.1/x" })); assert.equal(s.validate({ text: "long enough text" }), null);
  assert.equal(((await s.handler({ url: "https://docs.example.com/a.txt" })) as any).words, 10);
  const bin = svc(deps({}, () => new Response("x", { headers: { "content-type": "image/png" } })), "/v1/documents/analyze");
  await rejects(bin.handler({ url: "https://docs.example.com/a.png" }), /must return text/);
});

test("translation: offline phrasebook and LibreTranslate-compatible upstream", async () => {
  const off = svc(deps(), "/v1/translate");
  assert.equal(off.validate({ text: "Thank you!", to: "es" }), null);
  assert.match(off.validate({ text: "Where is the station?", to: "es" })!, /offline mode knows only/);
  assert.match(off.validate({ text: "hello", to: "xx" })!, /to must be/);
  assert.equal(((await off.handler({ text: "Thank you!", to: "hi" })) as any).translation, "धन्यवाद");
  assert.equal(phrasebookTranslate("HELLO", "de"), "hallo");
  let body: any = null;
  const up = svc(deps({ translateUrl: "https://lt.example.com/", translateKey: "k" }, (u, i) => { body = { u, b: JSON.parse(i.body) }; return jsonRes({ translatedText: "Hola mundo" }); }), "/v1/translate");
  assert.equal(up.validate({ text: "Hello world, how is it going", to: "es" }), null);
  const r: any = await up.handler({ text: "Hello world", to: "es" });
  assert.equal(r.translation, "Hola mundo"); assert.equal(body.u, "https://lt.example.com/translate"); assert.equal(body.b.target, "es"); assert.equal(body.b.api_key, "k");
  await rejects(svc(deps({ translateUrl: "https://lt.example.com" }, () => jsonRes({ x: 1 })), "/v1/translate").handler({ text: "hi", to: "es" }), /unexpected/);
});

// Real sharp (found in the global node_modules when present) on a real generated image.
let sharpLib: any = null;
try { sharpLib = createRequire(import.meta.url)("sharp"); } catch { /* skipped */ }
test("image analysis with real sharp (skipped when sharp is not installed)", { skip: !sharpLib }, async () => {
  const red = await sharpLib({ create: { width: 40, height: 20, channels: 3, background: { r: 230, g: 10, b: 10 } } }).png().toBuffer();
  const a: any = await analyzeImage(red, sharpLib);
  assert.equal(a.format, "png"); assert.equal(a.width, 40); assert.equal(a.height, 20); assert.equal(a.orientation, "landscape");
  assert.equal(a.palette[0].color, "#ff0000"); assert.equal(a.tone, "dark"); assert.ok(a.palette[0].share > 0.99);
  const white = await sharpLib({ create: { width: 10, height: 10, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  const b: any = await analyzeImage(white, sharpLib);
  assert.equal(b.tone, "bright"); assert.equal(b.orientation, "square");
  await rejects(analyzeImage(Buffer.from("not an image at all"), sharpLib));
  // through the service, with a guarded fetch returning the image
  const img = svc(deps({ sharp: async () => sharpLib }, () => new Response(red, { headers: { "content-type": "image/png" } })), "/v1/media/analyze");
  assert.ok(img.validate({ url: "http://localhost/x.png" }));
  assert.equal(((await img.handler({ url: "https://img.example.com/r.png" })) as any).width, 40);
  await rejects(svc(deps({ sharp: async () => sharpLib }, () => new Response("<html>", { headers: { "content-type": "text/html" } })), "/v1/media/analyze").handler({ url: "https://img.example.com/x" }), UpstreamError);
});

// ---- Object recognition: Node service + the REAL Python classifier (skipped without python/onnxruntime) ----
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { parsePredictions } from "../src/services-extra.ts";

test("classify service: validation, parsing and failure modes (fake classifier)", async () => {
  const img = (ct = "image/jpeg") => new Response(Buffer.from([1, 2, 3]), { headers: { "content-type": ct } });
  let sent: any = null;
  const mk = (clf: (u: string, i: any) => Response, ct?: string) => svc(deps({ classifierUrl: "http://clf.local:8091/", classifierToken: "t" }, (u, i) => (u.includes("/classify") ? (sent = { u, auth: i.headers.authorization, len: i.body.length }, clf(u, i)) : img(ct))), "/v1/media/classify");
  assert.equal(makeExtraServices(deps()).some((s) => s.path === "/v1/media/classify"), false); // off without CLASSIFIER_URL
  const ok = mk(() => jsonRes({ predictions: [{ label: "tabby", score: 0.7 }, { label: "tiger cat", score: 0.2 }] }));
  assert.ok(ok.validate({ url: "https://127.0.0.1/a.jpg" })); assert.equal(ok.validate({ url: "https://img.example.com/a.jpg" }), null);
  const r: any = await ok.handler({ url: "https://img.example.com/a.jpg" });
  assert.equal(r.top, "tabby"); assert.equal(r.confidence, 0.7); assert.equal(sent.u, "http://clf.local:8091/classify"); assert.equal(sent.auth, "Bearer t"); assert.equal(sent.len, 3);
  await rejects(mk(() => jsonRes({}, 500)).handler({ url: "https://img.example.com/a.jpg" }), /HTTP 500/);
  await rejects(mk(() => jsonRes({ error: "x" }, 422)).handler({ url: "https://img.example.com/a.jpg" }), /could not read/);
  await rejects(mk(() => jsonRes({ nope: 1 })).handler({ url: "https://img.example.com/a.jpg" }), /unexpected/);
  await rejects(mk(() => jsonRes({}), "text/html").handler({ url: "https://img.example.com/a.jpg" }), /must return an image/);
  assert.throws(() => parsePredictions({ predictions: [{ label: 1 }] }), UpstreamError);
});

const PAYWAVE_PYTHON = process.env.PAYWAVE_PYTHON || (fs.existsSync(`${process.env.HOME}/.venvs/x402-paywave/bin/python3`) ? `${process.env.HOME}/.venvs/x402-paywave/bin/python3` : "python3");
const HAVE_PY = spawnSync(PAYWAVE_PYTHON, ["-c", "import onnxruntime, PIL, numpy"]).status === 0 && fs.existsSync("classifier/models/mobilenetv2-12.onnx");
test("object recognition end to end with the real MobileNetV2 server", { skip: !HAVE_PY }, async () => {
  const port = 48091;
  const srv = spawn(PAYWAVE_PYTHON, ["server.py"], { cwd: "classifier", env: { ...process.env, PORT: String(port), CLASSIFIER_TOKEN: "tok" }, stdio: "ignore" });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 200)); }
    const cat = fs.readFileSync("classifier/test-images/chelsea.jpg");
    const fakeFetch = (async (u: any, i: any) => (String(u).includes("/classify") ? fetch(u, i) : new Response(cat, { headers: { "content-type": "image/jpeg" } }))) as unknown as typeof fetch;
    const s = svc({ ...deps(), fetch: fakeFetch, net: { lookup: pub, fetch: fakeFetch }, classifierUrl: `http://127.0.0.1:${port}`, classifierToken: "tok" }, "/v1/media/classify");
    const r: any = await s.handler({ url: "https://photos.example.com/cat.jpg" });
    assert.match(r.predictions.map((p: any) => p.label).join(" ").toLowerCase(), /cat|tabby|lynx|tiger/);
    assert.ok(r.confidence > 0.1 && r.confidence <= 1);
    const wrongToken = svc({ ...deps(), fetch: fakeFetch, net: { lookup: pub, fetch: fakeFetch }, classifierUrl: `http://127.0.0.1:${port}`, classifierToken: "bad" }, "/v1/media/classify");
    await rejects(wrongToken.handler({ url: "https://photos.example.com/cat.jpg" }), /HTTP 401/);
  } finally { srv.kill(); }
});
