/* NOAA NWS Marine Warnings wiring for /mission/ (MAR button + floating drawer + Cesium globe markers).
   Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle.
   Palette: Severe #EF4444, Moderate/Gale #F97316, Minor/Small Craft #F59E0B, Statement #0EA5E9. */
(function () {
  var M = window.EXO_MARINE_WARNINGS;
  if (!M) return;
  var last = null;
  var inflight = null;
  var layerOn = false;
  var selectedId = null;
  var filterSev = "ALL";
  var bag = null;
  var points = {};
  var LIST_MAX = 80;

  var btn = document.getElementById("exo-mar");
  var panel = document.getElementById("exo-mar-panel");
  var sumEl = panel ? panel.querySelector(".exo-mar-sum") : null;
  var listEl = panel ? panel.querySelector(".exo-mar-list") : null;
  var layerBtn = panel ? panel.querySelector(".exo-mar-layer") : null;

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
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    inflight = fetch("/api/marine-warnings", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        window.EXO_MARINE_WARNINGS_DATA = data;
        last = M.describe(data, Date.now());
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

  function matchesFilter(w) {
    if (filterSev === "ALL") return true;
    if (filterSev === "SEVERE") return w.severity === "Extreme" || w.severity === "Severe";
    if (filterSev === "GALE") return w.severity === "Moderate";
    if (filterSev === "ADVISORY") return w.severity === "Minor" || w.severity === "Unknown";
    return true;
  }

  function clearPoints() {
    if (bag) { bag.removeAll(); bag.show = false; }
    points = {};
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
      p.pixelSize = on ? 13 : 8;
    });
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
    (last.warnings || []).forEach(function (w) {
      if (!matchesFilter(w) || w.lat == null || w.lon == null) return;
      var hex = M.severityColor(w.severity);
      var p = b.add({
        id: "mar:" + w.id,
        position: C.Cartesian3.fromDegrees(w.lon, w.lat, 0),
        pixelSize: w.severity === "Extreme" || w.severity === "Severe" ? 10 : w.severity === "Moderate" ? 8.5 : 7,
        color: C.Color.fromCssColorString(hex).withAlpha(0.92),
        outlineColor: C.Color.fromCssColorString("#07090b"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      points[w.id] = p;
    });
    b.show = true;
    highlight(selectedId);
    requestRender();
  }

  function setLayer(on) {
    layerOn = !!on;
    if (layerBtn) {
      layerBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      setText(layerBtn, layerOn ? "HIDE ON GLOBE" : "SHOW ON GLOBE");
    }
    drawPoints();
  }

  function focus(w) {
    if (!w || w.lat == null || w.lon == null || !viewerReady()) return false;
    selectedId = w.id;
    if (!layerOn) setLayer(true);
    highlight(w.id);
    try {
      window.EXOPACE_VIEWER.camera.flyTo({
        destination: window.Cesium.Cartesian3.fromDegrees(w.lon, w.lat, 1200000),
        duration: 1.1,
      });
      requestRender();
    } catch (e) { /* ignore */ }
    return true;
  }

  function fmtEnds(isoStr) {
    if (!isoStr) return "";
    var d = new Date(isoStr);
    if (!Number.isFinite(d.getTime())) return "";
    return "Ends " + d.toISOString().slice(5, 16).replace("T", " ") + "Z";
  }

  function paintMission() {
    if (!btn || !last) return;
    btn.setAttribute("data-level", last.level);
    var full = btn.querySelector(".exo-mar-full");
    var sh = btn.querySelector(".exo-mar-short");
    setText(full, last.buttonLabel);
    setText(sh, last.shortLabel);
    btn.setAttribute("aria-label", last.buttonLabel + " · " + last.summary + " Show marine warnings");
    if (sumEl) setText(sumEl, last.summary);
    if (!listEl) return;
    listEl.textContent = "";

    var filtered = (last.warnings || []).filter(matchesFilter);
    if (!filtered.length) {
      var emptyMsg = last.level === "unavailable"
        ? "No NWS marine warnings data right now. Retrying automatically."
        : (last.count === 0
          ? "No active NWS marine warnings or advisories."
          : "No active marine alerts match this severity filter.");
      listEl.appendChild(el("li", "exo-mar-empty", emptyMsg));
      return;
    }

    var shown = filtered.slice(0, LIST_MAX);
    shown.forEach(function (w) {
      var li = el("li", "exo-mar-item");
      li.setAttribute("data-sev", w.severity);
      var go = el("button", "exo-mar-go");
      go.type = "button";
      go.setAttribute("data-id", w.id);
      if (selectedId === w.id) go.classList.add("is-sel");

      var badgeText = w.severity === "Extreme" || w.severity === "Severe"
        ? "SEVERE"
        : (w.severity === "Moderate" ? "MODERATE" : (w.severity === "Minor" ? "MINOR" : "INFO"));
      var badge = el("span", "exo-mar-badge", badgeText);
      var text = el("span", "exo-mar-text");
      var titleStr = w.event + (w.isGreatLakes ? " · Great Lakes" : "");
      text.appendChild(el("span", "exo-mar-name", titleStr));

      var br = (w.lat != null && w.lon != null && window.EXO_BEARING && window.EXO_BEARING.formatForObserver)
        ? window.EXO_BEARING.formatForObserver(w.lat, w.lon)
        : null;
      var zonesLabel = w.zoneIds && w.zoneIds.length
        ? (w.zoneIds.slice(0, 3).join(", ") + (w.zoneIds.length > 3 ? " +" + (w.zoneIds.length - 3) : ""))
        : "No zone ID";
      var meta1 = [w.areaDesc || w.where, zonesLabel, fmtEnds(w.ends), br ? "BRG/RNG " + br.text : ""].filter(Boolean).join(" · ");
      if (meta1) text.appendChild(el("span", "exo-mar-meta", meta1));
      var detail = w.what || w.headline;
      if (detail && detail !== w.event) text.appendChild(el("span", "exo-mar-meta", detail));

      go.appendChild(badge);
      go.appendChild(text);

      var link = el("a", "exo-mar-link", "NWS");
      link.href = w.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "NWS marine alert for " + w.event + " (opens in a new tab)");

      li.appendChild(go);
      li.appendChild(link);
      listEl.appendChild(li);
    });

    if (filtered.length > LIST_MAX) {
      listEl.appendChild(el("li", "exo-mar-empty", "Showing first " + LIST_MAX + " of " + filtered.length + " matching marine alerts (all plotted on globe)."));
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
      if (t.closest(".exo-mar-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-mar-layer")) { setLayer(!layerOn); return; }
      var fbtn = t.closest(".exo-mar-flt");
      if (fbtn) {
        filterSev = fbtn.getAttribute("data-flt") || "ALL";
        panel.querySelectorAll(".exo-mar-flt").forEach(function (b) {
          b.setAttribute("aria-pressed", b === fbtn ? "true" : "false");
        });
        paint();
        return;
      }
      var go = t.closest(".exo-mar-go");
      if (go && last) {
        var id = go.getAttribute("data-id");
        var w = (last.warnings || []).find(function (x) { return x.id === id; });
        if (w) {
          focus(w);
          panel.querySelectorAll(".exo-mar-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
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
    });
    window.addEventListener("exo-cesium", function () { if (layerOn && last) drawPoints(); });
    window.addEventListener("exo:observer-changed", function () { if (last) paintMission(); });
  }

  function kick() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 5 * 60 * 1000);
  }
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(kick, { timeout: 3500 });
  } else {
    setTimeout(kick, 2100);
  }

  window.EXO_MARINE_WARNINGS_RELOAD = load;
  window.EXO_MARINE_WARNINGS_SET_LAYER = setLayer;
})();
