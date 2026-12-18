// Minimal service worker: caches the app shell so the page opens offline. API calls are never cached (prices and payments must be live).
const CACHE = "paywave-shell-v3";
const SHELL = ["app.html", "app.js", "dashboard.css", "theme.js", "paywave-lib.js", "config.js", "icon-192.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !SHELL.some((f) => url.pathname.endsWith(f))) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
