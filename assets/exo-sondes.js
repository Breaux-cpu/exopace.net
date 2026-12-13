/* BALLOONS on the Mission globe: weather balloons (radiosondes) heard by volunteer receivers in
   the last hour, drawn at their altitude. Loaded only when BALLOONS is turned on (exo-traffic.js).
   Data: /api/weather/sondes (same-origin copy of SondeHub, open data CC BY-SA 2.0, 60 s). */
(function () {
  "use strict";
  var API = "/api/weather/sondes";
  var COLOR = "#c8f08a";
  var on = false, src = null, handler = null, viewer = null, timer = 0, token = 0, items = new Map();

  function status(text) {
    var n = document.getElementById("exo-sonde-status");
    if (n) n.textContent = text;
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
      "<p>Last heard " + esc(ago(s.t)) + ". Weather services launch these twice a day to measure the air.</p>" +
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
  function refresh() {
    if (!on || !viewer) return;
    var mine = ++token;
    status("Loading weather balloons…");
    fetch(API, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (mine !== token || !on) return;
        if (j.error) { status("Weather balloons did not load (" + j.error + "). Turn BALLOONS off and on to retry."); return; }
        var list = j.sondes || [];
        paint(list);
        status(list.length
          ? list.length + (list.length === 1 ? " weather balloon" : " weather balloons") + " heard in the last hour · checked " + ago(j.fetched || Date.now()) + ". Most launch near 00 and 12 UTC. Tap a dot."
          : "No weather balloons heard in the last hour. Most launch near 00 and 12 UTC (6 AM and 6 PM in Chicago). Checked " + ago(j.fetched || Date.now()) + ".");
      })
      .catch(function () {
        if (mine === token) status("Weather balloons did not load (no connection). Turn BALLOONS off and on to retry.");
      });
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
    refresh();
    timer = setInterval(refresh, 2 * 60 * 1000);
  }
  function stop() {
    token++;
    clearInterval(timer);
    if (handler) handler.destroy();
    handler = null;
    if (src && viewer) viewer.dataSources.remove(src, true);
    src = null;
    items.clear();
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
    _test: { show: show, ids: function () { return Array.from(items.keys()); } },
  };
})();
