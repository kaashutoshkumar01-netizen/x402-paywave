// Small browser + Node helpers shared by the dashboards (Ubuntu localhost and Railway). No dependencies.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(); else root.PaywaveLib = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---- receipt check: commitment == SHA-256( hex-decoded nonce bytes + UTF-8 body bytes ) ----
  function hexToBytes(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function toHex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, "0"); }).join(""); }
  async function sha256Hex(subtle, nonceHex, body) {
    var nb = hexToBytes(nonceHex), bb = new TextEncoder().encode(body), all = new Uint8Array(nb.length + bb.length);
    all.set(nb, 0); all.set(bb, nb.length);
    return toHex(await subtle.digest("SHA-256", all));
  }
  // The body must be the exact text the API returned. People often paste a copy that was pretty-printed or has a different
  // line ending, so those harmless variants are tried too. A changed VALUE can never match: the hash would be different.
  function bodyVariants(body) {
    var list = [{ text: body, how: "exact" }];
    var lf = body.replace(/\r\n/g, "\n"); if (lf !== body) list.push({ text: lf, how: "line endings normalised" });
    var trimmed = lf.trim(); if (trimmed !== lf) list.push({ text: trimmed, how: "outer spaces removed" });
    try { var compact = JSON.stringify(JSON.parse(trimmed)); if (compact !== trimmed) list.push({ text: compact, how: "re-formatted as compact JSON" }); } catch (e) { /* not JSON */ }
    return list;
  }
  async function verifyReceipt(input, subtle) {
    subtle = subtle || (typeof crypto !== "undefined" ? crypto.subtle : null);
    var c = String(input && input.commitment || "").trim().toLowerCase();
    var n = String(input && input.nonce || "").trim().replace(/^0x/i, "").toLowerCase();
    var body = String(input && input.body || "");
    if (!c || !n || !body.trim()) return { state: "invalid", message: "Invalid receipt: commitment, nonce and body are all required." };
    if (!/^0x[0-9a-f]{64}$/.test(c)) return { state: "invalid", message: "Invalid receipt: the commitment must be 0x followed by 64 hex characters." };
    if (!/^[0-9a-f]{64}$/.test(n)) return { state: "invalid", message: "Invalid receipt: the nonce must be 64 hex characters." };
    if (!subtle) return { state: "invalid", message: "This browser cannot calculate SHA-256 here (use https or localhost)." };
    var tries = bodyVariants(body);
    for (var i = 0; i < tries.length; i++) {
      if ("0x" + await sha256Hex(subtle, n, tries[i].text) === c)
        return { state: "verified", how: tries[i].how, message: i === 0 ? "Verified: this is the exact response." : "Verified: same content (" + tries[i].how + ")." };
    }
    return { state: "mismatch", message: "Does not match: the body, nonce or commitment is different from the original receipt." };
  }

  // ---- which network the wallet panel should expect, taken from /stats (never hard-coded) ----
  function netFromStats(s) {
    s = s || {};
    var w = s.walletNet;
    if (w && Number(w.chainId)) {
      var wid = Number(w.chainId), wl = !!w.local;
      return { id: wid, hex: "0x" + wid.toString(16), local: wl, name: wl ? "Hardhat " + wid : (w.network || "Chain " + wid), rpc: w.rpcUrl || (wid === 84532 ? "https://sepolia.base.org" : wid === 11155111 ? "https://ethereum-sepolia-rpc.publicnode.com" : ""), explorer: w.explorer || "", usdc: w.usdcAddress || s.usdcAddress || null };
    }
    var id = Number(s.chainId) || 84532, local = !!s.networkLocal;
    return {
      id: id, hex: "0x" + id.toString(16), local: local,
      name: local ? "Hardhat " + id : (s.network || (id === 84532 ? "Base Sepolia" : id === 11155111 ? "Ethereum Sepolia" : "Chain " + id)),
      rpc: s.rpcUrl || (id === 84532 ? "https://sepolia.base.org" : id === 11155111 ? "https://ethereum-sepolia-rpc.publicnode.com" : ""),
      explorer: s.explorer || "", usdc: s.usdcAddress || null
    };
  }
  return { verifyReceipt: verifyReceipt, netFromStats: netFromStats, sha256Hex: sha256Hex };
});
