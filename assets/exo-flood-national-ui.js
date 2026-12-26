/* NOAA/NWS National Water Prediction Service (NWPS) National Flood-Gauge UI for /mission/.
   FLD button + floating drawer (Observed / Forecast tabs) + Cesium PointPrimitiveCollection.
   Works alongside the point-nearby /api/flood STATION readout.
   Palette: Major #EF4444, Moderate #F97316, Minor #E5A23C, Action #7EB6D4. */
(function () {
  var F = window.EXO_FLOOD_NATIONAL;
  if (!F) return;

  var data = null;
  var inflight = null;
  var layerOn = false;
  var mode = "observed";
  var points = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function setText(node, text) { if (node && node.textContent !== text) node.textContent = text; }
  function viewerReady() { return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.scene && window.EXOPACE_VIEWER.scene.primitives); }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* ignore */ }
  }

  var btn = document.getElementById("exo-fld");
  var panel = document.getElementById("exo-fld-panel");

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    inflight = fetch("/api/flood-national", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.json(); })
      .catch(function () { return null; })
      .then(function (res) {
        if (timer) clearTimeout(timer);
        inflight = null;
        data = res;
        window.EXO_FLOOD_NATIONAL_DATA = res;
        paint();
        return res;
      });
    return inflight;
  }

  function activeGauges() {
    if (!data) return [];
    return mode === "forecast"
      ? (Array.isArray(data.forecast) ? data.forecast : [])
      : (Array.isArray(data.observed) ? data.observed : []);
  }

  function clearLayer() {
    if (points) {
      points.removeAll();
      points.show = false;
    }
    requestRender();
  }

  function drawPoints() {
    if (!layerOn || !data || data.status === "unavailable") { clearLayer(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPoints(); }, 1000);
      return;
    }
    var C = window.Cesium;
    if (!points) {
      points = window.EXOPACE_VIEWER.scene.primitives.add(new C.PointPrimitiveCollection());
    }
    points.removeAll();
    var colorMap = {
      major: C.Color.fromCssColorString("#EF4444"),
      moderate: C.Color.fromCssColorString("#F97316"),
      minor: C.Color.fromCssColorString("#E5A23C"),
      action: C.Color.fromCssColorString("#7EB6D4"),
    };
    var outline = C.Color.fromCssColorString("#07090b").withAlpha(0.8);
    var list = activeGauges();
    for (var i = 0; i < list.length; i++) {
      var g = list[i];
      var col = colorMap[g.status] || colorMap.action;
      var sz = g.status === "major" ? 9 : (g.status === "moderate" ? 7 : (g.status === "minor" ? 6 : 5));
      points.add({
        position: C.Cartesian3.fromDegrees(g.lon, g.lat, 0),
        pixelSize: sz,
        color: col,
        outlineColor: outline,
        outlineWidth: 1,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    points.show = true;
    requestRender();
  }

  function setLayer(on) {
    layerOn = !!on;
    var lBtn = panel && panel.querySelector(".exo-fld-layer");
    if (lBtn) {
      lBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      lBtn.textContent = layerOn ? "HIDE ON GLOBE" : "SHOW ON GLOBE";
    }
    if (layerOn) drawPoints();
    else clearLayer();
  }

  function setMode(nextMode) {
    mode = nextMode === "forecast" ? "forecast" : "observed";
    if (panel) {
      panel.querySelectorAll(".exo-fld-tab").forEach(function (t) {
        var active = t.getAttribute("data-mode") === mode;
        t.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }
    renderList();
    if (layerOn) drawPoints();
  }

  function focus(g) {
    if (!g || g.lat == null || g.lon == null || !viewerReady()) return false;
    if (!layerOn) setLayer(true);
    var viewer = window.EXOPACE_VIEWER;
    try { if (viewer.trackedEntity) viewer.trackedEntity = undefined; } catch (e) { /* ignore */ }
    viewer.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(g.lon, g.lat, 350000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.5,
    });
    requestRender();
    return true;
  }

  function renderList() {
    if (!panel) return;
    var list = panel.querySelector(".exo-fld-list");
    if (!list) return;
    list.textContent = "";
    var items = activeGauges();
    if (!items.length) {
      list.appendChild(el("li", "exo-fld-empty", !data || data.status === "unavailable"
        ? "NOAA NWPS national flood status is unavailable."
        : ("No " + mode + " gauges at action stage or above.")));
      return;
    }
    var B = window.EXO_BEARING;
    items.slice(0, 35).forEach(function (g) {
      var li = el("li", "exo-fld-item");
      var go = el("button", "exo-fld-go");
      go.type = "button";
      go.setAttribute("data-id", g.id);
      go.setAttribute("data-status", g.status);

      var badge = el("span", "exo-fld-badge", g.status.toUpperCase());
      var text = el("span", "exo-fld-text");
      var title = g.location + (g.state ? (", " + g.state) : "") + (g.lid ? (" (" + g.lid + ")") : "");
      text.appendChild(el("span", "exo-fld-name", title));
      var parts = [];
      if (g.stage != null) parts.push(g.stage + " " + g.units);
      if (g.waterbody) parts.push(g.waterbody);
      if (g.time) parts.push(g.time);
      var br = B && B.formatForObserver ? B.formatForObserver(g.lat, g.lon) : null;
      if (br) parts.push("BRG/RNG " + br.text);
      text.appendChild(el("span", "exo-fld-meta", parts.join(" · ")));

      go.appendChild(badge);
      go.appendChild(text);
      li.appendChild(go);
      list.appendChild(li);
    });
  }

  function paint() {
    if (!btn) return;
    var sum = F.summarize(data);
    btn.textContent = "";
    var narrow = window.innerWidth <= 719;
    var visibleText = narrow ? sum.short : sum.pill;
    var full = el("span", "exo-fld-full", sum.pill);
    var shortL = el("span", "exo-fld-short", sum.short);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", sum.level);
    btn.setAttribute("aria-label", visibleText + " · NOAA NWPS national flood gauges: " + sum.summary + ". Show flood gauges");
    btn.title = "NOAA/NWS National Water Prediction Service · " + sum.summary;
    if (panel) {
      setText(panel.querySelector(".exo-fld-sum"), sum.summary);
      renderList();
    }
    if (layerOn) drawPoints();
  }

  function placePanel() {
    if (!panel || !btn) return;
    var pill = document.getElementById("exo-pill");
    var r = (pill || btn).getBoundingClientRect();
    panel.style.top = Math.round(r.bottom + 4) + "px";
    panel.style.maxHeight = Math.max(160, Math.round(window.innerHeight - r.bottom - 12)) + "px";
  }

  function closeOthers() {
    [
      ["exo-swx-panel", "exo-swx"],
      ["exo-seis-panel", "exo-seis"],
      ["exo-conj-panel", "exo-conj"],
      ["exo-haz-panel", "exo-haz"],
      ["exo-alrt-panel", "exo-alrt"],
      ["exo-lnch-panel", "exo-lnch"],
      ["exo-mar-panel", "exo-mar"],
      ["exo-nav-panel", "exo-nav"],
      ["exo-volc-panel", "exo-volc"],
      ["exo-smk-panel", "exo-smk"],
      ["exo-prp-panel", "exo-prp"],
      ["exo-nas-panel", "exo-nas"],
      ["exo-export-panel", "exo-pill-export"],
    ].forEach(function (pair) {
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
    if (open) {
      closeOthers();
      placePanel();
      renderList();
    }
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  if (btn && panel) {
    btn.addEventListener("click", function () {
      var opening = panel.hidden;
      openPanel(opening);
      if (opening && (!data || data.status === "unavailable")) load();
    });
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-fld-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-fld-layer")) { setLayer(!layerOn); return; }
      var tab = t.closest(".exo-fld-tab");
      if (tab) { setMode(tab.getAttribute("data-mode")); return; }
      var go = t.closest(".exo-fld-go");
      if (go) {
        var id = go.getAttribute("data-id");
        var hit = activeGauges().find(function (x) { return x.id === id; });
        if (hit) focus(hit);
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden) { openPanel(false); btn.focus(); }
    });
    document.addEventListener("click", function (e) {
      if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) openPanel(false);
    });
    window.addEventListener("resize", function () {
      if (!panel.hidden) placePanel();
      paint();
    });
  }

  function start() {
    load();
    setInterval(load, 600000);
  }
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(start, { timeout: 6000 });
  else setTimeout(start, 2600);

  window.EXO_FLOOD_NATIONAL_UI = {
    load: load,
    setLayer: setLayer,
    setMode: setMode,
    focus: focus,
    openPanel: openPanel,
    summaryText: function () { return F.summarize(data).summary; },
  };
})();
