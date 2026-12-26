/* NGA Maritime Broadcast Warnings wiring for /mission/ (NAV button + floating drawer + Cesium globe markers/areas).
   Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle.
   Palette: GNSS/AIS, SECURITY, MINES/USV #EF4444; ROCKET/SPACE #F59E0B; HAZARD #F97316; NAV_AID #7EB6D4. */
(function () {
  var NW = window.EXO_NAVWARN;
  if (!NW) return;
  var last = null;
  var inflight = null;
  var layerOn = false;
  var selectedId = null;
  var filterCat = "ALL";
  var pointBag = null;
  var lineBag = null;
  var points = {};
  var LIST_MAX = 80;

  var btn = document.getElementById("exo-nav");
  var panel = document.getElementById("exo-nav-panel");
  var sumEl = panel ? panel.querySelector(".exo-nav-sum") : null;
  var listEl = panel ? panel.querySelector(".exo-nav-list") : null;
  var layerBtn = panel ? panel.querySelector(".exo-nav-layer") : null;

  function setText(node, text) { if (node && node.textContent !== text) node.textContent = text; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : null;
    inflight = fetch("/api/navwarn", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        window.EXO_NAVWARN_DATA = data;
        last = NW.describe(data, Date.now());
        last.raw = data;
        paint();
        return last;
      });
    return inflight;
  }

  function viewerReady() {
    return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.scene && window.EXOPACE_VIEWER.scene.primitives);
  }
  function ensureBags() {
    if (!viewerReady()) return false;
    var prims = window.EXOPACE_VIEWER.scene.primitives;
    if (!pointBag) pointBag = prims.add(new window.Cesium.PointPrimitiveCollection());
    if (!lineBag) lineBag = prims.add(new window.Cesium.PolylineCollection());
    return true;
  }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* ignore */ }
  }

  function matchesFilter(w) {
    if (filterCat === "ALL") return true;
    return w.category === filterCat || (Array.isArray(w.categories) && w.categories.indexOf(filterCat) !== -1);
  }

  function clearGlobe() {
    if (pointBag) { pointBag.removeAll(); pointBag.show = false; }
    if (lineBag) { lineBag.removeAll(); lineBag.show = false; }
    points = {};
    requestRender();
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
    lineBag.add({
      positions: C.Cartesian3.fromDegreesArray(flat),
      width: 1.5,
      material: C.Material.fromType("Color", { color: color.withAlpha(0.72) }),
    });
  }

  function drawGlobe() {
    if (!btn) return;
    if (!layerOn || !last || last.level === "unavailable") { clearGlobe(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawGlobe(); }, 1000);
      return;
    }
    ensureBags();
    pointBag.removeAll();
    lineBag.removeAll();
    points = {};
    var C = window.Cesium;
    var shown = (last.warnings || []).filter(matchesFilter);
    shown.forEach(function (w) {
      if (w.lat == null || w.lon == null) return;
      var col = C.Color.fromCssColorString(NW.colorFor(w.category));
      var hi = w.category === "GNSS/AIS" || w.category === "SECURITY" || w.category === "MINES/USV" || w.category === "ROCKET/SPACE";
      var pt = pointBag.add({
        id: "nav:" + w.id,
        position: C.Cartesian3.fromDegrees(w.lon, w.lat, 0),
        pixelSize: hi ? 8 : 6,
        color: col.withAlpha(0.92),
        outlineColor: C.Color.fromCssColorString("#07090b"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      points[w.id] = pt;
      var g = w.geometry;
      if (g && g.type === "Polygon" && Array.isArray(g.coordinates) && g.coordinates[0]) {
        drawRing(g.coordinates[0], col);
      } else if (g && g.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
        g.coordinates.forEach(function (poly) { if (poly && poly[0]) drawRing(poly[0], col); });
      } else if (g && g.type === "LineString" && Array.isArray(g.coordinates)) {
        drawRing(g.coordinates, col);
      }
    });
    pointBag.show = true;
    lineBag.show = true;
    highlight(selectedId);
    requestRender();
  }

  function highlight(id) {
    var C = window.Cesium;
    if (!C) return;
    Object.keys(points).forEach(function (k) {
      var p = points[k];
      if (!p) return;
      var on = k === id;
      p.outlineColor = on ? C.Color.fromCssColorString("#e6ebf0") : C.Color.fromCssColorString("#07090b");
      p.outlineWidth = on ? 3 : 1.5;
      p.pixelSize = on ? 12 : 7;
    });
  }

  function focus(w) {
    if (!w || w.lat == null || w.lon == null || !viewerReady()) return false;
    selectedId = w.id;
    if (!layerOn) setLayer(true);
    highlight(w.id);
    var v = window.EXOPACE_VIEWER;
    try { if (v.trackedEntity) v.trackedEntity = undefined; } catch (e) { /* ignore */ }
    v.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(w.lon, w.lat, 2400000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.5,
      complete: function () { window.EXO_NAVWARN_LAST_FOCUS = { id: w.id, lat: w.lat, lon: w.lon }; },
    });
    requestRender();
    return true;
  }

  function setLayer(on) {
    layerOn = !!on;
    if (layerBtn) {
      layerBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      layerBtn.textContent = layerOn ? "HIDE ON GLOBE" : "SHOW ON GLOBE";
    }
    if (layerOn) drawGlobe(); else clearGlobe();
  }

  function fmtCancel(w) {
    if (w.cancelAt) {
      var d = new Date(w.cancelAt);
      if (Number.isFinite(d.getTime())) {
        return "Cancel " + d.toISOString().slice(0, 16).replace("T", " ") + "Z";
      }
    }
    if (w.untilFurtherNotice) return "Until further notice";
    return "";
  }

  function paint() {
    if (!btn || !last) return;
    btn.setAttribute("data-level", last.level);
    var full = btn.querySelector(".exo-nav-full");
    var sh = btn.querySelector(".exo-nav-short");
    setText(full, last.buttonLabel);
    setText(sh, last.shortLabel);
    btn.setAttribute("aria-label", last.buttonLabel + " · " + last.summary + ". Show NGA maritime warnings");
    btn.title = last.summary;
    if (sumEl) setText(sumEl, last.summary);
    if (!listEl) return;
    listEl.textContent = "";

    var filtered = (last.warnings || []).filter(matchesFilter);
    if (!filtered.length) {
      var emptyMsg = last.level === "unavailable"
        ? "No NGA maritime warnings data right now. Retrying automatically."
        : (last.count === 0
          ? "No active NGA maritime broadcast warnings."
          : "No active NGA warnings match this category filter.");
      listEl.appendChild(el("li", "exo-nav-empty", emptyMsg));
      return;
    }

    var shown = filtered.slice(0, LIST_MAX);
    shown.forEach(function (w) {
      var li = el("li", "exo-nav-item");
      li.setAttribute("data-cat", w.category);
      var hasPos = w.lat != null && w.lon != null;
      var body = hasPos ? el("button", "exo-nav-go") : el("div", "exo-nav-static");
      if (hasPos) {
        body.type = "button";
        body.setAttribute("data-id", w.id);
        if (selectedId === w.id) body.classList.add("is-sel");
      }
      var badge = el("span", "exo-nav-badge", w.category);
      badge.setAttribute("aria-hidden", "true");
      var text = el("span", "exo-nav-text");
      text.appendChild(el("span", "exo-nav-name", w.id + " · " + w.title));

      var br = (hasPos && window.EXO_BEARING && window.EXO_BEARING.formatForObserver)
        ? window.EXO_BEARING.formatForObserver(w.lat, w.lon)
        : null;
      var metaParts = [
        w.area,
        w.issued ? w.issued.slice(0, 16).replace("T", " ") + "Z" : "",
        fmtCancel(w),
        br ? "BRG/RNG " + br.text : (hasPos ? "" : "List-only notice"),
      ].filter(Boolean);
      if (metaParts.length) text.appendChild(el("span", "exo-nav-meta", metaParts.join(" · ")));

      body.appendChild(badge);
      body.appendChild(text);
      li.appendChild(body);
      listEl.appendChild(li);
    });

    if (filtered.length > LIST_MAX) {
      listEl.appendChild(el("li", "exo-nav-empty", "Showing first " + LIST_MAX + " of " + filtered.length + " matching warnings (all plotted on globe)."));
    }
    if (layerOn) drawGlobe();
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
      ["exo-mar-panel", "exo-mar"],
      ["exo-lnch-panel", "exo-lnch"],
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
      if (t.closest(".exo-nav-close")) { openPanel(false); btn.focus(); return; }
      var flt = t.closest(".exo-nav-flt");
      if (flt) {
        filterCat = flt.getAttribute("data-flt") || "ALL";
        panel.querySelectorAll(".exo-nav-flt").forEach(function (b) {
          b.setAttribute("aria-pressed", b === flt ? "true" : "false");
        });
        paint();
        return;
      }
      var go = t.closest(".exo-nav-go");
      if (go) {
        var id = go.getAttribute("data-id");
        var w = ((last && last.warnings) || []).filter(function (x) { return x.id === id; })[0];
        if (w) {
          focus(w);
          if (window.innerWidth <= 719) openPanel(false);
          panel.querySelectorAll(".exo-nav-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
        }
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden) { openPanel(false); btn.focus(); }
    });
    document.addEventListener("pointerdown", function (e) {
      if (panel.hidden) return;
      if (panel.contains(e.target) || btn.contains(e.target)) return;
      openPanel(false);
    }, true);
    window.addEventListener("resize", function () { if (!panel.hidden) placePanel(); });

    var start = function () {
      load();
      setInterval(function () { if (!document.hidden) load(); }, 30 * 60 * 1000);
    };
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1900); };
    if (document.readyState === "complete") idle(start, { timeout: 4500 });
    else window.addEventListener("load", function () { idle(start, { timeout: 4500 }); });
  }
  window.EXO_NAVWARN_RELOAD = load;
})();
