import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("public");
const PORT = 8083;
const BACKEND = "http://127.0.0.1:4021";

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

// Sign-in gate on this local proxy: it serves the HTML itself, so it asks the seller (/auth/config, /auth/me) whether
// AUTH_GATE=on and whether this browser is signed in. Same rules as src/auth-gate.ts (kept in sync by hand: .mjs cannot import .ts).
const PUBLIC_PAGES = new Set(["login", "signup", "forgot", "reset", "feedback", "students", "pay"]);
function backendJson(p, cookie) {
  return new Promise(resolve => {
    const r = http.request(new URL(p, BACKEND), { headers: cookie ? { cookie } : {}, timeout: 1500 }, pr => {
      let b = ""; pr.on("data", c => (b += c)); pr.on("end", () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } });
    });
    r.on("error", () => resolve(null)); r.on("timeout", () => { r.destroy(); resolve(null); }); r.end();
  });
}
async function needsLogin(pathname, cookie) {
  const m = pathname === "/" ? ["", "index"] : /^\/([A-Za-z0-9_-]+)\.html$/.exec(pathname);
  if (!m || PUBLIC_PAGES.has(m[1].toLowerCase())) return null;
  const cfg = await backendJson("/auth/config");
  if (!cfg || !cfg.gate) return null; // seller down or gate off: serve normally
  const me = await backendJson("/auth/me", cookie);
  if (me && me.loggedIn) return null;
  return "/login.html" + (m[1] !== "index" ? "?next=" + encodeURIComponent(m[1] + ".html") : "");
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }

  if (req.method === "GET") {
    const to = await needsLogin(pathname, req.headers.cookie);
    if (to) { res.writeHead(302, { Location: to, "Cache-Control": "no-store" }); res.end(); return; }
  }

  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = path.resolve(ROOT, relative);

  if (file.startsWith(ROOT + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, {
      "Content-Type": mime[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    fs.createReadStream(file).pipe(res);
    return;
  }

  const upstream = new URL(req.url, BACKEND);
  const proxyReq = http.request(upstream, {
    method: req.method,
    headers: { ...req.headers, host: "127.0.0.1:4021" }
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on("error", err => {
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
    res.end("Seller backend unavailable: " + err.message);
  });

  req.pipe(proxyReq);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Paywave dashboard proxy listening on ${PORT}; backend ${BACKEND}`);
});
