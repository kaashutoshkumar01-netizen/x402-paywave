// Shared by the shell (index.html), login.html and signup.html. Talks to /auth/* on the same server.
(function () {
  var API = (window.PAYWAVE_API || "").replace(/\/$/, "");
  var NEXT_OK = /^([A-Za-z0-9_-]+)\.html(#\/?[A-Za-z0-9_\/-]*)?$/;
  function call(method, path, body) {
    return fetch(API + path, { method: method, credentials: "include", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, cache: "no-store" })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || "Something went wrong (" + r.status + ")."); e.status = r.status; throw e; } return d; }); });
  }
  // Only a page of this site; anything else goes to the dashboard.
  function nextUrl() {
    var n = new URLSearchParams(location.search).get("next") || "", m = NEXT_OK.exec(n);
    return m && ["login", "signup", "forgot", "reset"].indexOf(m[1]) < 0 ? n : "index.html#/dashboard";
  }
  // A page that was opened inside the dashboard frame must leave the frame (the session ended).
  function leaveFrame() { if (window.top !== window.self) { try { window.top.location.href = location.href; } catch (e) {} } }
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }

  // Sign in / Sign up (or the account chip and Log out) in every element with data-acct.
  function mountAccount() {
    var boxes = [].slice.call(document.querySelectorAll("[data-acct]"));
    if (!boxes.length) return;
    function draw(me) {
      boxes.forEach(function (b) {
        b.textContent = "";
        if (me && me.loggedIn) {
          var chip = el("span", "chip who", me.email + " · " + me.role); chip.title = me.email;
          var out = el("button", "btn ghost", "Log out"); out.type = "button";
          out.onclick = function () { call("POST", "/auth/logout", {}).then(function () { location.reload(); }, function () { location.reload(); }); };
          b.appendChild(chip); b.appendChild(out);
        } else {
          var a = el("a", "btn ghost", "Sign in"); a.href = "login.html";
          var c = el("a", "btn primary", "Sign up"); c.href = "signup.html";
          b.appendChild(a); b.appendChild(c);
        }
      });
    }
    call("GET", "/auth/me").then(draw, function () { draw(null); });
  }
  window.PaywaveAuth = { call: call, nextUrl: nextUrl, leaveFrame: leaveFrame, el: el, mountAccount: mountAccount };
  document.addEventListener("DOMContentLoaded", mountAccount);
})();
