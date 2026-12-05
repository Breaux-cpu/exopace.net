/* Airport weather on the Mission globe: NOAA METAR flight categories for the
   airports in view. Loaded only when AIRPORT WX is turned on (exo-traffic.js).
   Data: /api/weather/metar (same-origin copy of aviationweather.gov, 5 min). */
(function () {
  "use strict";
  var API = "/api/weather/metar";
  var CAT = {
    VFR: { color: "#3ecf6e", word: "Good", rule: "clouds 3,000 ft or higher and visibility over 5 miles" },
    MVFR: { color: "#4f8cff", word: "Marginal", rule: "clouds 1,000 to 3,000 ft, or visibility 3 to 5 miles" },
    IFR: { color: "#ff4f4f", word: "Poor", rule: "clouds 500 to under 1,000 ft, or visibility 1 to under 3 miles" },
    LIFR: { color: "#d65cff", word: "Very poor", rule: "clouds under 500 ft, or visibility under 1 mile" },
  };
  var COVER = { FEW: "a few clouds", SCT: "scattered clouds", BKN: "broken clouds", OVC: "overcast", OVX: "sky hidden", VV: "sky hidden" };
  var on = false, bag = null, handler = null, viewer = null, timer = 0, token = 0, stations = new Map(), offMove = null;

  function status(text) {
    var n = document.getElementById("exo-avwx-status");
    if (n) n.textContent = text;
  }
  function card() {
    var c = document.getElementById("exo-avwx");
    if (c) return c;
    c = document.createElement("div");
    c.id = "exo-avwx";
    c.hidden = true;
    c.setAttribute("role", "dialog");
    c.setAttribute("aria-label", "Airport weather");
    var host = document.getElementById("exo-storm");
    (host && host.parentNode ? host.parentNode : document.body).appendChild(c);
    return c;
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; });
  }
  function ago(sec) {
    var m = Math.max(0, Math.round((Date.now() / 1000 - sec) / 60));
    if (m < 1) return "just now";
    if (m < 90) return m + " min ago";
    return Math.round(m / 60) + " h ago";
  }
  function clock(sec) {
    try { return new Date(sec * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); } catch (e) { return ""; }
  }
  function cloudText(list) {
    if (!list || !list.length) return "none reported";
    var c0 = list[0].cover;
    if (c0 === "CLR" || c0 === "SKC" || c0 === "CAVOK") return "clear";
    return list.map(function (c) {
      var w = COVER[c.cover] || c.cover.toLowerCase();
      return c.base == null ? w : w + " at " + Number(c.base).toLocaleString() + " ft";
    }).join(", ");
  }
  function windText(s) {
    if (s.wspd == null) return "not reported";
    if (s.wspd === 0) return "calm";
    var from = s.wdir === "VRB" ? "variable" : "from " + s.wdir + "°";
    return from + " at " + s.wspd + " kt" + (s.wgst ? ", gusts " + s.wgst + " kt" : "");
  }
  function visText(v) {
    if (v == null) return "not reported";
    if (String(v) === "10+") return "10 miles or more";
    if (String(v) === "6+") return "6 miles or more";
    return v + (Number(v) === 1 ? " mile" : " miles");
  }
  function show(id) {
    var s = stations.get(id);
    var c = card();
    if (!s) { c.hidden = true; return; }
    var k = CAT[s.cat];
    c.innerHTML =
      '<p class="exo-avwx-h"><b>' + esc(s.id) + "</b> · " + esc(s.name) + "</p>" +
      (k ? '<p><span class="exo-avwx-dot" style="background:' + k.color + '"></span>' + esc(s.cat) + " · " + k.word + " flying weather: " + k.rule + ".</p>"
        : "<p>No flight category in this report.</p>") +
      "<p>Clouds: " + esc(cloudText(s.clouds)) + "<br>Wind: " + esc(windText(s)) + "<br>Visibility: " + esc(visText(s.visib)) +
      (s.temp == null ? "" : "<br>Temperature: " + Math.round(s.temp) + " °C") + "</p>" +
      "<p>Observed " + ago(s.obs) + (clock(s.obs) ? " (" + clock(s.obs) + ")" : "") + ".</p>" +
      (s.raw ? '<p class="exo-avwx-raw"><code>' + esc(s.raw) + "</code></p>" : "") +
      '<p class="exo-avwx-src">NOAA Aviation Weather Center. Not for flight planning; get an official briefing.</p>' +
      '<button type="button" class="btn" id="exo-avwx-close">CLOSE</button>';
    c.hidden = false;
    document.getElementById("exo-avwx-close").addEventListener("click", function () { c.hidden = true; });
  }
  function box() {
    var r = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
    if (!r) return null;
    var D = Cesium.Math.toDegrees;
    var w = D(r.west), e = D(r.east), s = D(r.south), n = D(r.north);
    if (e < w) return null; /* view crosses the date line: too wide anyway */
    if (n - s > 25 || e - w > 35) return null;
    return [s, w, n, e].map(function (x) { return x.toFixed(1); }).join(",");
  }
  function paint(list) {
    bag.removeAll();
    stations.clear();
    var C = Cesium.Color;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      stations.set("wx:" + s.id, s);
      bag.add({
        id: "wx:" + s.id,
        position: Cesium.Cartesian3.fromDegrees(s.lon, s.lat, 50),
        pixelSize: 9,
        color: C.fromCssColorString(CAT[s.cat] ? CAT[s.cat].color : "#9aa5b1"),
        outlineColor: C.BLACK,
        outlineWidth: 1.5,
      });
    }
  }
  function refresh() {
    if (!on || !viewer) return;
    var b = box();
    if (!b) {
      bag.removeAll();
      stations.clear();
      status("Zoom in to about a state or smaller to see airport weather.");
      return;
    }
    var mine = ++token;
    status("Loading airport weather…");
    fetch(API + "?bbox=" + b, { credentials: "omit" })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (mine !== token || !on) return;
        if (!x.ok) { status("Airport weather did not load (NOAA did not answer). Move the map to try again."); return; }
        var list = x.j.stations || [];
        paint(list);
        if (!list.length) { status("No airports in this view send weather reports. Move the map."); return; }
        var newest = 0;
        list.forEach(function (s) { if (s.obs > newest) newest = s.obs; });
        status(list.length + (list.length === 1 ? " airport" : " airports") + " · newest report " + ago(newest) + " · NOAA");
      })
      .catch(function () {
        if (mine === token) status("Airport weather did not load (no connection). Move the map to try again.");
      });
  }
  function soon() { clearTimeout(timer); timer = setTimeout(refresh, 700); }
  function start() {
    viewer = window.EXOPACE_VIEWER;
    if (!viewer || !window.Cesium) { status("Airport weather needs the 3D globe, which has not started."); return; }
    bag = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    offMove = viewer.camera.moveEnd.addEventListener(soon);
    handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction(function (click) {
      var hit = viewer.scene.pick(click.position);
      var id = hit && typeof hit.id === "string" ? hit.id : "";
      if (id.indexOf("wx:") === 0) show(id);
      else card().hidden = true;
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    refresh();
  }
  function stop() {
    token++;
    clearTimeout(timer);
    if (offMove) offMove();
    offMove = null;
    if (handler) handler.destroy();
    handler = null;
    if (bag && viewer) viewer.scene.primitives.remove(bag);
    bag = null;
    stations.clear();
    var c = document.getElementById("exo-avwx");
    if (c) c.hidden = true;
    status("");
  }
  window.EXO_AVWX = {
    set: function (next) {
      if (next === on) return;
      on = next;
      if (on) start(); else stop();
    },
    _test: { cloudText: cloudText, windText: windText, visText: visText, CAT: CAT },
  };
})();
