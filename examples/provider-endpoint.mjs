// A minimal provider API you can host anywhere (https). Paywave charges buyers; you just answer GET with JSON.
//   node provider-endpoint.mjs   (put it behind https, e.g. Render, Fly, Cloudflare)
// Ownership: also serve /.well-known/paywave-<apiId>.txt containing the challenge shown in the Provider Console.
import http from "node:http";
const CHALLENGES = { /* "api_xxx": "challenge text from the console" */ };
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const m = u.pathname.match(/^\/\.well-known\/paywave-(.+)\.txt$/);
  if (m && CHALLENGES[m[1]]) return res.writeHead(200, { "content-type": "text/plain" }).end(CHALLENGES[m[1]]);
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ hello: "from my API", q: Object.fromEntries(u.searchParams) }));
}).listen(process.env.PORT ?? 8080);
