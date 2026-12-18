// Dark / light theme shared by the shell and every page inside it. Choice is kept in localStorage; no choice = follow the OS.
(function () {
  var KEY = "paywave-theme";
  function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function current() { var s = stored(); if (s === "light" || s === "dark") return s; return window.matchMedia && matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"; }
  function apply() {
    var t = current(); document.documentElement.setAttribute("data-theme", t);
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = t === "light" ? "#f6f8fb" : "#0b1220";
    var b = document.getElementById("themeBtn"); if (b) { b.textContent = t === "light" ? "Dark mode" : "Light mode"; b.setAttribute("aria-label", "Switch to " + (t === "light" ? "dark" : "light") + " theme"); }
  }
  apply();
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(); }); // other frames / tabs
  document.addEventListener("DOMContentLoaded", function () {
    apply();
    var b = document.getElementById("themeBtn");
    if (b) b.addEventListener("click", function () { try { localStorage.setItem(KEY, current() === "light" ? "dark" : "light"); } catch (e) {} apply(); [].forEach.call(document.querySelectorAll("iframe"), function (f) { try { f.contentWindow.dispatchEvent(new Event("storage")); } catch (e) {} }); });
  });
  // iframes receive the storage event only from other documents, so the shell also pings them (above). Fallback poll:
  setInterval(function () { var t = current(); if (document.documentElement.getAttribute("data-theme") !== t) apply(); }, 1000);
})();
