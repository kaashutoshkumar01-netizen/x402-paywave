import { basicAnswer, BASIC_NOTE } from "./assistant-faq.ts";

// Paywave assistant: (AI provider (Groq, Google Gemini or Anthropic)) behind the seller server. The API key never reaches the browser.
// Chat answers anything (project questions first, general questions too). "Illustrate" asks Claude for an SVG picture,
// checked here before it is shown. Real image generation needs a separate provider and is optional (IMAGE_API_*).
// Video generation is not offered: Claude cannot make video and no video provider is wired in.

export type Msg = { role: "user" | "assistant"; content: string };
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;
export type Provider = "anthropic" | "groq" | "gemini";
// Groq and Google Gemini both offer a free tier and speak the OpenAI chat-completions format. Anthropic is paid.
export const PROVIDERS: Record<Provider, { url: string; model: string; label: string }> = {
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", model: "openai/gpt-oss-120b", label: "Groq" },
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", model: "gemini-3.8-flash", label: "Google Gemini" },
  anthropic: { url: "https://api.anthropic.com/v1/messages", model: "claude-sonnet-5-5", label: "Anthropic Claude" },
};
export type AssistantOptions = {
  provider?: Provider; apiKey?: string; model?: string; fetchImpl?: Fetch; dailyCalls?: number; timeoutMs?: number;
  imageUrl?: string; imageKey?: string; imageModel?: string; now?: () => number;
};
export class AssistantError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

export const LIMITS = { maxMessages: 20, maxMessageChars: 4000, maxTotalChars: 20000, maxTokens: 1500, svgMaxChars: 60000, promptMaxChars: 500 };

export function systemPrompt(ctx: { network?: string; chainId?: number; local?: boolean; earningsNote?: string } = {}): string {
  return [
    "You are the Paywave Assistant, built into the Paywave website (an x402 pay-per-request API marketplace). You help buyers, sellers (providers) and anyone else.",
    "Be warm, clear and concrete. Always reply in the same language the user writes in (English, Hindi, Hinglish, or any other); if they switch language, switch with them. Keep answers short unless asked for detail; use short lists only when they help.",
    "You may answer ANY question, project-related or not (study help, coding, writing, maths, general knowledge). For things you cannot know (live prices, news) say so plainly.",
    "About Paywave: a buyer calls an API, gets HTTP 402 with a price, pays test USDC (EIP-3009 signature or a ChainPay transfer), and gets the data plus a receipt. Every paid call is written to a hash-chained Merkle audit ledger; the receipt commitment is SHA-256(nonce bytes + response body) and can be checked on the Receipts & Proof page and the Verify a Receipt box on the Dashboard.",
    "Pages: Dashboard (stats, earnings check, settlements, wallet), Pay (Pay Now with MetaMask or the automatic test wallet), Marketplace (browse APIs), Receipts & Proof (tx hash, block, Verify on chain), Docs, Provider (sellers sign up and publish APIs), Disputes & refunds (signed by the paying wallet, within 30 days), Security.",
    "Sellers: create a provider account (password 10+ characters with letters and digits), publish an API URL with a price, earnings appear after payments settle. Buyers: connect MetaMask to the network shown on the Dashboard, then use Pay.",
    "Safety rules: this is a TEST-TOKEN project. Never say real money is involved. Never ask for or accept private keys or seed phrases; if the user pastes one, tell them to stop sharing it and treat that wallet as compromised. You cannot move money, open disputes or approve refunds yourself; explain the steps and point to the right page. Do not give financial or legal advice as certainty.",
    ctx.network ? `Right now this server uses ${ctx.network}${ctx.chainId ? " (chain " + ctx.chainId + ")" : ""}${ctx.local ? ", a local test chain" : ""}.` : "",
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
  private o: Required<Pick<AssistantOptions, "model" | "dailyCalls" | "timeoutMs" | "provider">> & AssistantOptions;
  private day = ""; private used = 0;
  constructor(o: AssistantOptions) {
    const provider = o.provider ?? "anthropic";
    this.o = { dailyCalls: 300, timeoutMs: 45_000, ...o, provider, model: o.model || PROVIDERS[provider].model };
  }
  get chatEnabled() { return !!this.o.apiKey; }
  get imageEnabled() { return !!(this.o.imageUrl && this.o.imageKey); }
  config() { return { chat: true, mode: this.chatEnabled ? "ai" : "basic", note: this.chatEnabled ? null : BASIC_NOTE, illustrate: this.chatEnabled, image: this.imageEnabled, video: false, model: this.chatEnabled ? this.o.model : null, provider: this.chatEnabled ? PROVIDERS[this.o.provider].label : null }; }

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
  private async ask(system: string, messages: Msg[], maxTokens: number): Promise<string> {
    if (!this.chatEnabled) throw new AssistantError(503, "The assistant is not set up on this server (no AI key is set).");
    this.budget();
    const P = PROVIDERS[this.o.provider], anthropic = this.o.provider === "anthropic";
    const r = anthropic
      ? await this.post(P.url, { "x-api-key": this.o.apiKey!, "anthropic-version": "2023-06-01" }, { model: this.o.model, max_tokens: maxTokens, system, messages })
      : await this.post(P.url, { authorization: `Bearer ${this.o.apiKey}` }, { model: this.o.model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, ...messages] });
    if (!r.ok) {
      console.error(`[assistant] provider status ${r.status}`); // never log the key or the prompt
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
  async chat(messages: unknown, ctx: Parameters<typeof systemPrompt>[0] = {}): Promise<{ reply: string; mode: "ai" | "basic" }> {
    const m = validateMessages(messages);
    if (!this.chatEnabled) return { reply: basicAnswer(m[m.length - 1].content), mode: "basic" };
    return { reply: await this.ask(systemPrompt(ctx), m, LIMITS.maxTokens), mode: "ai" };
  }
  async illustrate(prompt: unknown): Promise<{ svg: string }> {
    const p = typeof prompt === "string" ? prompt.trim() : "";
    if (!p) throw new AssistantError(400, "Describe the picture you want.");
    if (p.length > LIMITS.promptMaxChars) throw new AssistantError(400, `Keep the description under ${LIMITS.promptMaxChars} characters.`);
    const sys = "You draw. Reply with ONE self-contained SVG and nothing else: viewBox 0 0 800 500, xmlns set, no scripts, no external links or images, no fonts that need loading. Use clear shapes, good colours and short text labels. Simple CSS or SMIL animation is allowed only when the user asks for motion. Do not copy any real logo, character or artwork.";
    return { svg: checkSvg(await this.ask(sys, [{ role: "user", content: p }], 4000)) };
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
