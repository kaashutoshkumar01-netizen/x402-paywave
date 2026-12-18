import test from "node:test";
import assert from "node:assert/strict";
import { Assistant, AssistantError, checkSvg, validateMessages, systemPrompt, LIMITS, type Fetch } from "../src/assistant.ts";

function fake(reply: any, status = 200) {
  const calls: any[] = [];
  const f: Fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return { ok: status < 400, status, json: async () => reply }; };
  return { f, calls };
}
const ok = (t: string) => ({ content: [{ type: "text", text: t }] });
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><circle cx="400" cy="250" r="80" fill="teal"/></svg>';

test("chat sends the right request to Claude and returns the text; key only in the header", async () => {
  const { f, calls } = fake(ok("Open the Pay page to start."));
  const a = new Assistant({ apiKey: "sk-test", fetchImpl: f });
  const r = await a.chat([{ role: "user", content: "How do I pay?" }], { network: "Hardhat 31338", chainId: 31338, local: true });
  assert.equal(r.reply, "Open the Pay page to start."); assert.equal(r.mode, "ai");
  const c = calls[0];
  assert.equal(c.url, "https://api.anthropic.com/v1/messages");
  assert.equal(c.init.headers["x-api-key"], "sk-test"); assert.equal(c.init.headers["anthropic-version"], "2023-06-01");
  assert.equal(c.body.model, "claude-sonnet-5-5"); assert.equal(c.body.max_tokens, LIMITS.maxTokens);
  assert.ok(!JSON.stringify(c.body).includes("sk-test"));
  assert.match(c.body.system, /Hardhat 31338/); assert.match(c.body.system, /TEST-TOKEN/);
});
test("chat answers general questions too: nothing restricts the topic", () => {
  assert.match(systemPrompt(), /ANY question, project-related or not/);
  assert.match(systemPrompt(), /private keys or seed phrases/);
});
test("input validation: empty, wrong role, too long, too many, must start and end with user", () => {
  for (const bad of [null, [], "hi", [{ role: "system", content: "x" }], [{ role: "user", content: "  " }], [{ role: "user" }],
    [{ role: "user", content: "x".repeat(LIMITS.maxMessageChars + 1) }], Array(LIMITS.maxMessages + 1).fill({ role: "user", content: "a" }),
    [{ role: "assistant", content: "hi" }], [{ role: "user", content: "a" }, { role: "assistant", content: "b" }]])
    assert.throws(() => validateMessages(bad), (e: any) => e instanceof AssistantError && e.status === 400);
  assert.equal(validateMessages([{ role: "user", content: " hi " }])[0].content, "hi");
});
test("provider errors become friendly messages; the key problem names the owner, nothing leaks", async () => {
  for (const [st, re, code] of [[401, /rejected this server's key/, 502], [429, /busy/, 503], [500, /had a problem/, 502]] as const) {
    const a = new Assistant({ apiKey: "sk-secret", fetchImpl: fake({ error: { message: "sk-secret echo" } }, st).f });
    await assert.rejects(() => a.chat([{ role: "user", content: "hi" }]), (e: any) => re.test(e.message) && e.status === code && !e.message.includes("sk-secret"));
  }
  await assert.rejects(() => new Assistant({ apiKey: "k", fetchImpl: fake({ content: [] }).f }).chat([{ role: "user", content: "hi" }]), /empty answer/);
  await assert.rejects(() => new Assistant({ apiKey: "k", fetchImpl: async () => { throw new Error("ECONNRESET"); } }).chat([{ role: "user", content: "hi" }]), /Could not reach/);
});
test("no key: basic mode answers Paywave questions from built-in text; drawing is off; no network call", async () => {
  const { f, calls } = fake(ok("x")); const a = new Assistant({ fetchImpl: f });
  const c = a.config(); assert.deepEqual([c.chat, c.mode, c.illustrate, c.image, c.video, c.model], [true, "basic", false, false, false, null]);
  const r = await a.chat([{ role: "user", content: "How do I verify a receipt?" }]);
  assert.equal(r.mode, "basic"); assert.match(r.reply, /SHA-256/); assert.equal(calls.length, 0);
  assert.match((await a.chat([{ role: "user", content: "who won the world cup" }])).reply, /Basic mode/);
  await assert.rejects(() => a.illustrate("a cat"), /not set up/); assert.equal(calls.length, 0);
});
test("daily call cap protects the API bill and resets next day", async () => {
  let now = Date.UTC(2026, 11, 11); const a = new Assistant({ apiKey: "k", fetchImpl: fake(ok("hi")).f, dailyCalls: 2, now: () => now });
  const m = [{ role: "user" as const, content: "hi" }];
  await a.chat(m); await a.chat(m); await assert.rejects(() => a.chat(m), (e: any) => e.status === 429);
  now += 86_400_000; await a.chat(m);
});
test("illustrate returns a checked SVG, also when the model wraps it in text", async () => {
  const a = new Assistant({ apiKey: "k", fetchImpl: fake(ok("Here you go:\n```svg\n" + SVG + "\n```")).f });
  assert.equal((await a.illustrate("a teal circle")).svg, SVG);
  await assert.rejects(() => a.illustrate(""), /Describe/); await assert.rejects(() => a.illustrate("x".repeat(501)), /under 500/);
});
test("unsafe SVG is refused, never repaired", () => {
  const wrap = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
  for (const inner of ["<script>alert(1)</script>", '<circle onclick="x()"/>', '<foreignObject><div/></foreignObject>', '<image href="https://evil/x.png"/>',
    '<a href="https://evil">x</a>', '<rect style="fill:url(https://evil/a)"/>', '<use href="data:text/html,hi"/>', "<style>@import 'https://evil';</style>", '<a xlink:href="javascript:alert(1)">x</a>'])
    assert.throws(() => checkSvg(wrap(inner)), (e: any) => e instanceof AssistantError && e.status === 502, inner);
  assert.throws(() => checkSvg("no picture here"), /did not return a picture/);
  assert.throws(() => checkSvg(wrap("x".repeat(LIMITS.svgMaxChars))), /too large/);
  assert.match(checkSvg("<svg><circle/></svg>"), /xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.doesNotThrow(() => checkSvg(wrap('<use href="#a"/><defs><circle id="a"/></defs><animate attributeName="r" from="1" to="9" dur="1s"/>')));
});
test("photo image generation: off by default; with a provider returns base64 or https url only", async () => {
  await assert.rejects(() => new Assistant({ apiKey: "k" }).image("a cat"), /not set up/);
  const mk = (data: any, st = 200) => new Assistant({ apiKey: "k", imageUrl: "https://img.example/v1/images/generations", imageKey: "ik", imageModel: "m", fetchImpl: fake(data, st).f });
  assert.equal((await mk({ data: [{ b64_json: "QUJD" }] }).image("a cat")).src, "data:image/png;base64,QUJD");
  assert.equal((await mk({ data: [{ url: "https://cdn.example/a.png" }] }).image("a cat")).src, "https://cdn.example/a.png");
  await assert.rejects(() => mk({ data: [{ url: "http://x/a.png" }] }).image("a cat"), /nothing usable/);
  await assert.rejects(() => mk({ data: [{ b64_json: "<script>" }] }).image("a cat"), /nothing usable/);
  await assert.rejects(() => mk({}, 500).image("a cat"), /could not make/);
  const { f, calls } = fake({ data: [{ b64_json: "QUJD" }] });
  await new Assistant({ apiKey: "k", imageUrl: "https://img.example/g", imageKey: "ik", fetchImpl: f }).image("a cat");
  assert.equal(calls[0].init.headers.authorization, "Bearer ik");
});
test("video is not offered and the config says so", () => assert.equal(new Assistant({ apiKey: "k" }).config().video, false));

test("basic mode picks the right answer for each main topic and is English only", async () => {
  const a = new Assistant({});
  const ask = async (q: string) => (await a.chat([{ role: "user", content: q }])).reply;
  assert.match(await ask("how does a seller publish an api"), /Provider/);
  assert.match(await ask("my payment is pending, what now"), /Pending means/);
  assert.match(await ask("how do refunds work?"), /refund is a new transfer/);
  assert.match(await ask("explain blockchain"), /Merkle/);
  assert.match(await ask("is this real money"), /test tokens only/i);
  assert.match(await ask("asdf qwer"), /Basic mode/);
});

test("Groq and Gemini (free tiers) use the OpenAI chat format with a Bearer key; the answer is read from choices", async () => {
  for (const [provider, url, model] of [["groq", "https://api.groq.com/openai/v1/chat/completions", "openai/gpt-oss-120b"], ["gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini-3.8-flash"]] as const) {
    const { f, calls } = fake({ choices: [{ message: { role: "assistant", content: "Use the Pay page." } }] });
    const a = new Assistant({ provider, apiKey: "free-key", fetchImpl: f });
    const r = await a.chat([{ role: "user", content: "How do I pay?" }], { network: "Hardhat 31338" });
    assert.deepEqual([r.reply, r.mode], ["Use the Pay page.", "ai"]);
    const c = calls[0];
    assert.equal(c.url, url); assert.equal(c.init.headers.authorization, "Bearer free-key"); assert.equal(c.init.headers["x-api-key"], undefined);
    assert.equal(c.body.model, model);
    assert.equal(c.body.messages[0].role, "system"); assert.match(c.body.messages[0].content, /Hardhat 31338/);
    assert.deepEqual(c.body.messages[1], { role: "user", content: "How do I pay?" });
    assert.ok(!JSON.stringify(c.body).includes("free-key"));
    assert.equal(a.config().provider, provider === "groq" ? "Groq" : "Google Gemini");
  }
});
test("free-provider errors: bad key, rate limit (common on free tiers), empty answer", async () => {
  const mk = (data: any, st: number) => new Assistant({ provider: "groq", apiKey: "k", fetchImpl: fake(data, st).f });
  const m = [{ role: "user" as const, content: "hi" }];
  await assert.rejects(() => mk({}, 401).chat(m), /rejected this server's key/);
  await assert.rejects(() => mk({}, 429).chat(m), /busy/);
  await assert.rejects(() => mk({ choices: [] }, 200).chat(m), /empty answer/);
});
test("drawing works through a free provider too, with the same SVG safety check", async () => {
  const good = new Assistant({ provider: "gemini", apiKey: "k", fetchImpl: fake({ choices: [{ message: { content: SVG } }] }).f });
  assert.equal((await good.illustrate("a circle")).svg, SVG);
  const bad = new Assistant({ provider: "gemini", apiKey: "k", fetchImpl: fake({ choices: [{ message: { content: '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>' } }] }).f });
  await assert.rejects(() => bad.illustrate("x"), /unsafe/);
});
