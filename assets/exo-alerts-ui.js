/* Alerts wiring for /mission/ (ALRT button in the status strip + alerts panel + globe points/polygons) and /system/ (status row).
   Integrates GDACS + NWS (/api/alerts) and Environment and Climate Change Canada (/api/ca-alerts).
   Markup is in the HTML from first paint, so filling it in never shifts the layout. Fetch is deferred until idle.
   Globe markers use a lightweight Cesium PointPrimitiveCollection + PolylineCollection (#EF4444 Red/Extreme/Warning, #F97316 Orange/Severe/Watch). */
(function () {
  var A = window.EXO_ALERTS;
  if (!A) return;
  var last = null;
  var caLast = null;
  var tsuLast = null;
  var T = window.EXO_TSUNAMI || null;
  var inflight = null;
  var layerOn = true;
  var selectedId = null;
  var bag = null;
  var polyBag = null;
  var points = {};
  var LIST_MAX = 80;

  function fetchJson(url, signal) {
    return fetch(url, { cache: "no-store", signal: signal })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; });
  }

  function mergeWithCa(baseDesc, caData) {
    var caAlerts = (caData && Array.isArray(caData.alerts) && caData.status !== "unavailable") ? caData.alerts : [];
    var baseAlerts = (baseDesc && Array.isArray(baseDesc.alerts)) ? baseDesc.alerts : [];
    if (!caAlerts.length) {
      return Object.assign({}, baseDesc, { ecccCount: 0, caAttribution: null });
    }
    var merged = baseAlerts.concat(caAlerts);
    merged.sort(function (a, b) {
      var ra = a.severity === "RED" ? 0 : 1;
      var rb = b.severity === "RED" ? 0 : 1;
      if (ra !== rb) return ra - rb;
      var ta = a.updated ? Date.parse(a.updated) : 0;
      var tb = b.updated ? Date.parse(b.updated) : 0;
      return tb - ta;
    });
    var redCount = merged.filter(function (x) { return x.severity === "RED"; }).length;
    var orangeCount = merged.length - redCount;
    var level = redCount > 0 ? "critical" : (merged.length > 0 ? "warn" : (baseDesc ? baseDesc.level : "quiet"));
    if (baseDesc && baseDesc.stale) level = "stale";
    var caNote = caAlerts.length + " Canada (" + (caData.attribution || "Environment and Climate Change Canada") + ")";
    var summary = (baseDesc && baseDesc.level !== "unavailable" ? baseDesc.summary + " · +" + caNote : "LIVE · " + caNote);
    return Object.assign({}, baseDesc, {
      level: level,
      pill: "ALRT " + merged.length,
      short: "ALRT " + merged.length,
      redCount: redCount,
      orangeCount: orangeCount,
      ecccCount: caAlerts.length,
      caAttribution: caData.attribution || "Environment and Climate Change Canada",
      summary: summary,
      alerts: merged,
    });
  }

  /* NOAA Tsunami.gov: only active (unexpired) Warning/Advisory/Watch/Potential Threat bulletins become ALRT rows.
     Information statements never become rows. */
  function mergeWithTsunami(desc, tsuData) {
    if (!T) return desc;
    var rows = [];
    try { rows = T.alertRows(tsuData && tsuData.status === "stale" ? Object.assign({}, T.reevaluate(tsuData, Date.now()), { status: "stale", stale: true }) : T.reevaluate(tsuData, Date.now())); } catch (e) { rows = []; }
    var td = T.describe(tsuData, Date.now());
    var base = (desc && Array.isArray(desc.alerts)) ? desc.alerts : [];
    if (!rows.length) return Object.assign({}, desc, { tsunamiCount: 0, tsunamiLine: td.line, tsunamiLevel: td.level });
    var merged = rows.concat(base);
    var red = merged.filter(function (x) { return x.severity === "RED"; }).length;
    var level = red > 0 ? "critical" : "warn";
    if (desc && desc.stale) level = "stale";
    var n = merged.length;
    return Object.assign({}, desc, {
      level: level,
      pill: "ALRT " + n,
      short: "ALRT " + n,
      redCount: red,
      orangeCount: merged.length - red,
      tsunamiCount: rows.length,
      tsunamiLine: td.line,
      tsunamiLevel: td.level,
      summary: (desc && desc.level !== "unavailable" ? desc.summary + " · " : "") + "+" + rows.length + " tsunami (NOAA Tsunami.gov)",
      alerts: merged,
    });
  }

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    var sig = ctl ? ctl.signal : undefined;
    var reqs = btn
      ? [fetchJson("/api/alerts", sig), fetchJson("/api/ca-alerts", sig), T ? fetchJson("/api/tsunami", sig) : Promise.resolve(null)]
      : [fetchJson("/api/alerts", sig), Promise.resolve(null), Promise.resolve(null)];
    inflight = Promise.all(reqs).then(function (pair) {
      if (timer) clearTimeout(timer);
      inflight = null;
      var data = pair[0];
      var caData = pair[1];
      caLast = caData;
      tsuLast = pair[2];
      window.EXO_TSUNAMI_DATA = pair[2] || window.EXO_TSUNAMI_DATA;
      window.EXO_ALERTS_DATA = data;
      window.EXO_CA_ALERTS_DATA = caData;
      var desc = A.describe(data, Date.now());
      last = mergeWithTsunami(mergeWithCa(desc, caData), tsuLast);
      last.raw = data;
      paint();
      return last;
    });
    return inflight;
  }

  function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* —— Globe points + Canada alert polygon outlines —— */
  function viewerReady() { return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.scene && window.EXOPACE_VIEWER.scene.primitives); }
  function ensureBags() {
    if (!viewerReady()) return false;
    var prims = window.EXOPACE_VIEWER.scene.primitives;
    if (!bag) bag = prims.add(new window.Cesium.PointPrimitiveCollection());
    if (!polyBag) polyBag = prims.add(new window.Cesium.PolylineCollection());
    return true;
  }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* continuous render mode */ }
  }
  function drawRing(ring, color) {
    if (!Array.isArray(ring) || ring.length < 2) return;
    var C = window.Cesium;
    var flat = [];
    for (var i = 0; i < ring.length; i++) {
      var p = ring[i];
      if (!Array.isArray(p) || p.length < 2) continue;
      flat.push(p[0], p[1]);
    }
    if (flat.length < 4) return;
    polyBag.add({
      positions: C.Cartesian3.fromDegreesArray(flat),
      width: 1.5,
      material: C.Material.fromType("Color", { color: color.withAlpha(0.75) }),
    });
  }
  function drawPoints() {
    if (!btn) return; /* Mission only */
    if (!layerOn || !last || (last.level === "unavailable" && !(last.alerts && last.alerts.length))) { clearPoints(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPoints(); }, 1000);
      return;
    }
    ensureBags();
    bag.removeAll();
    polyBag.removeAll();
    points = {};
    var C = window.Cesium;
    (last.alerts || []).forEach(function (al) {
      var col = C.Color.fromCssColorString(A.colorFor(al.severity));
      if (al.lat != null && al.lon != null) {
        var p = bag.add({
          id: "alrt:" + al.id,
          position: C.Cartesian3.fromDegrees(al.lon, al.lat, 0),
          pixelSize: al.severity === "RED" ? 8 : 7,
          color: col.withAlpha(0.92),
          outlineColor: C.Color.fromCssColorString("#07090b"),
          outlineWidth: 1.5,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        points[al.id] = p;
      }
      var g = al.geometry;
      if (g && g.type === "Polygon" && Array.isArray(g.coordinates) && g.coordinates[0]) {
        drawRing(g.coordinates[0], col);
      } else if (g && g.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
        g.coordinates.forEach(function (poly) { if (poly && poly[0]) drawRing(poly[0], col); });
      }
    });
    bag.show = true;
    polyBag.show = true;
    highlight(selectedId);
    requestRender();
  }
  function clearPoints() {
    if (bag) { bag.removeAll(); bag.show = false; }
    if (polyBag) { polyBag.removeAll(); polyBag.show = false; }
    points = {};
    requestRender();
  }
  function highlight(id) {
    var C = window.Cesium;
    Object.keys(points).forEach(function (k) {
      var p = points[k];
      if (!p) return;
      var on = k === id;
      p.outlineColor = on ? C.Color.fromCssColorString("#e6ebf0") : C.Color.fromCssColorString("#07090b");
      p.outlineWidth = on ? 3 : 1.5;
      p.pixelSize = on ? 12 : 8;
    });
  }
  function focus(al) {
    if (!al || al.lat == null || al.lon == null || !viewerReady()) return false;
    selectedId = al.id;
    if (!layerOn) setLayer(true);
    highlight(al.id);
    var v = window.EXOPACE_VIEWER;
    try { if (v.trackedEntity) v.trackedEntity = undefined; } catch (e) { /* ignore */ }
    v.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(al.lon, al.lat, 2500000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.6,
      complete: function () { window.EXO_ALERTS_LAST_FOCUS = { id: al.id, lat: al.lat, lon: al.lon }; },
    });
    window.EXO_ALERTS_TARGET = { id: al.id, lat: al.lat, lon: al.lon, title: al.title };
    requestRender();
    return true;
  }
  function setLayer(on) {
    layerOn = !!on;
    if (layerBtn) {
      layerBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      layerBtn.textContent = layerOn ? "HIDE ON GLOBE" : "SHOW ON GLOBE";
    }
    if (layerOn) drawPoints(); else clearPoints();
  }

  /* —— Mission button + panel —— */
  var btn = document.getElementById("exo-alrt");
  var panel = document.getElementById("exo-alrt-panel");
  var layerBtn = panel ? panel.querySelector(".exo-alrt-layer") : null;

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var full = el("span", "exo-alrt-full", last.pill);
    var shortL = el("span", "exo-alrt-short", last.short);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    btn.setAttribute("aria-label", last.pill + " · Active alerts: " + last.line + ". Show alerts list");
    btn.title = "GDACS Orange/Red, NWS Extreme/Severe, and Environment Canada alerts · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-alrt-sum"), last.summary);
    var tsuLine = panel.querySelector(".exo-alrt-tsu");
    if (tsuLine && last.tsunamiLine) {
      setText(tsuLine, last.tsunamiLine);
      tsuLine.setAttribute("data-level", last.tsunamiLevel || "quiet");
    }
    var counts = panel.querySelector(".exo-alrt-counts");
    if (counts) {
      counts.textContent = "";
      if (last.redCount > 0) {
        var rLi = el("li", "exo-alrt-stat");
        rLi.setAttribute("data-sev", "RED");
        var rDot = el("span", "exo-alrt-dot");
        rDot.setAttribute("aria-hidden", "true");
        rLi.appendChild(rDot);
        rLi.appendChild(el("span", null, last.redCount + " red/extreme/warning"));
        counts.appendChild(rLi);
      }
      if (last.orangeCount > 0) {
        var oLi = el("li", "exo-alrt-stat");
        oLi.setAttribute("data-sev", "ORANGE");
        var oDot = el("span", "exo-alrt-dot");
        oDot.setAttribute("aria-hidden", "true");
        oLi.appendChild(oDot);
        oLi.appendChild(el("span", null, last.orangeCount + " orange/severe/other"));
        counts.appendChild(oLi);
      }
      if (last.gdacsCount > 0 || last.nwsCount > 0 || last.ecccCount > 0 || last.tsunamiCount > 0) {
        var sLi = el("li", "exo-alrt-stat");
        var srcTxt = "GDACS " + (last.gdacsCount || 0) + " · NWS " + (last.nwsCount || 0) + (last.ecccCount > 0 ? " · ECCC " + last.ecccCount : "") + (last.tsunamiCount > 0 ? " · TSUNAMI " + last.tsunamiCount : "");
        sLi.appendChild(el("span", null, srcTxt));
        counts.appendChild(sLi);
      }
    }
    var list = panel.querySelector(".exo-alrt-list");
    if (!list) return;
    list.textContent = "";
    if (!last.alerts.length) {
      list.appendChild(el("li", "exo-alrt-empty", last.level === "unavailable" ? "No alert data right now. It retries every 5 minutes." : "No active Red/Orange GDACS, Extreme/Severe NWS, or Environment Canada alerts."));
      return;
    }
    var now = Date.now();
    last.alerts.slice(0, LIST_MAX).forEach(function (al) {
      var li = el("li", "exo-alrt-item");
      li.setAttribute("data-sev", al.severity);
      var hasPos = al.lat != null && al.lon != null;
      var body = hasPos ? el("button", "exo-alrt-go") : el("div", "exo-alrt-static");
      if (hasPos) {
        body.type = "button";
        body.setAttribute("data-id", al.id);
      }
      var badge = el("span", "exo-alrt-badge", al.source === "ECCC" ? "CA" : al.source === "TSUNAMI" ? al.badge : A.badgeFor(al));
      badge.setAttribute("aria-hidden", "true");
      var text = el("span", "exo-alrt-text");
      text.appendChild(el("span", "exo-alrt-title", al.title));
      var metaParts = [
        al.source + " · " + al.severityLabel,
        al.area || "",
        al.updated ? A.localTime(al.updated) + " (" + A.agoWords(al.updated, now) + ")" : "",
        hasPos ? "" : "Area alert",
      ].filter(Boolean);
      text.appendChild(el("span", "exo-alrt-meta", metaParts.join(" · ")));
      if (al.source === "ECCC" && al.alertTextEn) {
        text.appendChild(el("span", "exo-alrt-meta", al.alertTextEn));
      }
      body.appendChild(badge);
      body.appendChild(text);
      var link = el("a", "exo-alrt-link", al.source);
      link.href = al.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", al.source + " alert for " + al.title + " (opens in a new tab)");
      li.appendChild(body);
      li.appendChild(link);
      list.appendChild(li);
    });
    if (last.alerts.length > LIST_MAX) {
      list.appendChild(el("li", "exo-alrt-empty", "Showing first " + LIST_MAX + " of " + last.alerts.length + " active alerts (all plotted on globe)."));
    }
    if (selectedId) list.querySelectorAll(".exo-alrt-go").forEach(function (b) { b.classList.toggle("is-sel", b.getAttribute("data-id") === selectedId); });
  }

  function placePanel() {
    if (!panel || !btn) return;
    var pill = document.getElementById("exo-pill");
    var r = (pill || btn).getBoundingClientRect();
    panel.style.top = Math.round(r.bottom + 4) + "px";
    panel.style.maxHeight = Math.max(160, Math.round(window.innerHeight - r.bottom - 12)) + "px";
  }
  function closeOthers() {
    [["exo-swx-panel", "exo-swx"], ["exo-seis-panel", "exo-seis"], ["exo-conj-panel", "exo-conj"], ["exo-haz-panel", "exo-haz"], ["exo-mar-panel", "exo-mar"], ["exo-nav-panel", "exo-nav"], ["exo-lnch-panel", "exo-lnch"], ["exo-volc-panel", "exo-volc"]].forEach(function (pair) {
      var p = document.getElementById(pair[0]);
      if (p && !p.hidden) {
        p.hidden = true;
        var b = document.getElementById(pair[1]);
        if (b) b.setAttribute("aria-expanded", "false");
      }
    });
  }
  function openPanel(open) {
    if (!panel || !btn) return;
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      placePanel();
      closeOthers();
      if (!last) load();
    }
  }
  if (btn && panel) {
    btn.addEventListener("click", function () { openPanel(panel.hidden); });
    if (layerBtn) layerBtn.addEventListener("click", function () { setLayer(!layerOn); });
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-alrt-close")) { openPanel(false); btn.focus(); return; }
      var go = t.closest(".exo-alrt-go");
      if (go) {
        var id = go.getAttribute("data-id");
        var al = ((last && last.alerts) || []).filter(function (x) { return x.id === id; })[0];
        if (al) {
          focus(al);
          if (window.innerWidth <= 719) openPanel(false);
          panel.querySelectorAll(".exo-alrt-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
        }
      }
    });
    ["exo-swx", "exo-seis", "exo-conj", "exo-haz", "exo-mar", "exo-nav"].forEach(function (id) {
      var other = document.getElementById(id);
      if (other) other.addEventListener("click", function () { if (!panel.hidden) openPanel(false); });
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden) { openPanel(false); btn.focus(); }
    });
    document.addEventListener("pointerdown", function (e) {
      if (panel.hidden) return;
      if (panel.contains(e.target) || btn.contains(e.target)) return;
      openPanel(false);
    }, true);
    window.addEventListener("resize", function () { if (!panel.hidden) placePanel(); if (last) paintMission(); });
  }

  /* —— System row —— */
  var sys = document.getElementById("sys-alrt");
  function paintSystem() {
    if (!sys || !last) return;
    setText(sys, last.line);
    sys.setAttribute("data-level", last.level);
  }

  function paint() {
    paintMission();
    paintSystem();
    if (btn) drawPoints();
  }

  function start() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && last && last.raw) {
        last = mergeWithTsunami(mergeWithCa(A.describe(last.raw, Date.now()), caLast), tsuLast);
        last.raw = last.raw;
        paint();
      }
    });
  }
  if (sys) {
    var re = document.getElementById("sys-recheck");
    if (re) re.addEventListener("click", function () { load(); });
    start();
  } else if (btn) {
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1500); };
    if (document.readyState === "complete") idle(start, { timeout: 4000 });
    else window.addEventListener("load", function () { idle(start, { timeout: 4000 }); });
  }
  window.EXO_ALERTS_RELOAD = load;
})();
