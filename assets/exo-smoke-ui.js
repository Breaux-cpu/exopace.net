/* NOAA HMS Wildfire Smoke & Satellite Fire Detections wiring for /mission/.
   SMK button + floating drawer + Cesium globe smoke polygons + PointPrimitiveCollection fire hotspots.
   Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle.
   Palette: Heavy/Extreme #EF4444, Medium/High #F97316, Moderate #E5A23C, Light/Unknown #94A3B8. */
(function () {
  var S = window.EXO_SMOKE;
  if (!S) return;
  var last = null;
  var inflight = null;
  var layerOn = false;
  var selectedId = null;
  var dataSource = null;

  var firesData = null;
  var firesInflight = null;
  var firesOn = false;
  var firePoints = null;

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

  function loadFires() {
    if (firesInflight) return firesInflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 14000) : null;
    firesInflight = fetch("/api/hms-fires", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        firesInflight = null;
        firesData = data;
        window.EXO_HMS_FIRES_DATA = data;
        renderFiresSummary();
        if (firesOn) drawFires();
        return data;
      });
    return firesInflight;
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

  function clearFires() {
    if (firePoints) {
      firePoints.removeAll();
      firePoints.show = false;
    }
    requestRender();
  }

  function fireColorHex(band) {
    if (band === "extreme") return "#EF4444";
    if (band === "high") return "#F97316";
    if (band === "moderate") return "#E5A23C";
    if (band === "low") return "#F59E0B";
    return "#94A3B8";
  }

  function drawFires() {
    if (!firesOn || !firesData || !Array.isArray(firesData.fires)) { clearFires(); return; }
    if (!viewerReady() || !window.EXOPACE_VIEWER.scene || !window.EXOPACE_VIEWER.scene.primitives) {
      setTimeout(function () { if (firesOn) drawFires(); }, 1000);
      return;
    }
    var C = window.Cesium;
    if (!firePoints) {
      firePoints = window.EXOPACE_VIEWER.scene.primitives.add(new C.PointPrimitiveCollection());
    }
    firePoints.removeAll();
    var colorMap = {
      extreme: C.Color.fromCssColorString("#EF4444"),
      high: C.Color.fromCssColorString("#F97316"),
      moderate: C.Color.fromCssColorString("#E5A23C"),
      low: C.Color.fromCssColorString("#F59E0B"),
      unknown: C.Color.fromCssColorString("#94A3B8"),
    };
    var outline = C.Color.fromCssColorString("#07090b").withAlpha(0.7);
    var list = firesData.fires;
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var col = colorMap[f.band] || colorMap.low;
      var sz = f.band === "extreme" ? 7 : (f.band === "high" ? 6 : 4);
      firePoints.add({
        position: C.Cartesian3.fromDegrees(f.lon, f.lat, 0),
        pixelSize: sz,
        color: col,
        outlineColor: outline,
        outlineWidth: 1,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    firePoints.show = true;
    requestRender();
  }

  function setLayer(on) {
    layerOn = !!on;
    var layerBtn = panel && panel.querySelector(".exo-smk-layer");
    if (layerBtn) {
      layerBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      layerBtn.textContent = layerOn ? "HIDE SMOKE" : "SHOW SMOKE";
    }
    if (layerOn) drawPolygons();
    else clearLayer();
  }

  function setFiresLayer(on) {
    firesOn = !!on;
    var fBtn = panel && panel.querySelector(".exo-smk-fires");
    if (fBtn) {
      fBtn.setAttribute("aria-pressed", firesOn ? "true" : "false");
      fBtn.textContent = firesOn ? "HIDE FIRES" : "SHOW FIRES";
    }
    if (firesOn) {
      if (!firesData) loadFires();
      else drawFires();
    } else {
      clearFires();
    }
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

  function focusFire(fi) {
    if (!fi || fi.lat == null || fi.lon == null || !viewerReady()) return false;
    if (!firesOn) setFiresLayer(true);
    var viewer = window.EXOPACE_VIEWER;
    try { if (viewer.trackedEntity) viewer.trackedEntity = undefined; } catch (e) { /* ignore */ }
    viewer.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(fi.lon, fi.lat, 450000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.5,
    });
    requestRender();
    return true;
  }

  var btn = document.getElementById("exo-smk");
  var panel = document.getElementById("exo-smk-panel");

  function ensureFireUi() {
    if (!panel) return;
    var tools = panel.querySelector(".exo-smk-tools");
    if (tools && !panel.querySelector(".exo-smk-fires")) {
      var fBtn = el("button", "exo-smk-layer exo-smk-fires", "SHOW FIRES");
      fBtn.type = "button";
      fBtn.setAttribute("aria-pressed", "false");
      fBtn.setAttribute("aria-label", "Toggle NOAA HMS fire hotspots on the 3D globe");
      var closeBtn = tools.querySelector(".exo-smk-close");
      if (closeBtn) tools.insertBefore(fBtn, closeBtn);
      else tools.appendChild(fBtn);
    }
    if (!panel.querySelector(".exo-smk-fire-sum")) {
      var list = panel.querySelector(".exo-smk-list");
      var fSum = el("p", "exo-smk-sum exo-smk-fire-sum", "Fire hotspots: tap SHOW FIRES or open to load NOAA HMS CONUS detections.");
      if (list && list.parentNode) list.parentNode.insertBefore(fSum, list);
    }
    if (!panel.querySelector(".exo-smk-attr")) {
      var attr = el("p", "exo-smk-meta exo-smk-attr", "Source: NOAA/NESDIS Hazard Mapping System (CC0)");
      attr.style.margin = "6px 0 0";
      panel.appendChild(attr);
    }
  }

  function renderFiresSummary() {
    if (!panel) return;
    ensureFireUi();
    var fSum = panel.querySelector(".exo-smk-fire-sum");
    var HF = window.EXO_HMS_FIRES;
    if (fSum && HF && typeof HF.summarize === "function") {
      setText(fSum, "Fires: " + HF.summarize(firesData).summary);
    }
    renderList();
  }

  function renderList() {
    if (!panel || !last) return;
    ensureFireUi();
    var list = panel.querySelector(".exo-smk-list");
    if (!list) return;
    list.textContent = "";
    var plumes = last.plumes || [];
    var B = window.EXO_BEARING;

    if (!plumes.length) {
      list.appendChild(el("li", "exo-smk-empty", last.level === "unavailable" ? "NOAA HMS wildfire smoke feed is unavailable." : "No active NOAA HMS smoke plumes detected."));
    } else {
      plumes.slice(0, 20).forEach(function (pl) {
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
    }

    var fires = firesData && Array.isArray(firesData.fires) ? firesData.fires : [];
    var HF = window.EXO_HMS_FIRES;
    if (fires.length) {
      fires.slice(0, 12).forEach(function (fi) {
        var li = el("li", "exo-smk-item");
        var go = el("button", "exo-smk-go exo-smk-fire-go");
        go.type = "button";
        go.setAttribute("data-fire-id", fi.id);
        var badge = el("span", "exo-smk-badge", fi.frp != null ? (fi.frp + " MW") : "FIRE");
        badge.style.background = fireColorHex(fi.band);
        var text = el("span", "exo-smk-text");
        var when = HF && HF.fmtYearDayTime ? HF.fmtYearDayTime(fi.yearDay, fi.time) : (fi.yearDay + " " + fi.time);
        text.appendChild(el("span", "exo-smk-name", fi.satellite + " · " + fi.method + " · " + when));
        var coord = fi.lat.toFixed(2) + "°, " + fi.lon.toFixed(2) + "°";
        var br = B && B.formatForObserver ? B.formatForObserver(fi.lat, fi.lon) : null;
        var metaParts = [coord, fi.frp != null ? ("FRP " + fi.frp + " MW") : "FRP unknown"];
        if (br) metaParts.push("BRG/RNG " + br.text);
        text.appendChild(el("span", "exo-smk-meta", metaParts.join(" · ")));
        go.appendChild(badge);
        go.appendChild(text);
        li.appendChild(go);
        list.appendChild(li);
      });
    }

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
    btn.setAttribute("aria-label", visibleText + " · NOAA HMS wildfire smoke and fires: " + last.summary + " Show smoke and fire detections");
    btn.title = "NOAA Hazard Mapping System wildfire smoke & fire detections · " + last.summary;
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
      ["exo-mar-panel", "exo-mar"],
      ["exo-nav-panel", "exo-nav"],
      ["exo-volc-panel", "exo-volc"],
      ["exo-fld-panel", "exo-fld"],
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
      ensureFireUi();
      placePanel();
      renderList();
      if (!firesData) loadFires();
    }
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function paint() {
    paintMission();
    drawPolygons();
  }

  if (btn && panel) {
    ensureFireUi();
    btn.addEventListener("click", function () {
      var opening = panel.hidden;
      openPanel(opening);
      if (opening && (!last || last.level === "unavailable")) load();
    });
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-smk-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-smk-fires")) { setFiresLayer(!firesOn); return; }
      if (t.closest(".exo-smk-layer")) { setLayer(!layerOn); return; }
      var fgo = t.closest(".exo-smk-fire-go");
      if (fgo && firesData && Array.isArray(firesData.fires)) {
        var fid = fgo.getAttribute("data-fire-id");
        var fi = firesData.fires.find(function (x) { return x.id === fid; });
        if (fi) focusFire(fi);
        return;
      }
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
  }

  function start() {
    load();
    setInterval(load, 1800000);
    setInterval(function () { if (firesData || firesOn) loadFires(); }, 900000);
  }
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(start, { timeout: 5500 });
  else setTimeout(start, 2400);

  window.EXO_SMOKE_UI = {
    load: load,
    loadFires: loadFires,
    setLayer: setLayer,
    setFiresLayer: setFiresLayer,
    focus: focus,
    focusFire: focusFire,
    openPanel: openPanel,
  };
})();
