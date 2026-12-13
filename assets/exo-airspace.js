/* AIRSPACE on the Mission globe: FAA temporary flight restrictions (TFRs) and NOAA SIGMETs/AIRMETs
   as outlined areas. Loaded only when AIRSPACE is turned on (exo-traffic.js).
   Data: /api/weather/airspace (same-origin copy of tfr.faa.gov and aviationweather.gov, 5 min). */
(function () {
  "use strict";
  var API = "/api/weather/airspace";
  var COLOR = { TFR: "#ff4f4f", SIGMET: "#ffb84d", AIRMET: "#ffe08a" };
  var HAZ = { CONVECTIVE: "thunderstorms", TURB: "turbulence", ICE: "icing", IFR: "low clouds or poor visibility", "MTN OBSCN": "mountains hidden in cloud", ASH: "volcanic ash", TS: "thunderstorms", LLWS: "low-level wind shear" };
  var on = false, src = null, handler = null, viewer = null, timer = 0, token = 0, items = new Map();

  function status(text) {
    var n = document.getElementById("exo-airsp-status");
    if (n) n.textContent = text;
  }
  function card() {
    var c = document.getElementById("exo-airsp");
    if (c) return c;
    c = document.createElement("div");
    c.id = "exo-airsp";
    c.hidden = true;
    c.setAttribute("role", "dialog");
    c.setAttribute("aria-label", "Airspace details");
    var host = document.getElementById("exo-storm");
    (host && host.parentNode ? host.parentNode : document.body).appendChild(c);
    return c;
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; });
  }
  function when(sec) {
    if (!sec) return "";
    try { return new Date(sec * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }); } catch (e) { return ""; }
  }
  function feet(n) { return n == null ? null : n === 0 ? "the surface" : Number(n).toLocaleString() + " ft"; }
  function hazardText(h) { return HAZ[h] || (h ? h.toLowerCase() : "a weather hazard"); }
  function show(id) {
    var it = items.get(id);
    var c = card();
    if (!it) { c.hidden = true; return; }
    var html;
    if (it.k === "TFR") {
      var t = it.d;
      html = '<p class="exo-avwx-h"><span class="exo-avwx-dot" style="background:' + COLOR.TFR + '"></span><b>TFR ' + esc(t.notam) + "</b> · " + esc(t.type) + "</p>" +
        "<p>" + esc(t.title) + "</p>" +
        "<p>A temporary flight restriction: aircraft, including drones, may not enter without permission while it is active. Times and altitudes are in the NOTAM.</p>" +
        '<p><a href="' + esc(t.link) + '" target="_blank" rel="noopener">Read the FAA NOTAM for times and altitudes</a></p>';
    } else {
      var s = it.d;
      var alt = s.lo != null && s.hi != null ? "<br>From " + feet(s.lo) + " to " + feet(s.hi)
        : s.hi != null ? "<br>Up to " + feet(s.hi) + " (lower limit not given)"
        : s.lo != null ? "<br>From " + feet(s.lo) + " up (upper limit not given)" : "";
      html = '<p class="exo-avwx-h"><span class="exo-avwx-dot" style="background:' + COLOR[s.kind] + '"></span><b>' + esc(s.kind) + (s.series ? " " + esc(s.series) : "") + "</b> · " + esc(hazardText(s.hazard)) + "</p>" +
        "<p>Valid " + esc(when(s.from)) + " to " + esc(when(s.to)) + alt + "</p>" +
        (s.raw ? '<p class="exo-avwx-raw"><code>' + esc(s.raw) + "</code></p>" : "");
    }
    c.innerHTML = html +
      '<p class="exo-avwx-src">' + (it.k === "TFR" ? "FAA tfr.faa.gov" : "NOAA Aviation Weather Center") + ". Not for flight planning; get an official briefing (1800wxbrief.com).</p>" +
      '<button type="button" class="btn" id="exo-airsp-close">CLOSE</button>';
    c.hidden = false;
    document.getElementById("exo-airsp-close").addEventListener("click", function () { c.hidden = true; });
  }
  function add(id, kind, ring, data) {
    var C = Cesium.Color;
    var col = C.fromCssColorString(COLOR[kind]);
    var flat = [];
    ring.forEach(function (p) { flat.push(p[0], p[1]); });
    if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) flat.push(ring[0][0], ring[0][1]);
    items.set(id, { k: kind, d: data });
    src.entities.add({
      id: id,
      polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(flat), material: col.withAlpha(kind === "TFR" ? 0.28 : 0.16), height: 0 },
      polyline: { positions: Cesium.Cartesian3.fromDegreesArray(flat), width: kind === "TFR" ? 2 : 1.5, material: col, clampToGround: false },
    });
  }
  function paint(j) {
    src.entities.removeAll();
    items.clear();
    (j.sigmets || []).forEach(function (s) { add("as:s:" + s.id, s.kind, s.ring, s); });
    (j.tfrs || []).forEach(function (t) { add("as:t:" + t.id, "TFR", t.ring, t); });
  }
  function ago(ms) {
    var m = Math.max(0, Math.round((Date.now() - ms) / 60000));
    return m < 1 ? "just now" : m + " min ago";
  }
  function refresh() {
    if (!on || !viewer) return;
    var mine = ++token;
    status("Loading TFRs, SIGMETs and AIRMETs…");
    fetch(API, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (mine !== token || !on) return;
        paint(j);
        var e = j.errors || {};
        var tfrNotams = {};
        (j.tfrs || []).forEach(function (t) { tfrNotams[t.notam] = 1; });
        var nT = Object.keys(tfrNotams).length;
        var nS = (j.sigmets || []).filter(function (s) { return s.kind === "SIGMET"; }).length;
        var nA = (j.sigmets || []).length - nS;
        var parts = [];
        parts.push(e.tfr ? "TFRs did not load (" + e.tfr + ")" : nT + (nT === 1 ? " TFR" : " TFRs") + (j.tfrListed != null && j.tfrListed > nT ? " drawn of " + j.tfrListed + " listed (the rest have no map shape)" : ""));
        parts.push(e.sigmet ? "SIGMETs and AIRMETs did not load (" + e.sigmet + ")" : nS + " SIGMET" + (nS === 1 ? "" : "s") + " · " + nA + " AIRMET" + (nA === 1 ? "" : "s"));
        status(parts.join(" · ") + " · checked " + ago(j.fetched || Date.now()) + " · US only. Tap an area for details.");
      })
      .catch(function () {
        if (mine === token) status("Airspace did not load (no connection). Turn AIRSPACE off and on to retry.");
      });
  }
  function start() {
    viewer = window.EXOPACE_VIEWER;
    if (!viewer || !window.Cesium) { status("Airspace needs the 3D globe, which has not started."); return; }
    src = new Cesium.CustomDataSource("airspace");
    viewer.dataSources.add(src);
    handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction(function (click) {
      var hit = viewer.scene.pick(click.position);
      var id = hit && hit.id && typeof hit.id.id === "string" ? hit.id.id : "";
      if (id.indexOf("as:") === 0) show(id);
      else card().hidden = true;
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    refresh();
    timer = setInterval(refresh, 5 * 60 * 1000);
  }
  function stop() {
    token++;
    clearInterval(timer);
    if (handler) handler.destroy();
    handler = null;
    if (src && viewer) viewer.dataSources.remove(src, true);
    src = null;
    items.clear();
    var c = document.getElementById("exo-airsp");
    if (c) c.hidden = true;
    status("");
  }
  window.EXO_AIRSPACE = {
    set: function (next) {
      if (next === on) return;
      on = next;
      if (on) start(); else stop();
    },
    _test: { hazardText: hazardText, feet: feet, COLOR: COLOR, show: show, ids: function () { return Array.from(items.keys()); } },
  };
})();
