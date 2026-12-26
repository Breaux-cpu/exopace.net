/* AviationWeather PIREPs / Urgent PIREPs wiring for /mission/ (PRP button + floating drawer + Cesium globe markers).
   Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle.
   Palette: UUA #EF4444, UA #F59E0B. */
(function () {
  var P = window.EXO_PIREPS;
  if (!P) return;
  var last = null;
  var inflight = null;
  var layerOn = false;
  var selectedId = null;
  var bag = null;
  var points = {};

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    inflight = fetch("/api/pireps", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        window.EXO_PIREPS_DATA = data;
        last = P.describe(data);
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

  function viewerReady() { return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.scene && window.EXOPACE_VIEWER.scene.primitives); }
  function ensureBag() {
    if (bag || !viewerReady()) return bag;
    bag = window.EXOPACE_VIEWER.scene.primitives.add(new window.Cesium.PointPrimitiveCollection());
    return bag;
  }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* ignore */ }
  }
  function drawPoints() {
    if (!btn) return;
    if (!layerOn || !last || last.level === "unavailable") { clearPoints(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPoints(); }, 1000);
      return;
    }
    var b = ensureBag();
    b.removeAll();
    points = {};
    var C = window.Cesium;
    (last.reports || []).forEach(function (r) {
      if (r.lat == null || r.lon == null) return;
      var p = b.add({
        id: "pirep:" + r.id,
        position: C.Cartesian3.fromDegrees(r.lon, r.lat, 0),
        pixelSize: r.urgent ? 10 : 7,
        color: C.Color.fromCssColorString(P.colorHex(r.code)).withAlpha(0.95),
        outlineColor: C.Color.fromCssColorString("#07090b"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      points[r.id] = p;
    });
    b.show = true;
    highlight(selectedId);
    requestRender();
  }
  function clearPoints() {
    if (bag) { bag.removeAll(); bag.show = false; }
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
      p.pixelSize = on ? 13 : (k.indexOf("UUA-") === 0 ? 10 : 7);
    });
  }
  function focus(r) {
    if (!r || r.lat == null || r.lon == null || !viewerReady()) return false;
    selectedId = r.id;
    if (!layerOn) setLayer(true);
    highlight(r.id);
    var viewer = window.EXOPACE_VIEWER;
    try { if (viewer.trackedEntity) viewer.trackedEntity = undefined; } catch (e) { /* ignore */ }
    viewer.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(r.lon, r.lat, 1200000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.6,
      complete: function () { window.EXO_PIREPS_LAST_FOCUS = { id: r.id, lat: r.lat, lon: r.lon }; },
    });
    window.EXO_PIREPS_TARGET = { id: r.id, lat: r.lat, lon: r.lon, title: r.code + " · " + r.hazard };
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

  var btn = document.getElementById("exo-prp");
  var panel = document.getElementById("exo-prp-panel");
  var layerBtn = panel ? panel.querySelector(".exo-prp-layer") : null;

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var narrow = window.innerWidth <= 719;
    var visibleText = narrow ? "PRP" : last.pill;
    var full = el("span", "exo-prp-full", last.pill);
    var shortL = el("span", "exo-prp-short", "PRP");
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    btn.setAttribute("aria-label", visibleText + " · AviationWeather PIREPs: " + last.line + ". Show pilot reports");
    btn.title = "AviationWeather PIREPs · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-prp-sum"), last.summary);
    var list = panel.querySelector(".exo-prp-list");
    if (!list) return;
    list.textContent = "";
    if (!last.reports.length) {
      list.appendChild(el("li", "exo-prp-empty", last.level === "unavailable"
        ? "No AviationWeather PIREP data right now. Retrying automatically."
        : "No active pilot reports in AviationWeather cache."));
      return;
    }
    last.reports.slice(0, 40).forEach(function (r) {
      var li = el("li", "exo-prp-item");
      var go = el("button", "exo-prp-go");
      go.type = "button";
      go.setAttribute("data-prp-id", r.id);
      go.setAttribute("data-code", r.code);

      var badge = el("span", "exo-prp-badge", r.code);
      var text = el("span", "exo-prp-text");
      var title = [r.station || "AWC", r.altitudeLabel, r.aircraft, r.hazard].filter(Boolean).join(" · ");
      text.appendChild(el("span", "exo-prp-name", title));
      var br = window.EXO_BEARING && window.EXO_BEARING.formatForObserver ? window.EXO_BEARING.formatForObserver(r.lat, r.lon) : null;
      var meta = [br ? "BRG/RNG " + br.text : "", r.raw].filter(Boolean).join(" · ");
      if (meta) text.appendChild(el("span", "exo-prp-meta", meta));

      go.appendChild(badge);
      go.appendChild(text);
      li.appendChild(go);
      list.appendChild(li);
    });
    if (selectedId) {
      list.querySelectorAll(".exo-prp-go").forEach(function (b) {
        b.classList.toggle("is-sel", b.getAttribute("data-prp-id") === selectedId);
      });
    }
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
      ["exo-smk-panel", "exo-smk"],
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
    }
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function paint() {
    paintMission();
    drawPoints();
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
      if (t.closest(".exo-prp-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-prp-layer")) { setLayer(!layerOn); return; }
      var go = t.closest(".exo-prp-go");
      if (go && last) {
        var pid = go.getAttribute("data-prp-id");
        var r = (last.reports || []).find(function (x) { return x.id === pid; });
        if (r) {
          focus(r);
          panel.querySelectorAll(".exo-prp-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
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
    window.addEventListener("exo-cesium", function () { if (layerOn && last) drawPoints(); });
    window.addEventListener("exo:observer-changed", function () { if (last) paintMission(); });
  }

  function kick() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 10 * 60 * 1000);
  }
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(kick, { timeout: 3200 });
  } else {
    setTimeout(kick, 1900);
  }
})();
