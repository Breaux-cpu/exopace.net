/* Aurora wiring for /mission/ (Space Weather panel toggle + idle-deferred globe PointPrimitiveCollection)
   and /system/ (Aurora forecast status row).
   Markup is in the HTML from first paint, so filling it in never shifts layout. Fetch is deferred until idle
   so startup TBT stays unaffected. */
(function () {
  var A = window.EXO_AURORA;
  if (!A) return;
  var last = null;
  var inflight = null;
  var layerOn = true;
  var bag = null;

  var toggleBtn = document.getElementById("exo-aurora-toggle");
  var sumEl = document.getElementById("exo-aurora-sum");
  var sysEl = document.getElementById("sys-aurora");

  function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
    inflight = fetch("/api/aurora", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        last = A.describe(data, Date.now());
        last.raw = data;
        paint();
        return last;
      });
    return inflight;
  }

  /* —— Globe points —— */
  function viewerReady() {
    return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.scene && window.EXOPACE_VIEWER.scene.primitives);
  }
  function ensureBag() {
    if (bag || !viewerReady()) return bag;
    bag = window.EXOPACE_VIEWER.scene.primitives.add(new window.Cesium.PointPrimitiveCollection());
    return bag;
  }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* continuous render */ }
  }
  function clearPoints() {
    if (bag) { bag.removeAll(); bag.show = false; }
    requestRender();
  }
  function drawPoints() {
    if (!toggleBtn) return; /* Mission only */
    if (!layerOn || !last || last.level === "unavailable") { clearPoints(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPoints(); }, 1000);
      return;
    }
    var b = ensureBag();
    b.removeAll();
    var C = window.Cesium;
    (last.cells || []).forEach(function (cell) {
      var p = cell.p || 0;
      var size = p >= 50 ? 9 : (p >= 25 ? 7 : 5);
      var alpha = p >= 50 ? 0.72 : (p >= 25 ? 0.56 : 0.44);
      b.add({
        id: "aurora:" + cell.lat + "," + cell.lon,
        position: C.Cartesian3.fromDegrees(cell.lon, cell.lat, 110000),
        pixelSize: size,
        color: C.Color.fromCssColorString(A.colorFor(p)).withAlpha(alpha),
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
      toggleBtn.textContent = layerOn ? "AURORA ON" : "AURORA OFF";
    }
    if (layerOn) drawPoints(); else clearPoints();
    syncState();
  }

  function syncState() {
    window.EXO_AURORA_STATE = {
      layerOn: layerOn,
      level: last ? last.level : "loading",
      cellCount: last ? last.cellCount : 0,
      peakProbability: last ? last.peakProbability : 0,
      renderedCount: bag ? bag.length : 0,
    };
  }

  function paintMission() {
    if (!toggleBtn || !last) return;
    setText(sumEl, "AURORA · " + last.summary);
    toggleBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
    toggleBtn.textContent = layerOn ? "AURORA ON" : "AURORA OFF";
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
        last = Object.assign(A.describe(last.raw, Date.now()), { raw: last.raw });
        paint();
      }
    });
  }

  if (sysEl) {
    var re = document.getElementById("sys-recheck");
    if (re) re.addEventListener("click", function () { load(); });
    start();
  } else if (toggleBtn) {
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1800); };
    if (document.readyState === "complete") idle(start, { timeout: 4000 });
    else window.addEventListener("load", function () { idle(start, { timeout: 4000 }); });
  }

  window.EXO_AURORA_RELOAD = load;
  window.EXO_AURORA_SET_LAYER = setLayer;
  syncState();
})();
