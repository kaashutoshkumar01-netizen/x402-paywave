// Small, safe Markdown for the Assistant: headings, **bold**, *italic*, `code`, code blocks, lists, tables, quotes, rules, https links.
// parse() is pure (testable); render() builds DOM nodes with textContent only, so model output can never inject HTML.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(); else root.PaywaveMd = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  // Some models escape the markers (\*\*bold\*\*, \#\#\# Title). Treat that as formatting, not as literal text.
  function unescape(s) { return s.replace(/\\([*_`#|~])/g, "$1"); }
  var INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*|__[^_\n]+?__)|(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))|(\*[^*\s][^*\n]*?\*)/g;
  function inline(s) {
    var out = [], last = 0, m; INLINE.lastIndex = 0;
    while ((m = INLINE.exec(s))) {
      if (m.index > last) out.push({ t: "text", v: s.slice(last, m.index) });
      var x = m[0];
      if (m[1]) out.push({ t: "code", v: x.slice(1, -1) });
      else if (m[2]) out.push({ t: "b", v: x.slice(2, -2) });
      else if (m[3]) { var k = x.indexOf("]("); out.push({ t: "a", v: x.slice(1, k), href: x.slice(k + 2, -1) }); }
      else out.push({ t: "i", v: x.slice(1, -1) });
      last = m.index + x.length;
    }
    if (last < s.length) out.push({ t: "text", v: s.slice(last) });
    return out;
  }
  var SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  function cells(line) { return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return inline(c.trim()); }); }
  function parse(text) {
    var lines = String(text || "").replace(/\r\n?/g, "\n").split("\n"), blocks = [], i = 0, m;
    while (i < lines.length) {
      var ln = lines[i];
      if (/^\s*```/.test(ln)) { var buf = []; i++; while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]); i++; blocks.push({ t: "code", text: buf.join("\n") }); continue; }
      ln = unescape(ln);
      if (!ln.trim()) { i++; continue; }
      if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(ln))) { blocks.push({ t: "h", lvl: m[1].length, c: inline(m[2]) }); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { blocks.push({ t: "hr" }); i++; continue; }
      if (ln.indexOf("|") >= 0 && i + 1 < lines.length && SEP.test(unescape(lines[i + 1])) && lines[i + 1].indexOf("-") >= 0) {
        var head = cells(ln), rows = []; i += 2;
        while (i < lines.length && lines[i].indexOf("|") >= 0 && lines[i].trim()) rows.push(cells(unescape(lines[i++])));
        blocks.push({ t: "table", head: head, rows: rows }); continue;
      }
      if (/^\s*>\s?/.test(ln)) { var q = []; while (i < lines.length && /^\s*>\s?/.test(unescape(lines[i]))) q.push(inline(unescape(lines[i++]).replace(/^\s*>\s?/, ""))); blocks.push({ t: "quote", lines: q }); continue; }
      if ((m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(ln))) {
        var ord = /\d/.test(m[1]), items = [];
        while (i < lines.length && (m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(unescape(lines[i]))) && /\d/.test(m[1]) === ord) { items.push(inline(m[2])); i++; }
        blocks.push({ t: ord ? "ol" : "ul", items: items }); continue;
      }
      var p = [];
      while (i < lines.length && unescape(lines[i]).trim() && !/^\s*```/.test(lines[i]) && !/^\s{0,3}#{1,6}\s/.test(unescape(lines[i])) && !/^\s*([-*+]|\d+[.)])\s+/.test(unescape(lines[i])) && !/^\s*>\s?/.test(unescape(lines[i]))) p.push(inline(unescape(lines[i++])));
      blocks.push({ t: "p", lines: p });
    }
    return blocks;
  }
  function render(parent, text, doc) {
    doc = doc || document;
    function el(tag, txt) { var e = doc.createElement(tag); if (txt != null) e.textContent = txt; return e; }
    function put(node, inl) {
      inl.forEach(function (n) {
        if (n.t === "text") node.appendChild(doc.createTextNode(n.v));
        else if (n.t === "b") node.appendChild(el("strong", n.v));
        else if (n.t === "i") node.appendChild(el("em", n.v));
        else if (n.t === "code") node.appendChild(el("code", n.v));
        else { var a = el("a", n.v); a.href = n.href; a.target = "_blank"; a.rel = "noopener noreferrer"; node.appendChild(a); }
      });
    }
    parse(text).forEach(function (b) {
      var e;
      if (b.t === "h") { e = el("h" + Math.min(6, Math.max(3, b.lvl + 2))); put(e, b.c); }
      else if (b.t === "p") { e = el("p"); b.lines.forEach(function (l, k) { if (k) e.appendChild(el("br")); put(e, l); }); }
      else if (b.t === "ul" || b.t === "ol") { e = el(b.t); b.items.forEach(function (it) { var li = el("li"); put(li, it); e.appendChild(li); }); }
      else if (b.t === "code") { e = el("pre"); e.appendChild(el("code", b.text)); }
      else if (b.t === "hr") e = el("hr");
      else if (b.t === "quote") { e = el("blockquote"); b.lines.forEach(function (l, k) { if (k) e.appendChild(el("br")); put(e, l); }); }
      else if (b.t === "table") {
        e = el("div"); e.className = "tblwrap"; var t = el("table"), th = el("thead"), tr = el("tr");
        b.head.forEach(function (c) { var x = el("th"); put(x, c); tr.appendChild(x); }); th.appendChild(tr); t.appendChild(th);
        var tb = el("tbody"); b.rows.forEach(function (r) { var row = el("tr"); for (var k = 0; k < b.head.length; k++) { var x = el("td"); put(x, r[k] || []); row.appendChild(x); } tb.appendChild(row); });
        t.appendChild(tb); e.appendChild(t);
      }
      if (e) parent.appendChild(e);
    });
  }
  return { parse: parse, render: render };
});
