/* G-AIRMET (CONUS) layer + TAF forecasts for the Mission globe.
   Loaded on demand by exo-traffic.js the first time G-AIRMET or TAF is turned on.
   Data: /api/gairmet?fore=0|3|6|9|12 and /api/taf?bbox=... | ?ids=... (same-origin, 5 min edge copy).
   G-AIRMET polygons are drawn by hazard; freezing-level contours (LineStrings) are drawn as polylines.
   Palette text on #1a212a is >= 4.5:1. */
(function () {
  "use strict";
  var G = window.EXO_GAIRMET;
  var T = window.EXO_TAF;
  var SRC = "Source: NOAA Aviation Weather Center (aviationweather.gov)";
  var FORES = [0, 3, 6, 9, 12];
  var gOn = false, tOn = false;
  var fore = 3;
  var hidden = {};
  var gData = {};
  var gSrc = null, gLabels = null, gHandler = null;
  var tBag = null, tHandler = null, tOffMove = null, tTimer = 0, tToken = 0;
  var tStations = {};
  var viewer = null;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; });
  }
  function ready() { return !!(window.EXOPACE_VIEWER && window.Cesium); }
  function render() { try { if (viewer) viewer.scene.requestRender(); } catch (e) { /* ignore */ } }
  function utc(v) {
    var ms = typeof v === "number" ? v * 1000 : Date.parse(String(v || ""));
    if (!Number.isFinite(ms)) return "";
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return p(d.getUTCDate()) + " " + p(d.getUTCHours()) + p(d.getUTCMinutes()) + "Z";
  }
  function panel(id, label) {
    var c = document.getElementById(id);
    if (c) return c;
    c = document.createElement("div");
    c.id = id;
    c.hidden = true;
    c.setAttribute("role", "dialog");
    c.setAttribute("aria-label", label);
    var host = document.getElementById("exo-storm");
    (host && host.parentNode ? host.parentNode : document.body).appendChild(c);
    return c;
  }
  function status(id, text) {
    var n = document.getElementById(id);
    if (n) n.textContent = text;
  }

  /* ---------------- G-AIRMET ---------------- */
  function gPanel() { return panel("exo-gairmet", "G-AIRMET aviation hazards (CONUS)"); }

  function drawGairmet() {
    if (!gSrc) return;
    gSrc.entities.removeAll();
    if (gLabels) gLabels.removeAll();
    var data = gData[fore];
    if (!gOn || !data || !Array.isArray(data.items)) { render(); return; }
    var C = Cesium.Color;
    data.items.forEach(function (it) {
      if (hidden[it.hazard]) return;
      var col = C.fromCssColorString(it.color);
      if (it.kind === "line") {
        it.lines.forEach(function (ln, i) {
          var flat = [];
          ln.forEach(function (p) { flat.push(p[0], p[1]); });
          gSrc.entities.add({
            id: "gm:" + it.id + ":l" + i,
            polyline: { positions: Cesium.Cartesian3.fromDegreesArray(flat), width: 2.2, material: col, clampToGround: false },
          });
          if (gLabels && ln.length && it.levels) {
            var mid = ln[Math.floor(ln.length / 2)];
            gLabels.add({
              position: Cesium.Cartesian3.fromDegrees(mid[0], mid[1], 0),
              text: it.levels === "SFC" ? "0°C SFC" : "0°C " + it.levels,
              font: "11px IBM Plex Mono, monospace",
              fillColor: col,
              outlineColor: C.fromCssColorString("#07090b"),
              outlineWidth: 3,
              style: Cesium.LabelStyle.FILL_AND_OUTLINE,
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
              scaleByDistance: new Cesium.NearFarScalar(1.5e6, 1.0, 2.0e7, 0.6),
            });
          }
        });
      } else {
        it.rings.forEach(function (ring, i) {
          var flat = [];
          ring.forEach(function (p) { flat.push(p[0], p[1]); });
          gSrc.entities.add({
            id: "gm:" + it.id + ":a" + i,
            polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(flat), material: col.withAlpha(0.14), height: 0 },
            polyline: { positions: Cesium.Cartesian3.fromDegreesArray(flat), width: 1.6, material: col, clampToGround: false },
          });
        });
      }
    });
    render();
  }

  function paintGPanel() {
    var c = gPanel();
    var data = gData[fore];
    var when = fore === 0 ? "NOW" : "+" + fore + " H";
    var html = '<p class="exo-avwx-h"><b>G-AIRMET · CONUS</b></p>';
    html += '<div class="exo-gm-fores" role="group" aria-label="G-AIRMET forecast hour">';
    FORES.forEach(function (f) {
      html += '<button type="button" class="btn exo-gm-fore" data-fore="' + f + '" aria-pressed="' + (f === fore ? "true" : "false") + '">' + (f === 0 ? "NOW" : "+" + f + "H") + "</button>";
    });
    html += "</div>";
    if (!data) {
      html += '<p class="exo-gm-sum" role="status">Loading G-AIRMET ' + when + "…</p>";
    } else if (data.status === "unavailable" || data.ok === false) {
      html += '<p class="exo-gm-sum" role="status">G-AIRMET did not load (NOAA Aviation Weather Center did not answer). Pick a forecast hour to retry.</p>';
    } else {
      var valid = data.validTime ? " · valid " + utc(data.validTime) : "";
      html += '<p class="exo-gm-sum" role="status">' + (data.count ? data.count + " shapes" : "No G-AIRMETs") + " for " + when + valid +
        (data.stale ? " · last good copy (stale)" : "") + "</p>";
      var keys = Object.keys(G.HAZARDS);
      Object.keys(data.counts || {}).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); });
      html += '<ul class="exo-gm-legend" aria-label="G-AIRMET hazards, tap to show or hide">';
      keys.forEach(function (k) {
        var info = G.HAZARDS[k] || G.hazardInfo(k);
        var n = (data.counts && data.counts[k]) || 0;
        var on = !hidden[k];
        html += '<li><button type="button" class="exo-gm-hz" data-hz="' + esc(k) + '" aria-pressed="' + (on ? "true" : "false") + '"' + (n ? "" : " disabled") + ">" +
          '<span class="exo-gm-swatch' + (k === "FZLVL" ? " exo-gm-swatch-line" : "") + '" style="background:' + info.color + '"></span>' +
          "<span>" + esc(info.label) + " · " + esc(info.name) + "</span><b>" + n + "</b></button></li>";
      });
      html += "</ul>";
      var list = data.items.filter(function (it) { return !hidden[it.hazard]; });
      if (list.length) {
        html += '<ol class="exo-gm-list" tabindex="0" aria-label="G-AIRMET list">';
        list.slice(0, 80).forEach(function (it) {
          var bits = [it.label + (it.tag ? " " + it.tag : ""), it.product, it.levels, it.severity].filter(Boolean).join(" · ");
          html += '<li><button type="button" class="exo-gm-go" data-gm="' + esc(it.id) + '"><span class="exo-gm-swatch' + (it.kind === "line" ? " exo-gm-swatch-line" : "") + '" style="background:' + it.color + '"></span><span>' +
            esc(bits) + (it.kind === "line" ? " · line" : "") + (it.dueTo ? '<small>Reported as: ' + esc(it.dueTo) + "</small>" : "") + "</span></button></li>";
        });
        html += "</ol>";
      }
    }
    html += '<p class="exo-avwx-src">' + esc(SRC) + ". CONUS only. Not for flight planning; get an official briefing.</p>" +
      '<button type="button" class="btn" id="exo-gm-close">CLOSE</button>';
    c.innerHTML = html;
    c.hidden = !gOn;
  }

  function loadGairmet(f, force) {
    if (gData[f] && !force && gData[f].status !== "unavailable") { paintGPanel(); drawGairmet(); return Promise.resolve(gData[f]); }
    status("exo-gairmet-status", "Loading G-AIRMET…");
    return fetch("/api/gairmet?fore=" + f, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, status: "unavailable", fore: f, items: [], counts: {}, count: 0 }; })
      .then(function (j) {
        if (!j || typeof j !== "object") j = { ok: false, status: "unavailable", fore: f, items: [], counts: {}, count: 0 };
        if (!Array.isArray(j.items)) j.items = [];
        gData[f] = j;
        window.EXO_GAIRMET_DATA = j;
        if (!gOn) return j;
        if (f === fore) {
          paintGPanel();
          drawGairmet();
          var d = G.describe(j);
          status("exo-gairmet-status", "G-AIRMET " + (f === 0 ? "now" : "+" + f + " h") + ": " + (j.status === "unavailable" ? "unavailable" : j.count + " shapes (" + (j.lines || 0) + " freezing-level lines)") + (j.stale ? " · stale" : "") + " · NOAA AWC");
          void d;
        }
        return j;
      });
  }

  function focusItem(id) {
    var data = gData[fore];
    if (!data || !ready()) return;
    var it = data.items.find(function (x) { return x.id === id; });
    if (!it) return;
    var pts = it.kind === "line" ? [].concat.apply([], it.lines) : [].concat.apply([], it.rings);
    if (!pts.length) return;
    var lons = pts.map(function (p) { return p[0]; }), lats = pts.map(function (p) { return p[1]; });
    var w = Math.min.apply(null, lons), e = Math.max.apply(null, lons), s = Math.min.apply(null, lats), n = Math.max.apply(null, lats);
    var pad = 1.5;
    viewer.camera.flyTo({
      destination: Cesium.Rectangle.fromDegrees(Math.max(-180, w - pad), Math.max(-90, s - pad), Math.min(180, e + pad), Math.min(90, n + pad)),
      duration: 1.4,
    });
  }

  function gStart() {
    viewer = window.EXOPACE_VIEWER;
    if (!ready()) { status("exo-gairmet-status", "G-AIRMET needs the 3D globe, which has not started."); return; }
    if (!gSrc) {
      gSrc = new Cesium.CustomDataSource("exo-gairmet");
      viewer.dataSources.add(gSrc);
      gLabels = viewer.scene.primitives.add(new Cesium.LabelCollection());
    }
    gSrc.show = true;
    if (gLabels) gLabels.show = true;
    if (!gHandler) {
      gHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      gHandler.setInputAction(function (click) {
        if (!gOn) return;
        var hit = viewer.scene.pick(click.position);
        var id = hit && hit.id && typeof hit.id.id === "string" ? hit.id.id : "";
        if (id.indexOf("gm:") !== 0) return;
        var key = id.slice(3).replace(/:[la]\d+$/, "");
        var data = gData[fore];
        var it = data && data.items.find(function (x) { return x.id === key; });
        if (!it) return;
        var c = gPanel();
        var old = c.querySelector(".exo-gm-pick");
        if (old) old.remove();
        var p = document.createElement("p");
        p.className = "exo-gm-pick";
        p.textContent = [it.label + (it.tag ? " " + it.tag : ""), it.name, it.levels, it.severity, it.dueTo ? "Reported as: " + it.dueTo : ""].filter(Boolean).join(" · ");
        c.insertBefore(p, c.firstChild.nextSibling);
        c.hidden = false;
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }
    paintGPanel();
    loadGairmet(fore);
  }
  function gStop() {
    if (gSrc) { gSrc.entities.removeAll(); gSrc.show = false; }
    if (gLabels) { gLabels.removeAll(); gLabels.show = false; }
    var c = document.getElementById("exo-gairmet");
    if (c) c.hidden = true;
    status("exo-gairmet-status", "");
    render();
  }

  /* ---------------- TAF ---------------- */
  function tPanel() { return panel("exo-taf", "TAF terminal forecast"); }
  function windText(p) {
    if (p.wspd == null) return "wind not given";
    if (p.wspd === 0) return "calm";
    var from = p.wdir === "VRB" ? "variable" : (p.wdir == null ? "" : String(p.wdir).padStart(3, "0") + "°");
    return from + " " + p.wspd + " kt" + (p.wgst ? " gusting " + p.wgst : "");
  }
  function cloudText(p) {
    if (!p.clouds.length) return "no clouds given";
    return p.clouds.map(function (c) { return c.cover + (c.base != null ? " " + Number(c.base).toLocaleString("en-US") + " ft" : "") + (c.type ? " " + c.type : ""); }).join(", ");
  }
  function showTaf(t) {
    var c = tPanel();
    var html = '<p class="exo-avwx-h"><b>' + esc(t.id) + "</b> · " + esc(t.name) + (t.remarks ? " · " + esc(t.remarks) : "") + "</p>";
    html += "<p>TAF issued " + esc(utc(t.issueTime)) + " · valid " + esc(utc(t.from)) + " to " + esc(utc(t.to)) + " · " + t.groups + " forecast group" + (t.groups === 1 ? "" : "s") +
      (t.cat ? ' · worst prevailing <b style="color:' + (T.CAT_COLOR[t.cat] || "#e6f0ea") + '">' + esc(t.cat) + "</b>" : "") + "</p>";
    html += '<div class="exo-taf-scroll"><table class="exo-taf-table"><thead><tr><th scope="col">Group</th><th scope="col">From (UTC)</th><th scope="col">Wind</th><th scope="col">Visibility</th><th scope="col">Clouds</th><th scope="col">Category</th></tr></thead><tbody>';
    t.periods.forEach(function (p) {
      html += '<tr><td>' + esc(p.label) + "</td><td>" + esc(utc(p.from)) + (p.bec ? " (by " + esc(utc(p.bec)) + ")" : "") + "</td><td>" + esc(windText(p)) +
        (p.wshear && p.wshear.spd != null ? "<br>shear " + esc(p.wshear.hgt) + " ft " + esc(p.wshear.dir) + "°/" + esc(p.wshear.spd) + " kt" : "") +
        "</td><td>" + esc(p.visib == null ? "—" : (p.visib + " SM")) + (p.wx ? "<br>" + esc(p.wx) : "") + "</td><td>" + esc(cloudText(p)) + "</td><td" +
        (p.cat ? ' style="color:' + (T.CAT_COLOR[p.cat] || "#e6f0ea") + '"' : "") + ">" + esc(p.cat || "—") + "</td></tr>";
    });
    html += "</tbody></table></div>";
    if (t.raw) html += '<p class="exo-avwx-raw"><code>' + esc(t.raw) + "</code></p>";
    html += '<form class="exo-taf-form"><label for="exo-taf-ids">Station IDs</label> <input id="exo-taf-ids" name="ids" maxlength="120" autocomplete="off" spellcheck="false" placeholder="KIAH, KHOU"> <button type="submit" class="btn">GET TAF</button></form>';
    html += '<p class="exo-avwx-src">' + esc(SRC) + ". Not for flight planning; get an official briefing.</p>" +
      '<button type="button" class="btn" id="exo-taf-close">CLOSE</button>';
    c.innerHTML = html;
    c.hidden = false;
  }
  function showTafMessage(msg, list) {
    var c = tPanel();
    var html = '<p class="exo-avwx-h"><b>TAF · terminal forecasts</b></p><p role="status">' + esc(msg) + "</p>";
    if (list && list.length) {
      html += '<ul class="exo-taf-picks">';
      list.forEach(function (t) { html += '<li><button type="button" class="btn exo-taf-pick" data-taf="' + esc(t.id) + '">' + esc(t.id) + (t.cat ? " · " + esc(t.cat) : "") + "</button></li>"; });
      html += "</ul>";
    }
    html += '<form class="exo-taf-form"><label for="exo-taf-ids">Station IDs</label> <input id="exo-taf-ids" name="ids" maxlength="120" autocomplete="off" spellcheck="false" placeholder="KIAH, KHOU"> <button type="submit" class="btn">GET TAF</button></form>';
    html += '<p class="exo-avwx-src">' + esc(SRC) + ".</p>" + '<button type="button" class="btn" id="exo-taf-close">CLOSE</button>';
    c.innerHTML = html;
    c.hidden = false;
  }
  function box() {
    var r = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
    if (!r) return null;
    var D = Cesium.Math.toDegrees;
    var w = D(r.west), e = D(r.east), s = D(r.south), n = D(r.north);
    if (e < w) return null;
    if (n - s > 25 || e - w > 35) return null;
    return [s, w, n, e].map(function (x) { return x.toFixed(1); }).join(",");
  }
  function paintTafs(list) {
    if (!tBag) return;
    tBag.removeAll();
    tStations = {};
    list.forEach(function (t) {
      tStations["taf:" + t.id] = t;
      tBag.add({
        id: "taf:" + t.id,
        position: Cesium.Cartesian3.fromDegrees(t.lon, t.lat, 60),
        pixelSize: 8,
        color: Cesium.Color.fromCssColorString(T.CAT_COLOR[t.cat] || "#cfd8dc"),
        outlineColor: Cesium.Color.fromCssColorString("#07090b"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    });
    render();
  }
  function refreshTaf() {
    if (!tOn || !viewer) return;
    var b = box();
    if (!b) {
      if (tBag) tBag.removeAll();
      status("exo-taf-status", "TAF: zoom in to about a state or smaller, or enter station IDs.");
      return;
    }
    var mine = ++tToken;
    status("exo-taf-status", "Loading TAFs…");
    fetch("/api/taf?bbox=" + b, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (mine !== tToken || !tOn) return;
        if (!j || j.status === "unavailable") { status("exo-taf-status", "TAF did not load (NOAA Aviation Weather Center did not answer)."); return; }
        var list = j.tafs || [];
        window.EXO_TAF_DATA = j;
        paintTafs(list);
        status("exo-taf-status", list.length ? "TAF: " + list.length + " station" + (list.length === 1 ? "" : "s") + " · " + (j.groups || 0) + " forecast groups · tap a square · NOAA AWC" + (j.stale ? " · stale" : "")
          : "TAF: no stations in this view issue TAFs.");
      })
      .catch(function () { if (mine === tToken) status("exo-taf-status", "TAF did not load (no connection)."); });
  }
  function lookupIds(raw) {
    var ids = T.parseIds(raw);
    if (!ids) { showTafMessage("Enter 1 to 50 station IDs, like KIAH or KIAH, KHOU."); return; }
    showTafMessage("Loading TAF for " + ids.join(", ") + "…");
    fetch("/api/taf?ids=" + ids.join(","), { credentials: "omit" })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) { showTafMessage((x.j && x.j.error) || "TAF request failed."); return; }
        var list = (x.j && x.j.tafs) || [];
        if (!list.length) { showTafMessage(x.j && x.j.status === "unavailable" ? "TAF did not load (NOAA Aviation Weather Center did not answer)." : "No TAF issued for " + ids.join(", ") + "."); return; }
        list.forEach(function (t) { tStations["taf:" + t.id] = t; });
        if (list.length === 1) showTaf(list[0]);
        else showTafMessage(list.length + " TAFs · " + (x.j.groups || 0) + " forecast groups", list);
      })
      .catch(function () { showTafMessage("TAF did not load (no connection)."); });
  }
  function tSoon() { clearTimeout(tTimer); tTimer = setTimeout(refreshTaf, 700); }
  function tStart() {
    viewer = window.EXOPACE_VIEWER;
    if (!ready()) { status("exo-taf-status", "TAF needs the 3D globe, which has not started."); return; }
    if (!tBag) tBag = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    tBag.show = true;
    tOffMove = viewer.camera.moveEnd.addEventListener(tSoon);
    if (!tHandler) {
      tHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      tHandler.setInputAction(function (click) {
        if (!tOn) return;
        var hit = viewer.scene.pick(click.position);
        var id = hit && typeof hit.id === "string" ? hit.id : "";
        if (id.indexOf("taf:") === 0 && tStations[id]) showTaf(tStations[id]);
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    }
    refreshTaf();
  }
  function tStop() {
    tToken++;
    clearTimeout(tTimer);
    if (tOffMove) tOffMove();
    tOffMove = null;
    if (tBag) { tBag.removeAll(); tBag.show = false; }
    var c = document.getElementById("exo-taf");
    if (c) c.hidden = true;
    status("exo-taf-status", "");
    render();
  }

  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var fb = t.closest(".exo-gm-fore");
    if (fb) { fore = Number(fb.getAttribute("data-fore")); paintGPanel(); drawGairmet(); loadGairmet(fore); return; }
    var hb = t.closest(".exo-gm-hz");
    if (hb && !hb.disabled) { var k = hb.getAttribute("data-hz"); hidden[k] = !hidden[k]; paintGPanel(); drawGairmet(); return; }
    var go = t.closest(".exo-gm-go");
    if (go) { focusItem(go.getAttribute("data-gm")); return; }
    if (t.closest("#exo-gm-close")) { gPanel().hidden = true; return; }
    if (t.closest("#exo-taf-close")) { tPanel().hidden = true; return; }
    var pick = t.closest(".exo-taf-pick");
    if (pick) { var st = tStations["taf:" + pick.getAttribute("data-taf")]; if (st) showTaf(st); return; }
  });
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!f || !f.classList || !f.classList.contains("exo-taf-form")) return;
    e.preventDefault();
    var input = f.querySelector("input");
    lookupIds(input ? input.value : "");
  });

  function loadLib(src, globalName) {
    if (window[globalName]) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  window.EXO_GAIRMET_UI = {
    setGairmet: function (next) {
      next = !!next;
      if (next === gOn) return;
      gOn = next;
      if (!gOn) { gStop(); return; }
      loadLib("/assets/exo-gairmet.js?v=1", "EXO_GAIRMET").then(function () { G = window.EXO_GAIRMET; if (gOn) gStart(); }, function () {
        status("exo-gairmet-status", "G-AIRMET did not load (no connection).");
      });
    },
    setTaf: function (next) {
      next = !!next;
      if (next === tOn) return;
      tOn = next;
      if (!tOn) { tStop(); return; }
      loadLib("/assets/exo-taf.js?v=1", "EXO_TAF").then(function () {
        T = window.EXO_TAF;
        if (!tOn) return;
        tStart();
        showTafMessage("Tap a TAF station on the globe, or enter station IDs.");
      }, function () { status("exo-taf-status", "TAF did not load (no connection)."); });
    },
    openGairmet: function () { if (gOn) gPanel().hidden = false; },
    _state: function () { return { gOn: gOn, tOn: tOn, fore: fore, hidden: hidden, gData: gData }; },
  };
})();
