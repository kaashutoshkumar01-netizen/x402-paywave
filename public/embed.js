// Single-page support. All sections live inside the shell (index.html) at #/<section>.
// A section opened on its own redirects into the shell; inside the shell it hides its own chrome
// and sends link clicks to the shell, so the browser Back button walks through the sections.
(function () {
  var FILE = { requests: "ubuntu-requests" };
  var ROUTES = ["home", "dashboard", "how", "docs", "marketplace", "receipts", "blockchain", "spec", "tasks", "provider", "disputes", "app", "requests", "receive"];
  var name = (location.pathname.split("/").pop() || "index.html").replace(/\.html$/, "");
  var route = name === "ubuntu-requests" ? "requests" : name;
  if (name === "index" || name === "") return;
  if (window.top === window.self) {
    if (ROUTES.indexOf(route) >= 0) location.replace("index.html#/" + route + (location.hash ? "/" + location.hash.slice(1) : ""));
    return;
  }
  document.documentElement.classList.add("embed");
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.target === "_blank" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey) return;
    var u; try { u = new URL(a.getAttribute("href"), location.href); } catch (_) { return; }
    if (u.origin !== location.origin) return;
    var n = u.pathname.split("/").pop().replace(/\.html$/, "");
    if (n === "index") n = "home"; if (n === "ubuntu-requests") n = "requests";
    if (ROUTES.indexOf(n) < 0) return;
    e.preventDefault();
    window.parent.location.hash = "#/" + n + (u.hash && n !== route ? "/" + u.hash.slice(1) : "");
  }, true);
})();
