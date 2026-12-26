// D-RAP HF radio absorption wiring for /mission/ (Space Weather panel readout + optional idle-deferred
// globe PointPrimitiveCollection toggle when active cells >= 5 MHz exist) and /system/ (HF radio absorption row).
// Markup is in the HTML from first paint so filling it in never shifts layout.
(function () {
  var D = window.EXO_DRAP;
  if (!D) return;
  var last = null;
  var inflight = null;
  var layerOn = false;
  var bag = null;

  var sumEl = document.getElementById("exo-drap-sum");
  var toggleBtn = document.getElementById("exo-drap-toggle");
  var sysEl = document.getElementById("sys-drap");

  function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
    inflight = fetch("/api/hf-blackout", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        last = D.describe(data, Date.now());
        last.raw = data;
        paint();
        return last;
      });
    return inflight;
  }

  function viewerReady() {
    return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.scene && window.EXOPACE_VIEWER.scene.primitives);
  }
  function ensureBag() {
    if (bag || !viewerReady()) return bag;
    bag = window.EXOPACE_VIEWER.scene.primitives.add(new window.Cesium.PointPrimitiveCollection());
    return bag;
  }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* ignore */ }
  }
  function clearPoints() {
    if (bag) { bag.removeAll(); bag.show = false; }
    requestRender();
  }
  function drawPoints() {
    if (!sumEl) return;
    var cells = (last && Array.isArray(last.cells)) ? last.cells : [];
    if (!layerOn || !last || last.level === "unavailable" || cells.length === 0) { clearPoints(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPoints(); }, 1000);
      return;
    }
    var b = ensureBag();
    b.removeAll();
    var C = window.Cesium;
    cells.forEach(function (cell) {
      var mhz = cell.mhz || 0;
      var size = mhz >= 25 ? 10 : (mhz >= 15 ? 8 : 6);
      var alpha = mhz >= 25 ? 0.78 : (mhz >= 15 ? 0.64 : 0.5);
      b.add({
        id: "drap:" + cell.lat + "," + cell.lon,
        position: C.Cartesian3.fromDegrees(cell.lon, cell.lat, 75000),
        pixelSize: size,
        color: C.Color.fromCssColorString(D.colorFor(mhz)).withAlpha(alpha),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    });
    b.show = true;
    requestRender();
  }

  function setLayer(on) {
    layerOn = !!on;
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      toggleBtn.textContent = layerOn ? "HF LAYER ON" : "HF LAYER OFF";
    }
    if (layerOn) drawPoints(); else clearPoints();
    syncState();
  }

  function syncState() {
    window.EXO_DRAP_STATE = {
      layerOn: layerOn,
      level: last ? last.level : "loading",
      bandStatus: last ? last.bandStatus : "LOADING",
      peakMhz: last ? last.peakMhz : 0,
      affectedCellCount: last ? last.affectedCellCount : 0,
      renderedCount: bag ? bag.length : 0,
    };
  }

  function paintMission() {
    if (!sumEl || !last) return;
    setText(sumEl, "HF D-RAP: " + last.summary);
    sumEl.setAttribute("data-level", last.level);
    if (toggleBtn) {
      var hasActive = last.affectedCellCount > 0 && last.level !== "unavailable";
      toggleBtn.hidden = !hasActive;
      if (!hasActive && layerOn) layerOn = false;
      toggleBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      toggleBtn.textContent = layerOn ? "HF LAYER ON" : "HF LAYER OFF";
    }
    drawPoints();
    syncState();
  }

  function paintSystem() {
    if (!sysEl || !last) return;
    setText(sysEl, last.line);
    sysEl.setAttribute("data-level", last.level);
  }

  function paint() { paintMission(); paintSystem(); }

  if (toggleBtn) {
    toggleBtn.addEventListener("click", function () { setLayer(!layerOn); });
  }

  function start() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && last && last.raw) {
        last = Object.assign(D.describe(last.raw, Date.now()), { raw: last.raw });
        paint();
      }
    });
  }

  if (sysEl) {
    var re = document.getElementById("sys-recheck");
    if (re) re.addEventListener("click", function () { load(); });
    start();
  } else if (sumEl) {
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1900); };
    if (document.readyState === "complete") idle(start, { timeout: 4200 });
    else window.addEventListener("load", function () { idle(start, { timeout: 4200 }); });
  }

  window.EXO_DRAP_RELOAD = load;
  window.EXO_DRAP_SET_LAYER = setLayer;
  syncState();
})();
