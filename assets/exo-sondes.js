/* BALLOONS on the Mission globe: weather balloons (radiosondes) heard by volunteer receivers in
   the last hour, drawn at their altitude. Loaded only when BALLOONS is turned on (exo-traffic.js).
   Data: /api/weather/sondes (same-origin copy of SondeHub, open data CC BY-SA 2.0). The copy asks
   SondeHub at most once per 5 minutes. While BALLOONS is on and the tab is visible, this asks our
   copy once on enable and then every 5 minutes; it stops as soon as the layer is off or the tab
   is hidden. After a failure it waits 10 minutes before trying again. */
(function () {
  "use strict";
  var API = "/api/weather/sondes";
  var COLOR = "#ffb84d";
  var EVERY = 5 * 60 * 1000;
  var BACKOFF = 10 * 60 * 1000;
  var on = false, src = null, handler = null, viewer = null, timer = 0, token = 0, items = new Map();
  var last = null, lastError = "", watching = false;

  var cleared = true;
  function statusEl() {
    var n = document.getElementById("exo-sonde-status");
    if (!n) return null;
    if (!cleared && !n.querySelector(".exo-sonde-line")) {
      n.innerHTML = '<span class="exo-sonde-line"></span> <span class="exo-sonde-credit">Data: <a href="https://sondehub.org/" target="_blank" rel="noopener">SondeHub</a> volunteer receivers (CC BY-SA 2.0).</span>';
    }
    return n;
  }
  function status(text) {
    cleared = !text;
    var n = document.getElementById("exo-sonde-status");
    if (!n) return;
    if (cleared) { n.textContent = ""; return; }
    n = statusEl();
    n.querySelector(".exo-sonde-line").textContent = text;
    n.querySelector(".exo-sonde-credit").hidden = !text;
  }
  function card() {
    var c = document.getElementById("exo-sonde");
    if (c) return c;
    c = document.createElement("div");
    c.id = "exo-sonde";
    c.hidden = true;
    c.setAttribute("role", "dialog");
    c.setAttribute("aria-label", "Weather balloon details");
    var host = document.getElementById("exo-storm");
    (host && host.parentNode ? host.parentNode : document.body).appendChild(c);
    return c;
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; });
  }
  function ago(ms) {
    var m = Math.max(0, Math.round((Date.now() - ms) / 60000));
    return m < 1 ? "just now" : m + " min ago";
  }
  function clock(ms) {
    try { return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZoneName: "short" }); } catch (e) { return ""; }
  }
  function phase(up) {
    if (up == null) return "";
    if (up > 1) return "rising " + up.toFixed(1) + " m/s";
    if (up < -1) return "falling " + (-up).toFixed(1) + " m/s (after the balloon burst)";
    return "level";
  }
  function show(id) {
    var s = items.get(id);
    var c = card();
    if (!s) { c.hidden = true; return; }
    var rows = [];
    if (s.alt != null) rows.push(Math.round(s.alt).toLocaleString() + " m (" + Math.round(s.alt * 3.281).toLocaleString() + " ft)" + (phase(s.up) ? ", " + phase(s.up) : ""));
    if (s.speed != null) rows.push("drifting " + Math.round(s.speed * 3.6) + " km/h");
    if (s.temp != null) rows.push("air " + s.temp.toFixed(1) + " °C" + (s.rh != null ? ", humidity " + Math.round(s.rh) + "%" : ""));
    c.innerHTML = '<p class="exo-avwx-h"><span class="exo-avwx-dot" style="background:' + COLOR + '"></span><b>Balloon ' + esc(s.serial) + "</b>" + (s.type ? " · " + esc(s.type) : "") + "</p>" +
      "<p>" + rows.map(esc).join("<br>") + "</p>" +
      "<p>Last heard " + esc(ago(s.t)) + " (" + esc(clock(s.t)) + "). Weather services launch these twice a day to measure the air.</p>" +
      '<p><a href="https://sondehub.org/' + encodeURIComponent(s.serial) + '" target="_blank" rel="noopener">Track it on SondeHub</a></p>' +
      '<p class="exo-avwx-src">SondeHub volunteer receivers (CC BY-SA 2.0). Positions can lag or jump.</p>' +
      '<button type="button" class="btn" id="exo-sonde-close">CLOSE</button>';
    c.hidden = false;
    document.getElementById("exo-sonde-close").addEventListener("click", function () { c.hidden = true; });
  }
  function paint(list) {
    src.entities.removeAll();
    items.clear();
    var col = Cesium.Color.fromCssColorString(COLOR);
    list.forEach(function (s, i) {
      var id = "sd:" + i;
      items.set(id, s);
      var h = s.alt != null && s.alt > 0 ? s.alt : 0;
      src.entities.add({
        id: id,
        position: Cesium.Cartesian3.fromDegrees(s.lon, s.lat, h),
        point: { pixelSize: 9, color: col, outlineColor: Cesium.Color.BLACK, outlineWidth: 1.5, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        polyline: h > 0 ? { positions: Cesium.Cartesian3.fromDegreesArrayHeights([s.lon, s.lat, 0, s.lon, s.lat, h]), width: 1, material: col.withAlpha(0.5) } : undefined,
      });
    });
  }
  function clear() {
    clearTimeout(timer);
    timer = 0;
  }
  function later(ms) {
    clear();
    if (on && src && !document.hidden) timer = setTimeout(refresh, ms);
  }
  function stamp(j) {
    var f = j.fetched || Date.now();
    return "updated " + clock(f) + " (" + ago(f) + ")";
  }
  function summary(j) {
    var list = j.sondes || [];
    var fresh = j.stale ? "; this is the last good copy because SondeHub " + (j.upstream || "did not answer just now") + ", retrying later" : "";
    if (!list.length) return "No weather balloons heard in the last hour" + fresh + ". Most are launched near 00 and 12 UTC (6 AM and 6 PM in Chicago), so try again then. SondeHub " + stamp(j) + ".";
    return list.length + (list.length === 1 ? " weather balloon" : " weather balloons") + " heard in the last hour" + fresh + ". SondeHub " + stamp(j) + " · refreshes every 5 min while BALLOONS is on and this tab is showing. Tap a dot.";
  }
  function refresh() {
    if (!on || !src) return Promise.resolve();
    var mine = ++token;
    if (!last) status("Loading weather balloons…");
    return fetch(API, { credentials: "omit" })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }, function () { return { ok: false, j: {} }; }); })
      .then(function (res) {
        if (mine !== token || !on) return;
        var j = res.j || {};
        if (!res.ok || j.error) {
          var why = j.error || "did not answer";
          var next = j.retryAt ? " It will try again after " + clock(j.retryAt) + "." : " It will try again in 10 minutes.";
          lastError = "Weather balloons did not load: " + why + "." + (last ? " Showing the last list from " + clock(last.fetched) + "." : "") + next + (j.retryAt ? "" : " Or turn BALLOONS off and on to retry sooner.");
          status(lastError);
          later(BACKOFF);
          return;
        }
        last = j;
        lastError = "";
        paint(j.sondes || []);
        status(summary(j));
        later(EVERY);
      })
      .catch(function () {
        if (mine !== token || !on) return;
        status("Weather balloons did not load (no connection)." + (last ? " Showing the last list from " + clock(last.fetched) + "." : "") + " It will try again in 10 minutes, or turn BALLOONS off and on to retry sooner.");
        later(BACKOFF);
      });
  }
  function onVisible() {
    if (!on || !src) return;
    if (document.hidden) { clear(); token++; return; }
    var age = last ? Date.now() - last.fetched : Infinity;
    if (!lastError && age < EVERY) { later(EVERY - age); return; }
    refresh();
  }
  function start() {
    viewer = window.EXOPACE_VIEWER;
    if (!viewer || !window.Cesium) { status("Weather balloons need the 3D globe, which has not started."); return; }
    src = new Cesium.CustomDataSource("sondes");
    viewer.dataSources.add(src);
    handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction(function (click) {
      var hit = viewer.scene.pick(click.position);
      var id = hit && hit.id && typeof hit.id.id === "string" ? hit.id.id : "";
      if (id.indexOf("sd:") === 0) show(id);
      else card().hidden = true;
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    if (!watching) { document.addEventListener("visibilitychange", onVisible); watching = true; }
    last = null;
    lastError = "";
    if (document.hidden) status("Weather balloons load when this tab is showing.");
    else refresh();
  }
  function stop() {
    token++;
    clear();
    if (handler) handler.destroy();
    handler = null;
    if (src && viewer) viewer.dataSources.remove(src, true);
    src = null;
    items.clear();
    last = null;
    var c = document.getElementById("exo-sonde");
    if (c) c.hidden = true;
    status("");
  }
  window.EXO_SONDES = {
    set: function (next) {
      if (next === on) return;
      on = next;
      if (on) start(); else stop();
    },
    _test: { show: show, ids: function () { return Array.from(items.keys()); }, timerOn: function () { return !!timer; } },
  };
})();
