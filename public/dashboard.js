var EXAMPLES = {"/v1/data/validate":"?type=email&value=ada@example.com","/v1/finance/convert":"?amount=100&from=USD&to=INR","/v1/ai/analyze":"?text=Paywave+is+great+and+fast","/v1/maps/distance":"?lat1=12.97&lng1=77.59&lat2=28.61&lng2=77.2","/v1/data/stats":"?values=4,8,15,16,23,42","/v1/dev/inspect":"?kind=json&input=%7B%22a%22:1%7D","/v1/maps/geocode":"?q=Bengaluru","/v1/data/process":"?csv=name,score%0AAda,90%0ABo,70","/v1/automation/run":"?input=%20Hello%20World%20&steps=trim,slug","/v1/weather/current":"?city=Bengaluru","/v1/media/analyze":"?url=https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png","/v1/documents/analyze":"?text=Paywave+lets+any+API+owner+charge+per+request.","/v1/translate":"?text=Thank+you&to=es&from=en"};
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var API = (window.PAYWAVE_API || "").replace(/\/$/, ""); // set in config.js when the dashboard is hosted apart from the API
  var NET = PaywaveLib.netFromStats({}); // replaced from /stats (Hardhat 31338 on the Ubuntu local dashboard, Base Sepolia on Railway)
  var usdcAddress = null;
  var PAGE = 10, rNext = null; // on-chain receipts are loaded newest first

  // ---------- helpers ----------
  function cell(tr, text, cls) { var td = document.createElement("td"); td.textContent = text; if (cls) td.className = cls; tr.appendChild(td); return td; }
  function fill(tbody, rows, cols, emptyText) {
    tbody.textContent = "";
    if (!rows.length) { var tr = document.createElement("tr"), td = document.createElement("td"); td.colSpan = cols; td.className = "empty"; td.textContent = emptyText; tr.appendChild(td); tbody.appendChild(tr); return; }
    rows.forEach(function (r) { var tr = document.createElement("tr"); r.forEach(function (c) { cell(tr, c[0], c[1]); }); tbody.appendChild(tr); });
  }
  function usd(micro) { return "$" + (micro / 1e6).toFixed(4); }
  function short(a) { return a && a.length > 12 ? a.slice(0, 6) + "…" + a.slice(-4) : a || "-"; }
  function toast(msg, err) {
    var t = document.createElement("div"); t.className = "toast" + (err ? " err" : ""); t.textContent = msg;
    $("toasts").appendChild(t); setTimeout(function () { t.remove(); }, 4500);
  }
  function friendly(e) { // same mapping idea as the course's errors.ts
    var m = String((e && (e.message || e.shortMessage)) || e);
    if (e && e.code === 4001 || /rejected|denied/i.test(m)) return "Request cancelled in your wallet.";
    if (/Failed to fetch|NetworkError/i.test(m)) return "Could not reach the seller. Is it running?";
    return m.slice(0, 140);
  }
  function getJson(url) { return fetch(API + url).then(function (r) { if (!r.ok) throw new Error(url + " -> " + r.status); return r.json(); }); }

  // ---------- stats ----------
  function renderStats(s) {
    NET = PaywaveLib.netFromStats(s); usdcAddress = NET.usdc || s.usdcAddress; $("switch").textContent = "Switch to " + NET.name;
    $("calls").textContent = s.totalCalls;
    $("earned").textContent = "$" + s.totalEarnedUsd.toFixed(4);
    renderEarnings(s.earnings);
    if ($("apisCount")) $("apisCount").textContent = (s.publishedApis == null ? "-" : s.publishedApis) + " APIs, " + (s.providers || 0) + " providers";
    var ns = s.localNetworkStatus;
    var isLocalDashboard = ["localhost", "127.0.0.1"].includes(location.hostname);
    var networkReady = isLocalDashboard
      ? (s.networkId === "eip155:31338" && s.paymentsEnabled === true)
      : !!(ns && ns.connected && ns.fresh && ns.chainId === 31338);
    if ($("netName")) $("netName").textContent = networkReady
      ? "Hardhat (31338) · Connected via Ubuntu sync"
      : "Hardhat (31338) · Awaiting fresh Ubuntu sync";
    $("tier").textContent = s.tier + " (" + s.multiplierPct + "%)";
    $("receiptsCount").textContent = (s.receiptsEnabled === true || s.localNetworkStatus?.receiptsEnabled === true) ? ((s.onChainReceipts ?? s.localNetworkStatus?.onChainReceipts) == null ? "n/a" : (s.onChainReceipts ?? s.localNetworkStatus?.onChainReceipts)) : "off";
    $("balance").textContent = s.usdcBalance === null ? "n/a" : Number(s.usdcBalance).toFixed(4);
    $("seller").textContent = s.seller;
    const explorer = $("explorer");
    if (explorer) {
      explorer.removeAttribute("href");
      explorer.removeAttribute("target");
      explorer.textContent = networkReady
        ? "Hardhat 31338 is connected on Ubuntu. Railway displays the latest authenticated status snapshot; payment execution remains on Ubuntu."
        : "Waiting for a fresh Ubuntu Hardhat 31338 status snapshot. Hosted payment settlement remains disabled.";
      explorer.setAttribute("aria-disabled", "true");
    }
    fill($("prices"), s.prices.map(function (p) { return [[p.path], ["$" + p.usd.toFixed(4)]]; }), 2, "No routes");
    var routes = Object.keys(s.byRoute).map(function (r) { return [[r], [String(s.byRoute[r].calls)], [usd(s.byRoute[r].earnedMicro)]]; });
    fill($("routes"), routes, 3, "No paid calls yet");
    renderRecent(s.recent);
    var sel = $("tryRoute");
    if (!sel.options.length) s.prices.forEach(function (p) { var o = document.createElement("option"); o.value = p.path + (EXAMPLES[p.path] || ""); o.textContent = o.value; sel.appendChild(o); });
  }
  function renderEarnings(e) {
    if (!e) return;
    var usdv = function (v) { return v == null ? "n/a" : "$" + Number(v).toFixed(4); };
    $("rcVerified").textContent = usdv(e.verifiedUsd); $("rcLedger").textContent = usdv(e.ledgerUsd); $("rcLog").textContent = usdv(e.logUsd);
    var c = e.chainPay || {};
    $("rcChain").innerHTML = "";
    [["ok", (c.settled || 0) + " settled"], ["pending", (c.pending || 0) + " pending"], ["failed", (c.failed || 0) + " failed"]].forEach(function (x) {
      var sp = document.createElement("span"); sp.className = "st " + x[0]; sp.textContent = x[1]; $("rcChain").appendChild(sp); $("rcChain").appendChild(document.createTextNode(" "));
    });
    $("earned").textContent = usdv(e.primaryUsd != null ? e.primaryUsd : e.primaryMicro / 1e6);
    var n = $("rcNote"); n.hidden = !(e.notes && e.notes.length); n.textContent = (e.notes || []).join(" ");
  }
  // "13 Dec 2026, 22:42": the date matters because the list can hold payments from earlier days
  function when(t) {
    var d = new Date(t); if (isNaN(d)) return "-";
    return d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) + ", " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  function renderRecent(list) {
    fill($("recent"), list.map(function (p) { return [[when(p.time)], [p.route], [usd(p.priceMicro)], [p.tier], [short(p.buyer), "mono"]]; }), 5, "No payments yet. Run the buyer.");
  }
  var lastRecent = [];
  function loadStats() {
    return getJson("/stats").then(function (s) { lastRecent = s.recent; renderStats(s); }).catch(function (e) { toast(friendly(e), true); });
  }
  function loadSettlements() {
    return getJson("/settlements").then(function (d) {
      var body = $("settled"); body.textContent = "";
      if (!d.settlements.length) { fill(body, [], 3, "No settlements yet"); return; }
      d.settlements.forEach(function (s) {
        var tr = document.createElement("tr");
        cell(tr, new Date(s.time).toLocaleTimeString()); cell(tr, short(s.payer), "mono");
        var td = document.createElement("td"), a;
        if (s.explorerUrl && /^https:\/\//.test(s.explorerUrl)) { // Public explorer
          a = document.createElement("a"); a.href = s.explorerUrl; a.target = "_blank"; a.rel = "noopener noreferrer";
        } else { // Private chain: copy transaction hash
          a = document.createElement("button"); a.type = "button"; a.className = "txcopy"; a.title = "Copy transaction hash: " + s.transaction;
          a.onclick = function () {
            var done = function () { toast("Transaction hash copied. This is a private chain, so there is no public explorer page."); };
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s.transaction).then(done, function () { toast(s.transaction); }); else toast(s.transaction);
          };
        }
        a.textContent = short(s.transaction); a.classList.add("mono");
        td.appendChild(a); tr.appendChild(td); body.appendChild(tr);
      });
    }).catch(function () {});
  }
  function loadBoard() {
    return getJson("/leaderboard").then(function (d) {
      fill($("top"), d.top.map(function (e) { return [[short(e.buyer), "mono"], [String(e.calls)], [usd(e.spentMicro)]]; }), 3, "No buyers yet");
      var max = Math.max.apply(null, d.perMinute.concat([1])), box = $("bars"); box.textContent = "";
      d.perMinute.forEach(function (n, i) { var b = document.createElement("i"); b.style.height = Math.max(4, Math.round(n / max * 100)) + "%"; b.title = n + " call(s)"; if (i === d.perMinute.length - 1) b.className = "now"; box.appendChild(b); });
    }).catch(function () {});
  }

  // ---------- live feed (Server-Sent Events, like the course's contract event watcher) ----------
  function connectLive() {
    if (!window.EventSource) { $("liveText").textContent = "polling"; return; }
    var es = new EventSource(API + "/events");
    es.addEventListener("hello", function () { $("live").classList.add("on"); $("liveText").textContent = "live"; });
    es.addEventListener("payment", function (ev) {
      var p = JSON.parse(ev.data);
      toast("Paid " + usd(p.priceMicro) + " for " + p.route);
      lastRecent = [p].concat(lastRecent).slice(0, 10); renderRecent(lastRecent);
      loadStats(); loadBoard(); reloadReceiptsSoon();
    });
    es.addEventListener("settled", function () { toast("Settled on-chain"); loadSettlements(); });
    es.onerror = function () { $("live").classList.remove("on"); $("liveText").textContent = "reconnecting…"; };
  }

  // ---------- on-chain receipts (paged, newest first) ----------
  var rShown = [];
  function renderReceipts() {
    fill($("rBody"), rShown.map(function (r) { return [[String(r.index)], [new Date(r.time).toLocaleString()], [r.route], [usd(r.amountMicro)], [short(r.commitment), "mono"]]; }), 5, "No receipts yet");
  }
  function loadReceipts(reset) {
    if (reset) { rNext = null; rShown = []; }
    return getJson("/receipts?offset=0&limit=1").then(function (head) {
      if (!head.enabled) { $("rInfo").textContent = "ReceiptLog not configured"; fill($("rBody"), [], 5, "Deploy ReceiptLog and set RECEIPT_LOG_ADDRESS to enable."); $("rMore").hidden = true; return; }
      if (rNext === null) rNext = head.total;
      var start = Math.max(0, rNext - PAGE);
      return getJson("/receipts?offset=" + start + "&limit=" + (rNext - start)).then(function (d) {
        rShown = rShown.concat(d.receipts.slice().reverse()); rNext = start;
        $("rInfo").textContent = d.total + " on-chain"; $("rMore").hidden = start === 0; renderReceipts();
      });
    }).catch(function (e) { $("rInfo").textContent = ""; fill($("rBody"), [], 5, friendly(e)); });
  }
  var rTimer = null;
  function reloadReceiptsSoon() { clearTimeout(rTimer); rTimer = setTimeout(function () { loadReceipts(true); }, 15000); } // chain needs a few seconds
  $("rMore").addEventListener("click", function () { loadReceipts(false); });

  // ---------- try the API ----------
  function setStatus(code) {
    var b = $("tryStatus"); b.hidden = false; b.textContent = "HTTP " + code;
    b.className = "badge " + (code === 402 ? "b-402" : code < 300 ? "b-ok" : "b-bad");
  }
  function decodeHeader(v) { try { return JSON.parse(atob(v)); } catch (e) { return null; } }
  $("tryBtn").addEventListener("click", function () {
    var route = $("tryRoute").value; if (!route) return;
    fetch(API + route).then(function (r) {
      setStatus(r.status);
      var pr = r.headers.get("payment-required"), decoded = pr ? decodeHeader(pr) : null;
      return r.text().then(function (t) {
        var out = "GET " + route + " -> " + r.status + "\n";
        if (decoded && decoded.accepts && decoded.accepts[0]) {
          var a = decoded.accepts[0], names = { "eip155:84532": "Base Sepolia (testnet)", "eip155:11155111": "Ethereum Sepolia (testnet)", "eip155:8453": "Base (mainnet)" };
          out += "\nIn plain words:\n  Scheme:  " + a.scheme + "\n  Network: " + (names[a.network] || a.network) + "\n  Price:   $" + (Number(a.amount) / 1e6).toFixed(4) + " USDC\n  Pay to:  " + a.payTo + "\n  Valid:   " + a.maxTimeoutSeconds + " s\n";
        }
        if (pr) out += "\nPAYMENT-REQUIRED (decoded):\n" + JSON.stringify(decoded || pr, null, 2) + "\n";
        if (t) out += "\nBody:\n" + t.slice(0, 600);
        $("tryOut").textContent = out;
      });
    }).catch(function (e) { toast(friendly(e), true); });
  });
  $("tryFree").addEventListener("click", function () {
    getJson("/price").then(function (d) { setStatus(200); $("tryOut").textContent = JSON.stringify(d, null, 2); }).catch(function (e) { toast(friendly(e), true); });
  });

  // ---------- wallet (read-only; switch network like the course's write flow step 1) ----------
  function eth() { return window.ethereum; }
  function pad(addr) { return addr.toLowerCase().replace("0x", "").padStart(64, "0"); }
  function fmt(hex, dec) { var v = BigInt(hex), d = 10n ** BigInt(dec); return Number(v / (d / 10000n)) / 10000 + ""; }
  function refreshWallet() {
    var e = eth(); if (!e) return;
    return e.request({ method: "eth_accounts" }).then(function (accts) {
      if (!accts.length) { $("walletInfo").hidden = true; return; }
      var a = accts[0];
      return e.request({ method: "eth_chainId" }).then(function (cid) {
        var cur = parseInt(cid, 16), ok = cur === NET.id;
        $("walletInfo").hidden = false; $("wAddr").textContent = a;
        $("wNet").textContent = ok ? NET.name + " (chain " + NET.id + ")" : "Wrong network: wallet is on chain " + cur + ", this dashboard uses " + NET.name;
        $("switch").hidden = ok; $("connect").textContent = "Connected";
        if (!ok) { $("wEth").textContent = "—"; $("wUsdc").textContent = "—"; return; }
        $("wEth").textContent = "…"; $("wUsdc").textContent = "…";
        e.request({ method: "eth_getBalance", params: [a, "latest"] }).then(function (h) { $("wEth").textContent = fmt(h, 18) + " ETH"; }).catch(function () { $("wEth").textContent = "unavailable"; });
        if (usdcAddress) e.request({ method: "eth_call", params: [{ to: usdcAddress, data: "0x70a08231" + pad(a) }, "latest"] }).then(function (h) { $("wUsdc").textContent = (h === "0x" ? "0" : fmt(h, 6)) + " USDC"; }).catch(function () { $("wUsdc").textContent = "unavailable (token not found on this chain)"; });
        else $("wUsdc").textContent = "unavailable";
      });
    }).catch(function (err) { toast(friendly(err), true); });
  }
  $("connect").addEventListener("click", function () {
    var e = eth(); if (!e) { toast("No browser wallet found. Install MetaMask.", true); return; }
    e.request({ method: "eth_requestAccounts" }).then(refreshWallet).catch(function (err) { toast(friendly(err), true); });
  });
  $("switch").addEventListener("click", function () {
    var e = eth(); if (!e) return;
    var add = { chainId: NET.hex, chainName: NET.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [NET.rpc] };
    if (NET.explorer) add.blockExplorerUrls = [NET.explorer.replace(/\/tx\/?$/, "")];
    e.request({ method: "wallet_switchEthereumChain", params: [{ chainId: NET.hex }] }).catch(function (err) {
      if (err && err.code === 4902 && NET.rpc) return e.request({ method: "wallet_addEthereumChain", params: [add] });
      throw err;
    }).then(refreshWallet).catch(function (err) { toast(friendly(err), true); });
  });
  if (eth() && eth().on) { eth().on("accountsChanged", refreshWallet); eth().on("chainChanged", refreshWallet); }

  // ---------- verify a receipt (SHA-256 in the browser) ----------
  $("vBtn").addEventListener("click", function () {
    var out = $("vOut"); out.hidden = false; out.textContent = "Checking…"; out.className = "badge";
    PaywaveLib.verifyReceipt({ commitment: $("vCommit").value, nonce: $("vNonce").value, body: $("vBody").value }).then(function (r) {
      out.textContent = r.message; out.className = "badge " + (r.state === "verified" ? "b-ok" : "b-bad");
    });
  });

  // ---------- start ----------
  loadStats().then(function () { loadBoard(); loadSettlements(); loadReceipts(true); refreshWallet(); });
  connectLive();
  setInterval(function () { loadStats(); loadBoard(); }, 15000); // safety-net refresh in case an event is missed (course: refetchInterval)
})();


// PAYWAVE_HOSTED_NETWORK_LABEL_FIX
(() => {
  const correct = "Local payment network: Hardhat (31338) — not connected to hosted demo";

  function fixNetworkLabel() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (/Private chain\s*31338/.test(node.nodeValue)) {
        node.nodeValue = node.nodeValue.replace(/Private chain\s*31338/g, correct);
      }
    }
  }

  fixNetworkLabel();
  new MutationObserver(fixNetworkLabel).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true
  });
})();
