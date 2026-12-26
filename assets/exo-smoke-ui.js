/* NOAA HMS Wildfire Smoke wiring for /mission/ (SMK button + floating drawer + Cesium globe polygons).
   Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle.
   Palette: Heavy #EF4444, Medium #F97316, Light #94A3B8. */
(function () {
  var S = window.EXO_SMOKE;
  if (!S) return;
  var last = null;
  var inflight = null;
  var layerOn = false; /* starts off to keep globe crisp; toggles on via drawer or layer button */
  var selectedId = null;
  var dataSource = null;

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    inflight = fetch("/api/smoke", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        window.EXO_SMOKE_DATA = data;
        last = S.describe(data, Date.now());
        last.raw = data;
        paint();
        return last;
      });
    return inflight;
  }

  function setText(node, text) { if (node && node.textContent !== text) node.textContent = text; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function viewerReady() { return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.dataSources); }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* ignore */ }
  }

  function ensureDataSource() {
    if (dataSource || !viewerReady()) return dataSource;
    dataSource = new window.Cesium.CustomDataSource("exo-smoke");
    window.EXOPACE_VIEWER.dataSources.add(dataSource);
    return dataSource;
  }

  function clearLayer() {
    if (dataSource) {
      dataSource.entities.removeAll();
      dataSource.show = false;
    }
    requestRender();
  }

  function drawPolygons() {
    if (!btn) return;
    if (!layerOn || !last || last.level === "unavailable") { clearLayer(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPolygons(); }, 1000);
      return;
    }
    var ds = ensureDataSource();
    if (!ds) return;
    ds.entities.removeAll();
    var C = window.Cesium;
    (last.plumes || []).forEach(function (pl) {
      var hex = S.colorHex(pl.density);
      var fillAlpha = pl.density === "Heavy" ? 0.34 : pl.density === "Medium" ? 0.24 : 0.16;
      var fillColor = C.Color.fromCssColorString(hex).withAlpha(fillAlpha);
      var lineColor = C.Color.fromCssColorString(hex).withAlpha(0.85);
      (pl.rings || []).forEach(function (ring, rIdx) {
        if (!Array.isArray(ring) || ring.length < 3) return;
        var flat = [];
        for (var i = 0; i < ring.length; i++) {
          flat.push(ring[i][0], ring[i][1]);
        }
        ds.entities.add({
          id: "smk:" + pl.id + ":" + rIdx,
          name: "HMS Smoke · " + pl.density + " (" + pl.satellite + ")",
          polygon: {
            hierarchy: C.Cartesian3.fromDegreesArray(flat),
            material: fillColor,
            outline: true,
            outlineColor: lineColor,
            outlineWidth: pl.id === selectedId ? 2 : 1,
            height: 0,
          },
        });
      });
    });
    ds.show = true;
    requestRender();
  }

  function setLayer(on) {
    layerOn = !!on;
    var layerBtn = panel && panel.querySelector(".exo-smk-layer");
    if (layerBtn) {
      layerBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      layerBtn.textContent = layerOn ? "HIDE ON GLOBE" : "SHOW ON GLOBE";
    }
    if (layerOn) drawPolygons();
    else clearLayer();
  }

  function focus(pl) {
    if (!pl || pl.lat == null || pl.lon == null || !viewerReady()) return false;
    selectedId = pl.id;
    if (!layerOn) setLayer(true);
    else drawPolygons();
    var viewer = window.EXOPACE_VIEWER;
    try { if (viewer.trackedEntity) viewer.trackedEntity = undefined; } catch (e) { /* ignore */ }
    viewer.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(pl.lon, pl.lat, 1800000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.5,
    });
    requestRender();
    return true;
  }

  var btn = document.getElementById("exo-smk");
  var panel = document.getElementById("exo-smk-panel");

  function renderList() {
    if (!panel || !last) return;
    var list = panel.querySelector(".exo-smk-list");
    if (!list) return;
    list.textContent = "";
    var plumes = last.plumes || [];
    if (!plumes.length) {
      list.appendChild(el("li", "exo-smk-empty", last.level === "unavailable" ? "NOAA HMS wildfire smoke feed is unavailable." : "No active NOAA HMS smoke plumes detected."));
      return;
    }
    var B = window.EXO_BEARING;
    plumes.slice(0, 30).forEach(function (pl) {
      var li = el("li", "exo-smk-item");
      var go = el("button", "exo-smk-go");
      go.type = "button";
      go.setAttribute("data-id", pl.id);
      go.setAttribute("data-density", pl.density);

      var badge = el("span", "exo-smk-badge", pl.density.toUpperCase());
      var text = el("span", "exo-smk-text");
      text.appendChild(el("span", "exo-smk-name", pl.satellite + " · " + S.fmtWindow(pl.startAt, pl.endAt)));
      var coord = pl.lat.toFixed(2) + "°, " + pl.lon.toFixed(2) + "°";
      var br = B && B.formatForObserver ? B.formatForObserver(pl.lat, pl.lon) : null;
      var metaParts = [coord];
      if (br) metaParts.push("BRG/RNG " + br.text);
      text.appendChild(el("span", "exo-smk-meta", metaParts.join(" · ")));

      go.appendChild(badge);
      go.appendChild(text);
      li.appendChild(go);
      list.appendChild(li);
    });
    if (selectedId) {
      list.querySelectorAll(".exo-smk-go").forEach(function (b) {
        b.classList.toggle("is-sel", b.getAttribute("data-id") === selectedId);
      });
    }
  }

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var narrow = window.innerWidth <= 719;
    var visibleText = narrow ? "SMK" : last.pill;
    var full = el("span", "exo-smk-full", last.pill);
    var shortL = el("span", "exo-smk-short", visibleText);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    btn.setAttribute("aria-label", visibleText + " · NOAA HMS wildfire smoke: " + last.summary + " Show smoke plumes");
    btn.title = "NOAA Hazard Mapping System wildfire smoke · " + last.summary;
    if (!panel) return;
    setText(panel.querySelector(".exo-smk-sum"), last.summary);
    renderList();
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
      ["exo-volc-panel", "exo-volc"],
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

  function paint() {
    paintMission();
    drawPolygons();
  }

  if (btn && panel) {
    btn.addEventListener("click", function () {
      var opening = panel.hidden;
      openPanel(opening);
      if (opening && (!last || last.level === "unavailable")) load();
    });
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-smk-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-smk-layer")) { setLayer(!layerOn); return; }
      var go = t.closest(".exo-smk-go");
      if (go && last) {
        var id = go.getAttribute("data-id");
        var pl = (last.plumes || []).find(function (x) { return x.id === id; });
        if (pl) {
          focus(pl);
          panel.querySelectorAll(".exo-smk-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
        }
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
      paintMission();
    });
    window.addEventListener("exo-cesium", function () { if (layerOn && last) drawPolygons(); });
    window.addEventListener("exo:observer-changed", function () { if (last) renderList(); });
  }

  function kick() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 30 * 60 * 1000);
  }
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(kick, { timeout: 3000 });
  } else {
    setTimeout(kick, 1900);
  }

  window.EXO_SMOKE_RELOAD = load;
  window.EXO_SMOKE_SET_LAYER = setLayer;
})();
