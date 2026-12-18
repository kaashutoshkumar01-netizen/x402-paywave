// Small QR code generator (byte mode, error correction M, versions 1-10: up to 213 bytes). No libraries, no network.
// PaywaveQR.matrix(text) -> { size, get(x, y) };  PaywaveQR.svg(text, px) -> an SVG string.
(function (root) {
  "use strict";
  var ECC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26], BLK = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
  function raw(v) { var r = (16 * v + 128) * v + 64; if (v >= 2) { var n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; }
  function align(v) { if (v === 1) return []; var n = Math.floor(v / 7) + 2, size = v * 4 + 17, step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2, a = [6]; for (var p = size - 7; a.length < n; p -= step) a.splice(1, 0, p); return a; }
  function mul(x, y) { var z = 0; for (var i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; }
  function div(deg) { var r = []; for (var i = 0; i < deg - 1; i++) r.push(0); r.push(1); var root = 1; for (i = 0; i < deg; i++) { for (var j = 0; j < r.length; j++) { r[j] = mul(r[j], root); if (j + 1 < r.length) r[j] ^= r[j + 1]; } root = mul(root, 2); } return r; }
  function rem(data, d) { var r = d.map(function () { return 0; }); data.forEach(function (b) { var f = b ^ r.shift(); r.push(0); d.forEach(function (c, i) { r[i] ^= mul(c, f); }); }); return r; }
  function codewords(bytes, v) {
    var bits = []; function put(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(function (b) { put(b, 8); });
    var rawCw = Math.floor(raw(v) / 8), nb = BLK[v - 1], eb = ECC[v - 1], cap = (rawCw - eb * nb) * 8;
    put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
    for (var pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
    var data = []; for (var i = 0; i < bits.length; i += 8) { var b = 0; for (var j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; data.push(b); }
    var nShort = nb - rawCw % nb, shortLen = Math.floor(rawCw / nb), blocks = [], d = div(eb), k = 0;
    for (i = 0; i < nb; i++) { var dat = data.slice(k, k + shortLen - eb + (i < nShort ? 0 : 1)); k += dat.length; var e = rem(dat, d); if (i < nShort) dat.push(0); blocks.push(dat.concat(e)); }
    var out = []; for (i = 0; i < blocks[0].length; i++) blocks.forEach(function (bl, j) { if (i !== shortLen - eb || j >= nShort) out.push(bl[i]); });
    return out;
  }
  function build(bytes, force) {
    var v = 1; while (v <= 10 && 4 + (v < 10 ? 8 : 16) + 8 * bytes.length > (Math.floor(raw(v) / 8) - ECC[v - 1] * BLK[v - 1]) * 8) v++;
    if (v > 10) throw new Error("Text too long for the QR code (max 213 bytes)");
    var size = v * 4 + 17, m = [], fn = [];
    for (var y = 0; y < size; y++) { m.push(new Array(size).fill(false)); fn.push(new Array(size).fill(false)); }
    function set(x, y, dark) { m[y][x] = dark; fn[y][x] = true; }
    for (var i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) { for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) { var dist = Math.max(Math.abs(dx), Math.abs(dy)), xx = c[0] + dx, yy = c[1] + dy; if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, dist !== 2 && dist !== 4); } });
    var pos = align(v), n = pos.length;
    for (i = 0; i < n; i++) for (var j = 0; j < n; j++) { if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue; for (var dy2 = -2; dy2 <= 2; dy2++) for (var dx2 = -2; dx2 <= 2; dx2++) set(pos[i] + dx2, pos[j] + dy2, Math.max(Math.abs(dx2), Math.abs(dy2)) !== 1); }
    function format(mask) { var data = (0 << 3) | mask, r = data; for (var i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537); var bits = ((data << 10) | r) ^ 0x5412; function bit(i) { return ((bits >>> i) & 1) !== 0; }
      for (i = 0; i <= 5; i++) set(8, i, bit(i)); set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8)); for (i = 9; i < 15; i++) set(14 - i, 8, bit(i));
      for (i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i)); for (i = 8; i < 15; i++) set(8, size - 15 + i, bit(i)); set(8, size - 8, true); }
    format(0);
    if (v >= 7) { var r = v; for (i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25); var vb = (v << 12) | r; for (i = 0; i < 18; i++) { var bt = ((vb >>> i) & 1) !== 0, a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, bt); set(b, a, bt); } }
    var data = codewords(bytes, v), k = 0;
    for (var right = size - 1; right >= 1; right -= 2) { if (right === 6) right = 5; for (var vert = 0; vert < size; vert++) for (j = 0; j < 2; j++) { var x = right - j, up = ((right + 1) & 2) === 0, yy2 = up ? size - 1 - vert : vert; if (!fn[yy2][x] && k < data.length * 8) { m[yy2][x] = ((data[k >>> 3] >>> (7 - (k & 7))) & 1) !== 0; k++; } } }
    function mask(mk) { for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) { if (fn[y][x]) continue; var inv; switch (mk) { case 0: inv = (x + y) % 2 === 0; break; case 1: inv = y % 2 === 0; break; case 2: inv = x % 3 === 0; break; case 3: inv = (x + y) % 3 === 0; break; case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break; case 5: inv = x * y % 2 + x * y % 3 === 0; break; case 6: inv = (x * y % 2 + x * y % 3) % 2 === 0; break; default: inv = ((x + y) % 2 + x * y % 3) % 2 === 0; } if (inv) m[y][x] = !m[y][x]; } }
    function penalty() {
      var p = 0, dark = 0, y, x, line, run, i;
      var P1 = "10111010000", P2 = "00001011101";
      function count(s, pat) { var c = 0, at = -1; while ((at = s.indexOf(pat, at + 1)) >= 0) c++; return c; }
      for (y = 0; y < size; y++) { var row = "", col = ""; for (x = 0; x < size; x++) { row += m[y][x] ? "1" : "0"; col += m[x][y] ? "1" : "0"; if (m[y][x]) dark++; }
        [row, col].forEach(function (s) { run = 1; for (i = 1; i <= s.length; i++) { if (s[i] === s[i - 1]) run++; else { if (run >= 5) p += 3 + run - 5; run = 1; } } p += 40 * (count(s, P1) + count(s, P2)); }); }
      for (y = 0; y < size - 1; y++) for (x = 0; x < size - 1; x++) if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
      var tot = size * size, k2 = Math.ceil(Math.abs(dark * 20 - tot * 10) / tot) - 1; return p + Math.max(0, k2) * 10;
    }
    var best = 0, bestP = Infinity;
    for (var mk = 0; mk < 8; mk++) { mask(mk); format(mk); var pn = penalty(); if (pn < bestP) { bestP = pn; best = mk; } mask(mk); }
    if (force >= 0 && force <= 7) best = force; // tests only
    mask(best); format(best);
    return { size: size, version: v, get: function (x, y) { return x >= 0 && y >= 0 && x < size && y < size && m[y][x]; } };
  }
  function utf8(s) { if (typeof TextEncoder !== "undefined") return Array.from(new TextEncoder().encode(s)); return Array.from(Buffer.from(s, "utf8")); }
  function svg(text, px) {
    var q = build(utf8(text)), b = 4, s = q.size + 2 * b, d = "";
    for (var y = 0; y < q.size; y++) for (var x = 0; x < q.size; x++) if (q.get(x, y)) d += "M" + (x + b) + "," + (y + b) + "h1v1h-1z";
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + s + " " + s + '" width="' + (px || 240) + '" height="' + (px || 240) + '" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }
  var api = { matrix: function (t, mask) { return build(utf8(t), mask); }, svg: svg };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PaywaveQR = api;
})(typeof window !== "undefined" ? window : globalThis);
