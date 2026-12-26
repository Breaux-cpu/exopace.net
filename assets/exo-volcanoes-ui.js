/* USGS Elevated Volcanoes wiring for /mission/ (VOLC button + floating drawer + Cesium globe markers).
   Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle.
   Color codes: RED #EF4444, ORANGE #F97316, YELLOW #F59E0B, GREEN #22C55E (zero purple). */
(function () {
  var V = window.EXO_VOLCANOES;
  if (!V) return;
  var last = null;
  var inflight = null;
  var layerOn = true;
  var selectedId = null;
  var bag = null;
  var points = {};

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    inflight = fetch("/api/volcanoes", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        window.EXO_VOLCANOES_DATA = data;
        last = V.describe(data, Date.now());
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
    (last.volcanoes || []).forEach(function (v) {
      if (v.lat == null || v.lon == null) return;
      var p = b.add({
        id: "volc:" + v.vnum,
        position: C.Cartesian3.fromDegrees(v.lon, v.lat, 0),
        pixelSize: v.colorCode === "RED" ? 11 : v.colorCode === "ORANGE" ? 9 : 8,
        color: C.Color.fromCssColorString(V.colorHex(v.colorCode)).withAlpha(0.95),
        outlineColor: C.Color.fromCssColorString("#07090b"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      points[v.vnum] = p;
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
      p.pixelSize = on ? 14 : 9;
    });
  }
  function focus(v) {
    if (!v || v.lat == null || v.lon == null || !viewerReady()) return false;
    selectedId = v.vnum;
    if (!layerOn) setLayer(true);
    highlight(v.vnum);
    var viewer = window.EXOPACE_VIEWER;
    try { if (viewer.trackedEntity) viewer.trackedEntity = undefined; } catch (e) { /* ignore */ }
    viewer.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(v.lon, v.lat, 1200000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.6,
      complete: function () { window.EXO_VOLCANOES_LAST_FOCUS = { vnum: v.vnum, lat: v.lat, lon: v.lon }; },
    });
    window.EXO_VOLCANOES_TARGET = { id: v.vnum, lat: v.lat, lon: v.lon, title: v.name + " (" + v.colorCode + "/" + v.alertLevel + ")" };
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

  var btn = document.getElementById("exo-volc");
  var panel = document.getElementById("exo-volc-panel");
  var layerBtn = panel ? panel.querySelector(".exo-volc-layer") : null;

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var narrow = window.innerWidth <= 480;
    var visibleText = narrow ? "VOLC" : last.pill;
    var full = el("span", "exo-volc-full", last.pill);
    var shortL = el("span", "exo-volc-short", visibleText);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    btn.setAttribute("aria-label", visibleText + " · USGS elevated volcanoes: " + last.line + ". Show volcano list");
    btn.title = "USGS elevated US volcanoes · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-volc-sum"), last.summary);
    var list = panel.querySelector(".exo-volc-list");
    if (!list) return;
    list.textContent = "";
    if (!last.volcanoes.length) {
      list.appendChild(el("li", "exo-volc-empty", last.level === "unavailable"
        ? "No USGS volcano data right now. Retrying automatically."
        : "No elevated US volcanoes reported by USGS."));
      return;
    }
    last.volcanoes.forEach(function (v) {
      var li = el("li", "exo-volc-item");
      li.setAttribute("data-color", v.colorCode);
      var go = el("button", "exo-volc-go");
      go.type = "button";
      go.setAttribute("data-vnum", v.vnum);

      var badge = el("span", "exo-volc-badge", v.colorCode + " / " + v.alertLevel);
      var text = el("span", "exo-volc-text");
      text.appendChild(el("span", "exo-volc-name", v.name + " · " + v.region));
      var prevNote = (v.prevColorCode && v.prevColorCode !== "UNASSIGNED" && v.prevColorCode !== v.colorCode)
        ? "Prev: " + v.prevColorCode
        : "";
      var br = window.EXO_BEARING && window.EXO_BEARING.formatForObserver ? window.EXO_BEARING.formatForObserver(v.lat, v.lon) : null;
      var meta = [br ? "BRG/RNG " + br.text : "", prevNote, v.synopsis].filter(Boolean).join(" · ");
      if (meta) text.appendChild(el("span", "exo-volc-meta", meta));

      go.appendChild(badge);
      go.appendChild(text);

      var link = el("a", "exo-volc-link", "USGS");
      link.href = v.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "USGS notice for " + v.name + " (opens in a new tab)");

      li.appendChild(go);
      li.appendChild(link);
      list.appendChild(li);
    });
    if (selectedId) {
      list.querySelectorAll(".exo-volc-go").forEach(function (b) {
        b.classList.toggle("is-sel", b.getAttribute("data-vnum") === selectedId);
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
      ["exo-smk-panel", "exo-smk"],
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
      if (t.closest(".exo-volc-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-volc-layer")) { setLayer(!layerOn); return; }
      var go = t.closest(".exo-volc-go");
      if (go && last) {
        var vnum = go.getAttribute("data-vnum");
        var v = (last.volcanoes || []).find(function (x) { return x.vnum === vnum; });
        if (v) {
          focus(v);
          panel.querySelectorAll(".exo-volc-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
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
    setInterval(function () { if (!document.hidden) load(); }, 15 * 60 * 1000);
  }
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(kick, { timeout: 3000 });
  } else {
    setTimeout(kick, 1700);
  }

  window.EXO_VOLCANOES_RELOAD = load;
  window.EXO_VOLCANOES_SET_LAYER = setLayer;
})();
