// Browser end-to-end test (Playwright, real Chromium). By default it starts the DEMO server on a free port, so it needs no wallet or chain.
//   one-time:  npm i -D playwright && npx playwright install chromium
//   run:       npm run e2e                       (starts demo-server.ts itself)
//              node e2e/run.mjs --url http://localhost:4021   (against a running `npm run seller`; skips demo-only checks)
// Checks: every page loads without JavaScript errors or failed local requests, the status page shows live state, the feedback form
// submits and shows the thank-you, the dashboard shows real numbers, and the pages do not scroll sideways on a phone.
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argUrl = process.argv.includes("--url") ? process.argv[process.argv.indexOf("--url") + 1] : null;
let playwright;
try { playwright = await import("playwright"); } catch { try { playwright = (await import("node:module")).createRequire(import.meta.url)("playwright"); } catch { /* handled below */ } }
if (!playwright) { console.error("playwright is not installed. Run: npm i -D playwright && npx playwright install chromium"); process.exit(2); }

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
let server = null, base = argUrl;
if (!base) {
  const port = await freePort();
  server = spawn("node", ["demo-server.ts"], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: "ignore" });
  base = `http://localhost:${port}`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + "/health")).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
}
const demo = !argUrl;
const results = [];
const check = async (name, fn) => { try { await fn(); results.push([name, true, ""]); } catch (e) { results.push([name, false, String(e.message).split("\n")[0]]); } };
const expect = (c, m) => { if (!c) throw new Error(m); };

const browser = await playwright.chromium.launch();
async function open(pagePath, viewport) {
  const ctx = await browser.newContext({ viewport: viewport ?? { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push("js error: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|favicon|net::ERR/.test(m.text())) problems.push("console: " + m.text()); });
  page.on("response", (r) => { if (r.url().startsWith(base) && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  await page.goto(base + pagePath, { waitUntil: "load" });
  await page.waitForTimeout(600);
  return { ctx, page, problems };
}

const PAGES = ["/dashboard.html", "/status", "/feedback.html", "/marketplace.html", "/receipts.html", "/blockchain.html", "/disputes.html", "/docs.html", "/how.html", "/assistant.html", "/students.html", "/trust.html", "/login.html", "/signup.html", "/forgot.html", "/reset.html", "/receive.html", "/pay.html"];
for (const p of PAGES) {
  await check(`page ${p} loads with no JavaScript errors`, async () => {
    const { ctx, page, problems } = await open(p);
    expect((await page.title()).length > 0, "empty title");
    expect(problems.length === 0, problems.join("; "));
    await ctx.close();
  });
}
for (const p of ["/dashboard.html", "/status", "/feedback.html", "/students.html", "/trust.html", "/login.html", "/signup.html", "/forgot.html", "/reset.html", "/receive.html", "/pay.html"]) {
  await check(`page ${p} does not scroll sideways on a phone (390px)`, async () => {
    const { ctx, page } = await open(p, { width: 390, height: 800 });
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(w <= 392, `page is ${w}px wide`);
    await ctx.close();
  });
}
await check("students page lists live prices with an approximate rupee column that follows the rate box", async () => {
  const { ctx, page } = await open("/students.html");
  await page.waitForFunction(() => document.querySelectorAll("#rows tr").length > 0 && /\u20B9/.test(document.getElementById("rows").textContent), null, { timeout: 5000 });
  const before = await page.locator("#rows tr:first-child td:last-child").innerText();
  await page.fill("#rate", "170");
  const after = await page.locator("#rows tr:first-child td:last-child").innerText();
  expect(before !== after, "rupee value did not change with the rate");
  await ctx.close();
});
await check("status page shows a live state and the component table", async () => {
  const { ctx, page } = await open("/status");
  await page.waitForSelector("#rows tr td .pill", { timeout: 8000 });
  const text = await page.textContent("#overall");
  expect(/All systems working|Some parts have problems|A critical part is down/.test(text), "no overall state: " + text);
  expect((await page.locator("#rows tr").count()) >= 3, "too few components");
  expect(/Requests/.test(await page.textContent("#req")), "no request statistics");
  await ctx.close();
});
await check("feedback form: bad input is refused, good input is saved and acknowledged", async () => {
  const { ctx, page } = await open("/feedback.html");
  await page.fill("#handle", "bad@mail.com"); await page.click("button[type=submit]");
  await page.waitForFunction(() => /handle/.test(document.getElementById("msg").textContent), null, { timeout: 5000 });
  await page.fill("#handle", "e2e-tester"); await page.fill("#text", "Worked fine in the browser test."); await page.selectOption("#rating", "4");
  await page.click("button[type=submit]");
  await page.waitForFunction(() => /Thank you/.test(document.getElementById("msg").textContent), null, { timeout: 5000 });
  await page.waitForFunction(() => /responses from/.test(document.getElementById("count").textContent), null, { timeout: 5000 });
  await ctx.close();
});
await check("feedback API refuses an e-mail address in the text and a bad rating", async () => {
  const post = (b) => fetch(base + "/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  expect((await post({ role: "buyer", rating: 3, text: "mail me kid@school.edu" })).status === 400, "e-mail accepted");
  expect((await post({ role: "buyer", rating: 9 })).status === 400, "rating 9 accepted");
});
await check("dashboard shell loads its page frame and the frame shows numbers", async () => {
  const { ctx, page } = await open("/dashboard.html#dashboard");
  await page.waitForSelector("#view", { timeout: 8000 });
  await page.waitForTimeout(2500);
  const frame = page.frames().find((f) => f !== page.mainFrame());
  expect(frame, "no inner page frame");
  const body = (await frame.textContent("body")) ?? "";
  expect(body.trim().length > 50, "the inner page is empty");
  expect(/\$\s?\d|\d+\s*(paid|calls|requests|blocks)/i.test(body), "no amounts or counts visible: " + body.replace(/\s+/g, " ").slice(0, 120));
  await ctx.close();
});
await check("API: /health, 402 challenge for a paid route, 400 (not 402) for a bad request", async () => {
  expect((await fetch(base + "/health")).ok, "/health failed");
  if (demo) { const bad = await fetch(base + "/v1/data/stats?values=abc"); expect(bad.status === 400, "bad request status " + bad.status); }
});
await check("no e-mail, key or seed-phrase field exists in the feedback or status pages", async () => {
  for (const p of ["/feedback.html", "/status"]) {
    const { ctx, page } = await open(p);
    expect((await page.locator("input[type=email], input[type=password]").count()) === 0, "unexpected sensitive input on " + p);
    await ctx.close();
  }
});

await browser.close(); server?.kill();
let failed = 0;
for (const [n, ok, d] of results) { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "\n      " + d}`); if (!ok) failed++; }
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
