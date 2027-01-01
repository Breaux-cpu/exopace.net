/* SPC outlook layer for the Mission globe.
   Loaded on demand by exo-traffic.js the first time SPC is turned on.
   Data: /api/spc?day=1|2|3&product=cat|torn|wind|hail (same-origin, no key).
   Palette text on #1a212a is the same set used by other weather cards. */
(function () {
  "use strict";
  var S = null;
  var on = false;
  var day = 1;
  var product = "cat";
  var data = null;
  var src = null;
  var viewer = null;
  var token = 0;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; });
  }
  function ready() { return !!(window.EXOPACE_VIEWER && window.Cesium); }
  function render() { try { if (viewer) viewer.scene.requestRender(); } catch (e) { /* ignore */ } }
  function status(text) {
    var n = document.getElementById("exo-spc-status");
    if (n) n.textContent = text;
  }
  function panel() {
    var c = document.getElementById("exo-spc");
    if (c) return c;
    c = document.createElement("div");
    c.id = "exo-spc";
    c.hidden = true;
    c.setAttribute("role", "dialog");
    c.setAttribute("aria-label", "SPC convective outlook");
    var host = document.getElementById("exo-storm");
    (host && host.parentNode ? host.parentNode : document.body).appendChild(c);
    return c;
  }
  function loadLib() {
    if (window.EXO_SPC) return Promise.resolve(window.EXO_SPC);
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "/assets/exo-spc.js?v=2";
      s.onload = function () { window.EXO_SPC ? resolve(window.EXO_SPC) : reject(); };
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  function ensureSource() {
    if (!ready()) return false;
    viewer = window.EXOPACE_VIEWER;
    if (!src) {
      src = new Cesium.CustomDataSource("exo-spc");
      viewer.dataSources.add(src);
    }
    return true;
  }
  function draw() {
    if (!ensureSource()) return;
    src.entities.removeAll();
    if (!on || !data || !Array.isArray(data.items)) { render(); return; }
    var C = Cesium.Color;
    data.items.forEach(function (it) {
      var fill = C.fromCssColorString(it.fill || it.color).withAlpha(0.28);
      var line = C.fromCssColorString(it.color || "#9fd3ee");
      it.rings.forEach(function (ring, i) {
        var flat = [];
        ring.forEach(function (p) { flat.push(p[0], p[1]); });
        src.entities.add({
          id: "spc:" + it.id + ":" + i,
          polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(flat), material: fill, height: 0 },
          polyline: { positions: Cesium.Cartesian3.fromDegreesArray(flat), width: 1.6, material: line, clampToGround: false },
        });
      });
    });
    render();
  }
  function paint() {
    var c = panel();
    var html = '<p class="exo-avwx-h"><b>SPC OUTLOOK</b></p>';
    html += '<p>' + (day === 3 ? "Day 3 provides a combined probability for any severe weather." : "Tornado, wind, and hail are probability areas.") + ' An empty outlook is not drawn.</p>';
    html += '<div class="exo-gm-fores" role="group" aria-label="SPC day">';
    [1, 2, 3].forEach(function (d) {
      html += '<button type="button" class="btn exo-spc-day" data-day="' + d + '" aria-pressed="' + (d === day && !isActive() ? "true" : "false") + '">DAY ' + d + "</button>";
    });
    html += "</div><div class=\"exo-gm-fores\" role=\"group\" aria-label=\"SPC product\">";
    (day === 3 ? ["cat", "prob"] : ["cat", "torn", "wind", "hail"]).forEach(function (p) {
      html += '<button type="button" class="btn exo-spc-prod" data-product="' + p + '" aria-pressed="' + (p === product ? "true" : "false") + '">' + (p === "prob" ? "ANY SEVERE PROBABILITY" : p.toUpperCase()) + "</button>";
    });
    html += "</div>";
    html += '<div class="exo-gm-fores" role="group" aria-label="SPC active products">';
    [["watch", "WATCHES"], ["md", "MESOSCALE DISCUSSIONS"]].forEach(function (p) {
      html += '<button type="button" class="btn exo-spc-prod" data-product="' + p[0] + '" aria-pressed="' + (p[0] === product ? "true" : "false") + '">' + p[1] + "</button>";
    });
    html += "</div>";
    if (!data) html += '<p class="exo-gm-sum" role="status">Loading SPC outlook…</p>';
    else if (data.status === "unavailable" || data.ok === false) html += '<p class="exo-gm-sum" role="status">SPC did not answer. Pick a day to retry. No outlook was invented.</p>';
    else {
      html += '<p class="exo-gm-sum" role="status">' + esc(isActive() && S ? S.describe(data) : (data.count ? data.count + " shapes" : "No shapes for this outlook") + (data.stale ? " · last good copy" : "")) + "</p>";
      if (data.items.length) {
        html += '<ol class="exo-gm-list" tabindex="0" aria-label="SPC outlook shapes">';
        data.items.slice(0, 40).forEach(function (it) {
          html += '<li><button type="button" class="exo-spc-go" data-spc="' + esc(it.id) + '"><span class="exo-gm-swatch" style="background:' + esc(it.fill) + '"></span><span>' +
            esc(it.name) + (isActive() ? '<span class="exo-spc-meta">' + esc([it.label, it.expire ? "Active until " + it.expire.slice(11, 16) + " UTC" : it.validText, it.shapesUnavailable ? "Shape unavailable" : ""].filter(Boolean).join(" · ")) + '</span>' : "") + "</span></button></li>";
        });
        html += "</ol>";
      }
    }
    html += '<p class="exo-avwx-src">' + esc(S ? S.SOURCE : "Source: NOAA Storm Prediction Center (spc.noaa.gov)") + (isActive() ? ". Read the official SPC product before any decision.</p>" : ". Not a warning product. Read the official outlook before any decision.</p>");
    html += '<button type="button" class="btn" id="exo-spc-close">CLOSE</button>';
    c.innerHTML = html;
    c.hidden = !on;
  }
  function focus(id) {
    if (!data || !ready()) return;
    var it = data.items.find(function (x) { return x.id === id; });
    if (!it || !it.rings.length) return;
    var pts = [];
    it.rings.forEach(function (ring) { ring.forEach(function (p) { pts.push(p); }); });
    var lons = pts.map(function (p) { return p[0]; });
    var lats = pts.map(function (p) { return p[1]; });
    var w = Math.min.apply(null, lons), e = Math.max.apply(null, lons), s = Math.min.apply(null, lats), n = Math.max.apply(null, lats);
    viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(w - 0.4, s - 0.4, e + 0.4, n + 0.4), duration: 1.2 });
  }
  function isActive() { return product === "watch" || product === "md"; }
  function load() {
    var my = ++token;
    status(isActive() ? "Loading SPC active products…" : "Loading SPC day " + day + " " + product + "…");
    var url = isActive() ? "/api/spc?product=" + product : "/api/spc?day=" + day + "&product=" + product;
    return fetch(url, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, status: "unavailable", day: day, product: product, items: [], count: 0 }; })
      .then(function (j) {
        if (my !== token || !on) return j;
        if (!j || typeof j !== "object") j = { ok: false, status: "unavailable", items: [], count: 0 };
        if (!Array.isArray(j.items)) j.items = [];
        data = j;
        window.EXO_SPC_DATA = j;
        paint();
        draw();
        status((isActive() ? "" : "SPC day " + day + " " + product + ": ") + (S ? S.describe(j) : (j.count || 0) + " shapes"));
        return j;
      });
  }
  var clicksOn = false;
  function start() {
    if (!ready()) { setTimeout(start, 400); return; }
    if (!ensureSource()) { setTimeout(start, 400); return; }
    var c = panel();
    if (!clicksOn) { c.addEventListener("click", onClick); clicksOn = true; }
    paint();
    load();
  }
  function stop() {
    on = false;
    token++;
    if (src) src.entities.removeAll();
    var c = document.getElementById("exo-spc");
    if (c) c.hidden = true;
    render();
    status("");
  }
  function onClick(ev) {
    var t = ev.target.closest && ev.target.closest("button");
    if (!t) return;
    if (t.id === "exo-spc-close") {
      var c = document.getElementById("exo-spc");
      if (c) c.hidden = true;
      return;
    }
    if (t.classList.contains("exo-spc-day")) {
      day = Number(t.getAttribute("data-day")) || 1;
      if (isActive()) product = "cat";
      else if (day === 3 && ["torn", "wind", "hail"].indexOf(product) !== -1) product = "prob";
      else if (day !== 3 && product === "prob") product = "cat";
      load();
      return;
    }
    if (t.classList.contains("exo-spc-prod")) {
      product = t.getAttribute("data-product") || "cat";
      load();
      return;
    }
    if (t.classList.contains("exo-spc-go")) focus(t.getAttribute("data-spc"));
  }

  window.EXO_SPC_UI = {
    set: function (next) {
      next = !!next;
      if (next === on) return;
      on = next;
      if (!on) { stop(); return; }
      loadLib().then(function (api) {
        S = api;
        if (on) start();
      }, function () {
        on = false;
        status("SPC did not load (no connection). Turn it off and on to retry.");
      });
    },
  };
})();
