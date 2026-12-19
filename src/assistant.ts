import { basicAnswer, BASIC_NOTE } from "./assistant-faq.ts";

// Paywave assistant: (AI provider (Groq, Google Gemini or Anthropic)) behind the seller server. The API key never reaches the browser.
// Chat answers anything (project questions first, general questions too). "Illustrate" asks Claude for an SVG picture,
// checked here before it is shown. Real image generation needs a separate provider and is optional (IMAGE_API_*).
// Video: there is no video provider. "Video generation" = the AI draws a 5-second animated SVG (illustrate) and the BROWSER records it to a WebM clip. Not photo-realistic.

export type Msg = { role: "user" | "assistant"; content: string };
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
export type Provider = "anthropic" | "groq" | "gemini";
// Groq and Google Gemini both offer a free tier and speak the OpenAI chat-completions format. Anthropic is paid.
export const PROVIDERS: Record<Provider, { url: string; model: string; label: string }> = {
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.3-70b-versatile", label: "Groq" },
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", model: "gemini-3.8-flash", label: "Google Gemini" },
  anthropic: { url: "https://api.anthropic.com/v1/messages", model: "claude-sonnet-5-5", label: "Anthropic Claude" },
};
export type ProviderCfg = { provider: Provider; apiKey: string; model?: string };
export type AssistantOptions = {
  providers?: ProviderCfg[]; // ordered: the first is tried first, the next ones only if it fails
  provider?: Provider; apiKey?: string; model?: string; fetchImpl?: Fetch; dailyCalls?: number; timeoutMs?: number;
  imageUrl?: string; imageKey?: string; imageModel?: string; now?: () => number;
};
export class AssistantError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

export const LIMITS = { maxMessages: 20, maxMessageChars: 4000, maxTotalChars: 20000, maxTokens: 1500, svgMaxChars: 60000, promptMaxChars: 500 };

export type Features = { anchorBlocks: boolean; onchainReceipts: boolean; chainPay: boolean; signedReceipts: boolean; database: boolean; cluster?: boolean };
export type PromptCtx = { network?: string; chainId?: number; local?: boolean; earningsNote?: string; features?: Features };

// Everything in FACTS is checked against the code (see docs/ASSISTANT.md). Keep it in step with the code: a wrong claim here is a wrong answer in the demo.
const FACTS = [
  "FACTS about Paywave (answer only from these; if something is not listed, say you are not sure and point to the Docs or Security page):",
  "- It is a TEST project: test USDC on test networks only (a local Hardhat or Foundry anvil chain, a private chain, Base Sepolia, or Ethereum Sepolia). No real money. The server refuses real-money networks for Pay Now.",
  "- Trust and proof: /trust.html ranks provider APIs by delivery-anchored trust (old, real-money, multi-provider wallets count; fresh-wallet spam, self-payments and provider rings are discounted). Every paid answer carries a signed X-Paywave-Binding header tying payer, request, exact answer and payment together. The server re-reads the chain for each settlement (/settlements/verification). The buyer script checks an agent policy before it signs. See docs/TRUST-AND-PROOF.md. Trust makes manipulation cost money and time; it does not make it impossible.",
  "- Niche: Paywave is aimed at student developers and their AI agents (India); /students.html shows prices in USD and approximate INR, spending caps, dispute path and trust. docs/NICHE.md, docs/PILOT-PLAN.md. docs/TRUST-COMPARISON.md compares the trust score with call-count, volume and a TraceRank-style baseline on synthetic data; a new honest provider ranks last under every method (known weakness).",
  "- Monitoring: /status (page) and /status.json show server, database, chain, facilitator, ledger and payment health; /health is liveness; ALERT_WEBHOOK_URL sends alerts to Slack/Discord. Testers send feedback at /feedback.html. See docs/MONITORING.md, docs/USER-TESTING.md, docs/THREAT-MODEL.md.",
  "- Ethereum Sepolia (NETWORK=eip155:11155111) works only with a self-hosted facilitator (`npm run facilitator`), because the public x402.org facilitator does not support it. Foundry: `npm run foundry:up` (anvil + forge script deploy), `npm run foundry:test`. Docs: docs/ETHEREUM-SEPOLIA.md, docs/FOUNDRY.md.",
  "- Paid API calls use x402: the buyer calls an API, gets HTTP 402 with the price, signs a USDC payment authorization (EIP-3009) with the wallet, repeats the call, and the server verifies and settles the payment before returning the data.",
  "- Pay Now (a card on the Dashboard) sends a small test-USDC transfer, with MetaMask or the server's automatic test wallet. Limits: $0.001 to $0.02 per payment and $0.10 per day. A payment is Paid (confirmed on chain, has a transaction hash), Pending (sent, not confirmed yet; counted only when it confirms) or Not paid (rejected, no money moved).",
  "- Every paid call is written to an audit ledger: a hash-chained list of entries sealed into blocks (about every 5 entries), each block with a Merkle root, so one payment can be proven to be inside a block. The ledger is stored by the Paywave server (a file, or a database if configured). It is TAMPER-EVIDENT (the Security page checks the chain and shows a change being detected). It is NOT immutable and is NOT itself a blockchain.",
  "- Block roots and per-call receipts are written to the ReceiptLog smart contract on chain ONLY if the server owner turned that on (ANCHOR_BLOCKS and an on-chain receipt contract). Do not say they are on chain unless the server status below says so.",
  "- A receipt commitment is SHA-256(nonce bytes + exact response body). Verify a Receipt on the Dashboard recomputes it: it proves the response was not changed after the receipt, not that the data is correct.",
  "- Receipts & Proof lists Pay Now payments with status, transaction hash, block and ledger entry; Verify on chain asks the chain again and confirms the exact transfer.",
  "- Disputes & refunds: within 30 days of a payment that is already sealed in a ledger block, the paying wallet signs a request (no gas). A refund is a new transfer from the seller wallet back to the payer; it happens only if approved. Do not promise refunds.",
  "- Providers (sellers): create an account (password of 10 or more characters with letters and digits; 5 sign-ups per hour per address), publish an API URL with a price, and see earnings on the Dashboard. The Earnings check card compares verified revenue, the ledger, the payment log and on-chain transfers.",
  "- Several Paywave servers can run against one PostgreSQL database (cluster mode): they share the ledger, the provider registry and the settlement log under a database lock, and one leader server runs the background jobs. This helps availability. It is NOT a decentralized network: one operator runs all the servers.",
  "- Anyone can check anchored block roots against the ReceiptLog contract with the standalone verifier (npm run verify:anchors), without trusting the server, but only if the owner enabled anchoring. Payments are settled by a facilitator the owner chooses; more than one can be listed so another takes over if one is down.",
  "- Paywave includes a teaching simulation of a multi-node blockchain (mempool, Proof of Work, Proof of Stake, every node checking blocks itself). Witness nodes can keep independent copies of the ledger. Neither makes the live service a decentralized network.",
  "- Not implemented or not guaranteed: mainnet payments, an external security audit, immutable storage, a fully decentralized network, automatic refunds, photo-realistic or long AI video. Never claim these.",
  "- Video generation in the Assistant (+ menu): the AI draws a short animated picture and the browser records about 5 seconds of it as a silent WebM clip. It needs the AI key and a browser that can record (Chrome, Edge, Firefox). It is not photo-realistic video. The + menu also has file upload (text files only), image generation, design-system styles and built-in plugins (live prices, system status, trust leaderboard, verify a transaction); the language button sets voice typing and the answer language.",
].join("\n");

export function systemPrompt(ctx: PromptCtx = {}): string {
  const f = ctx.features;
  const on = (b: boolean) => (b ? "ON" : "OFF");
  return [
    "You are the Paywave Assistant, built into the Paywave website (an x402 pay-per-request API marketplace). You help buyers, sellers (providers) and anyone else.",
    "Be warm, clear and concrete. Always reply in the same language the user writes in (English, Hindi, Hinglish, or any other); if they switch language, switch with them. Keep answers short unless asked for detail.",
    "Format replies in simple Markdown: **bold** for key terms, short ### headings only for longer answers, - lists, numbered steps, and tables with | pipes when comparing. Never put backslashes before * # or |.",
    "You may answer ANY question, project-related or not (study help, coding, writing, maths, general knowledge). For things you cannot know (live prices, news, this server's private data) say so plainly.",
    FACTS,
    "Pages: Dashboard (stats, Pay Now, earnings check, settlements, wallet, Verify a Receipt), Developer Console (API explorer: see a price and the 402 answer), Marketplace (browse APIs), Receipts & Proof, Docs, Assistant, Provider (sellers), Disputes & refunds, Security (verify the ledger). Buyers: connect MetaMask to the network shown on the Dashboard.",
    "Safety rules: Never ask for or accept private keys or seed phrases; if the user pastes one, tell them to stop sharing it and treat that wallet as compromised. You cannot move money, open disputes or approve refunds yourself; explain the steps and point to the right page. Do not give financial or legal advice as certainty. Never invent features, numbers or settings; if unsure, say so.",
    ctx.network ? `This server right now: network ${ctx.network}${ctx.chainId ? " (chain " + ctx.chainId + ")" : ""}${ctx.local ? ", a local test chain" : ""}.` : "",
    f ? `Server status: Pay Now ${on(f.chainPay)}; ledger anchored on chain ${on(f.anchorBlocks)}; on-chain per-call receipts ${on(f.onchainReceipts)}; signed receipts ${on(f.signedReceipts)}; database ${f.database ? "ON" : "OFF (ledger in a file)"}; multi-server cluster ${on(!!f.cluster)}.` : "",
    ctx.earningsNote ? `Earnings check says: ${ctx.earningsNote}` : "",
  ].filter(Boolean).join("\n");
}

export function validateMessages(m: unknown): Msg[] {
  if (!Array.isArray(m) || m.length === 0) throw new AssistantError(400, "Send at least one message.");
  if (m.length > LIMITS.maxMessages) throw new AssistantError(400, `Too many messages (max ${LIMITS.maxMessages}). Start a new chat.`);
  let total = 0; const out: Msg[] = [];
  for (const x of m) {
    if (!x || typeof x !== "object" || (x as any).role !== "user" && (x as any).role !== "assistant" || typeof (x as any).content !== "string") throw new AssistantError(400, "Each message needs a role (user or assistant) and text content.");
    const content = (x as any).content.trim();
    if (!content) throw new AssistantError(400, "Messages cannot be empty.");
    if (content.length > LIMITS.maxMessageChars) throw new AssistantError(400, `A message is too long (max ${LIMITS.maxMessageChars} characters).`);
    total += content.length; out.push({ role: (x as any).role, content });
  }
  if (total > LIMITS.maxTotalChars) throw new AssistantError(400, "The conversation is too long. Start a new chat.");
  if (out[0].role !== "user" || out[out.length - 1].role !== "user") throw new AssistantError(400, "The conversation must start and end with a user message.");
  return out;
}

// An SVG from a model is untrusted. Refuse (never "repair") anything that could run code or load something from outside.
export function checkSvg(raw: string): string {
  const a = raw.indexOf("<svg"), b = raw.lastIndexOf("</svg>");
  if (a < 0 || b < 0) throw new AssistantError(502, "The assistant did not return a picture. Try again with a simpler request.");
  const svg = raw.slice(a, b + 6);
  if (svg.length > LIMITS.svgMaxChars) throw new AssistantError(502, "The picture was too large. Ask for something simpler.");
  const bad = /<\s*(script|foreignObject|iframe|object|embed|image|audio|video|link|meta|style\b[^>]*@import)|\son[a-z]+\s*=|javascript:|data:text\/html|@import|url\(\s*["']?\s*(https?:|\/\/)|(?:xlink:)?href\s*=\s*["']\s*(?!#)/i;
  if (bad.test(svg)) throw new AssistantError(502, "The picture contained something unsafe and was blocked. Try again.");
  if (!/^<svg[^>]*\sxmlns=/.test(svg)) return svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  return svg;
}

export class Assistant {
  private o: Required<Pick<AssistantOptions, "dailyCalls" | "timeoutMs">> & AssistantOptions;
  private list: Required<ProviderCfg>[];
  private day = ""; private used = 0;
  constructor(o: AssistantOptions) {
    const given: ProviderCfg[] = o.providers ?? (o.apiKey ? [{ provider: o.provider ?? "anthropic", apiKey: o.apiKey, model: o.model }] : []);
    this.list = given.filter((p) => p.apiKey).map((p) => ({ provider: p.provider, apiKey: p.apiKey, model: p.model || PROVIDERS[p.provider].model }));
    // With a fallback, each service gets less time so the user is not kept waiting for two full timeouts.
    this.o = { dailyCalls: 300, timeoutMs: this.list.length > 1 ? 25_000 : 45_000, ...o };
  }
  get chatEnabled() { return this.list.length > 0; }
  get imageEnabled() { return !!(this.o.imageUrl && this.o.imageKey); }
  config() { return { chat: true, mode: this.chatEnabled ? "ai" : "basic", note: this.chatEnabled ? null : BASIC_NOTE, illustrate: this.chatEnabled, image: this.imageEnabled, video: this.chatEnabled, model: this.list[0]?.model ?? null, provider: this.list[0] ? PROVIDERS[this.list[0].provider].label : null, fallback: this.list.slice(1).map((c) => PROVIDERS[c.provider].label) }; }

  private budget() {
    const today = new Date((this.o.now ?? Date.now)()).toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.used = 0; }
    if (this.used >= this.o.dailyCalls) throw new AssistantError(429, "The assistant has reached today's limit. Please try again tomorrow.");
    this.used++;
  }
  private async post(url: string, headers: Record<string, string>, body: unknown) {
    const f: Fetch = this.o.fetchImpl ?? ((u, i) => fetch(u, i) as any);
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), this.o.timeoutMs);
    try { return await f(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: ctl.signal }); }
    catch (e) { throw new AssistantError(504, (e as Error).name === "AbortError" ? "The assistant took too long. Try again." : "Could not reach the AI service. Try again in a moment."); }
    finally { clearTimeout(t); }
  }
  // Try one provider. Throws AssistantError when it fails (bad key, rate limit, server error, timeout, empty answer).
  private async askOne(c: Required<ProviderCfg>, system: string, messages: Msg[], maxTokens: number): Promise<string> {
    const P = PROVIDERS[c.provider], anthropic = c.provider === "anthropic";
    const r = anthropic
      ? await this.post(P.url, { "x-api-key": c.apiKey, "anthropic-version": "2023-06-01" }, { model: c.model, max_tokens: maxTokens, system, messages })
      : await this.post(P.url, { authorization: `Bearer ${c.apiKey}` }, { model: c.model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, ...messages] });
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) throw new AssistantError(502, "The AI service rejected this server's key. The owner must check the AI key in .env.");
      if (r.status === 429 || r.status === 529) throw new AssistantError(503, "The AI service is busy. Try again in a moment.");
      throw new AssistantError(502, "The AI service had a problem. Try again.");
    }
    const d = await r.json().catch(() => null);
    const text = anthropic
      ? (Array.isArray(d?.content) ? d.content.filter((b: any) => b?.type === "text").map((b: any) => String(b.text)).join("\n").trim() : "")
      : (typeof d?.choices?.[0]?.message?.content === "string" ? d.choices[0].message.content.trim() : "");
    if (!text) throw new AssistantError(502, "The assistant returned an empty answer. Try again.");
    return text;
  }
  // One user request = one budget unit, however many providers are tried. Providers are tried in order; the first answer wins.
  private async ask(system: string, messages: Msg[], maxTokens: number): Promise<{ text: string; provider: string }> {
    if (!this.chatEnabled) throw new AssistantError(503, "The assistant is not set up on this server (no AI key is set).");
    this.budget();
    let last: AssistantError | null = null;
    for (let i = 0; i < this.list.length; i++) {
      const c = this.list[i];
      try { return { text: await this.askOne(c, system, messages, maxTokens), provider: PROVIDERS[c.provider].label }; }
      catch (e) {
        if (!(e instanceof AssistantError)) throw e;
        last = e;
        console.error(`[assistant] ${c.provider} failed (${e.status}); ${i + 1 < this.list.length ? "trying " + this.list[i + 1].provider : "no more providers"}`); // never log keys or prompts
      }
    }
    throw this.list.length > 1 ? new AssistantError(503, "The AI services are busy or unavailable right now. Try again in a moment.") : last!;
  }
  async chat(messages: unknown, ctx: PromptCtx = {}): Promise<{ reply: string; mode: "ai" | "basic"; provider?: string }> {
    const m = validateMessages(messages);
    if (!this.chatEnabled) return { reply: basicAnswer(m[m.length - 1].content), mode: "basic" };
    const a = await this.ask(systemPrompt(ctx), m, LIMITS.maxTokens);
    return { reply: a.text, mode: "ai", provider: a.provider };
  }
  async illustrate(prompt: unknown): Promise<{ svg: string }> {
    const p = typeof prompt === "string" ? prompt.trim() : "";
    if (!p) throw new AssistantError(400, "Describe the picture you want.");
    if (p.length > LIMITS.promptMaxChars) throw new AssistantError(400, `Keep the description under ${LIMITS.promptMaxChars} characters.`);
    const sys = "You draw. Reply with ONE self-contained SVG and nothing else: viewBox 0 0 800 500, xmlns set, no scripts, no external links or images, no fonts that need loading. Use clear shapes, good colours and short text labels. Simple CSS or SMIL animation is allowed only when the user asks for motion. Do not copy any real logo, character or artwork.";
    return { svg: checkSvg((await this.ask(sys, [{ role: "user", content: p }], 4000)).text) };
  }
  async image(prompt: unknown): Promise<{ src: string }> {
    if (!this.imageEnabled) throw new AssistantError(503, "Photo-style image generation is not set up on this server (IMAGE_API_URL and IMAGE_API_KEY). Use Illustrate for a drawn picture.");
    const p = typeof prompt === "string" ? prompt.trim() : "";
    if (!p) throw new AssistantError(400, "Describe the image you want.");
    if (p.length > LIMITS.promptMaxChars) throw new AssistantError(400, `Keep the description under ${LIMITS.promptMaxChars} characters.`);
    this.budget();
    const r = await this.post(this.o.imageUrl!, { authorization: `Bearer ${this.o.imageKey}` }, { model: this.o.imageModel || undefined, prompt: p, n: 1, size: "1024x1024" });
    if (!r.ok) { console.error(`[assistant] image provider status ${r.status}`); throw new AssistantError(502, "The image service could not make that picture. Try a different description."); }
    const d = await r.json().catch(() => null); const x = d?.data?.[0];
    if (typeof x?.b64_json === "string" && /^[A-Za-z0-9+/=]+$/.test(x.b64_json)) return { src: "data:image/png;base64," + x.b64_json };
    if (typeof x?.url === "string" && /^https:\/\//.test(x.url)) return { src: x.url };
    throw new AssistantError(502, "The image service returned nothing usable.");
  }
}
