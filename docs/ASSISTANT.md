# Paywave Assistant (AI chatbot)

An assistant page ("Assistant" in the menu) that answers buyers, sellers and anyone else, including questions that have nothing to do with Paywave. The website is in English; the assistant replies in whatever language the user writes in.

## Modes
- **Basic mode** (no key): works immediately. Answers common Paywave questions (paying, selling, receipts, pending/failed, disputes, refunds, networks, ledger) from built-in English text. No other topics, no drawing.
- **AI mode** (a key is set): real AI chat on any topic in the user's language, plus drawing.

## Turn on AI mode (free)
Only you can create a key, from your own account. Two providers have a free tier (limits and terms can change, check their pages):
- **Groq**: create a key at console.groq.com. Default model `llama-3.3-70b-versatile`.
- **Google Gemini**: create a key in Google AI Studio (aistudio.google.com/apikey). Default model `gemini-3.8-flash`.
- Anthropic Claude also works but is paid.

Put ONE key in `.env` on the server (on Railway: service variables), then restart `npm run seller`:
```
GROQ_API_KEY=<REDACTED>          # or GEMINI_API_KEY=<REDACTED> or ANTHROPIC_API_KEY=...
# optional: AI_PROVIDER=groq|gemini|anthropic   AI_MODEL=...   ASSISTANT_DAILY_CALLS=300
```
If several keys are set they work as an automatic fallback chain: the first service answers, and the next one is tried only if it fails (rate limit, bad key, server error, timeout, empty answer). The user sees an error only when every service failed. `AI_PROVIDERS=groq,gemini` sets the exact order; `AI_PROVIDER=groq` puts Groq first; with neither the order is Groq, Gemini, Anthropic. `AI_MODEL` changes the first service's model; `GROQ_MODEL`, `GEMINI_MODEL`, `ANTHROPIC_MODEL` change a specific one. A request that falls back counts once toward `ASSISTANT_DAILY_CALLS`.
The key stays on the server. The browser only talks to `/assistant/*`. Never put it in a `VITE_` variable or in git.

Free tiers have rate limits (the page then says the service is busy) and may use prompts to improve the provider's products, so do not type private data into the chat.

## What it can do
| Feature | Needs | Notes |
|---|---|---|
| Chat (project help + any other topic) | any one AI key | Knows the pages, payment flow, receipts, disputes, refunds and which network the server uses. |
| Draw a picture (also simple animated SVG) | same key | The AI writes an SVG. The server blocks scripts, external links and images before it is shown. Free models draw simpler pictures than paid ones. |
| Photo-style image | `IMAGE_API_URL`, `IMAGE_API_KEY`, optional `IMAGE_MODEL` | Any OpenAI-compatible `/v1/images/generations` service. Off unless configured. |
| Video (+ > Video generation) | same key | The AI draws a 5-second animated SVG and your browser records it as a silent WebM clip (Chrome, Edge, Firefox). It is not photo-realistic video; there is no video provider. If recording is not possible, the animation itself is shown. |
| Files (+ > Upload or add files) | same key | Text files only (txt, md, csv, json, code), up to 3 per message; the first ~3,000 characters are sent. Images and PDFs are not read. |
| Design system (+) | same key | Picks a colour style that is added to image and video prompts. |
| Plugins (+) | none | Built-in tools: live prices, system status, trust leaderboard, verify a transaction. They read this server's own endpoints, not third-party plugins. |
| Language button and microphone | none | The language sets voice typing and asks the AI to answer in that language. Voice typing uses your browser's own speech service (Chrome or Edge); audio goes to that service, not to Paywave. |

## Accurate answers
The assistant's system prompt contains a FACTS list that was checked against the code: tamper-evident (not immutable) ledger, sealed blocks, receipt commitment, Pay Now limits, 30-day disputes, refunds not guaranteed. It also receives this server's real status (Pay Now, on-chain anchoring, on-chain receipts, signed receipts, database ON/OFF), so it only says something is on chain when it is. When the code changes, update `FACTS` in `src/assistant.ts` and the answers in `src/assistant-faq.ts`; `test/assistant.test.ts` checks the key claims.
Replies are shown as Markdown (headings, bold, lists, tables, code) by `public/md.js`, which builds DOM nodes with text only, so model output cannot inject HTML or scripts.

## Safety and cost controls
- 10 requests per minute per IP, at most 20 messages / 4000 characters per message / 20000 per chat, daily call cap (`ASSISTANT_DAILY_CALLS`, default 300).
- The system prompt says: test tokens only, never accept private keys or seed phrases, the assistant cannot move money or approve refunds.
- Errors are shown in plain words (key rejected, service busy, timeout). Keys and prompts are not logged.
- Chat history lives only in the browser tab (sessionStorage); the server stores nothing.

## Tested / not tested
Tested (`test/assistant.test.ts`, fake AI services): basic-mode answers, request format for Groq, Gemini and Anthropic, validation, error mapping, daily cap, SVG safety, image provider handling; page behaviour in a browser with a stub server.
Not tested: a real call to Groq, Gemini, Anthropic or an image provider (no network in the build sandbox). After setting a key, ask one question on the Assistant page; if it fails the page shows why. The default Gemini model name comes from Google's docs and may change; set `AI_MODEL` if Google renames it.
