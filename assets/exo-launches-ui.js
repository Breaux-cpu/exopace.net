/* Orbital Launches wiring for /mission/ (LNCH button + floating drawer + Cesium globe pad markers)
   and /system/ (status row if present). Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle. */
(function () {
  var L = window.EXO_LAUNCHES;
  if (!L) return;
  var last = null;
  var inflight = null;
  var layerOn = true;
  var selectedId = null;
  var bag = null;
  var points = {};
  var cdTimer = null;

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    inflight = fetch("/api/launches", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        window.EXO_LAUNCHES_DATA = data;
        last = L.describe(data, Date.now());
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

  /* Globe pad markers */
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
    (last.launches || []).forEach(function (ev) {
      if (ev.lat == null || ev.lon == null) return;
      var p = b.add({
        id: "lnch:" + ev.id,
        position: C.Cartesian3.fromDegrees(ev.lon, ev.lat, 0),
        pixelSize: 8,
        color: C.Color.fromCssColorString(L.colorForStatus(ev.statusAbbrev)).withAlpha(0.92),
        outlineColor: C.Color.fromCssColorString("#07090b"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      points[ev.id] = p;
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
      p.pixelSize = on ? 13 : 8;
    });
  }
  function focus(ev) {
    if (!ev || ev.lat == null || ev.lon == null || !viewerReady()) return false;
    selectedId = ev.id;
    if (!layerOn) setLayer(true);
    highlight(ev.id);
    var v = window.EXOPACE_VIEWER;
    try { if (v.trackedEntity) v.trackedEntity = undefined; } catch (e) { /* ignore */ }
    v.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(ev.lon, ev.lat, 1800000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.6,
      complete: function () { window.EXO_LAUNCHES_LAST_FOCUS = { id: ev.id, lat: ev.lat, lon: ev.lon }; },
    });
    window.EXO_LAUNCHES_TARGET = { id: ev.id, lat: ev.lat, lon: ev.lon, title: ev.name };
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

  var btn = document.getElementById("exo-lnch");
  var panel = document.getElementById("exo-lnch-panel");
  var layerBtn = panel ? panel.querySelector(".exo-lnch-layer") : null;

  function renderList() {
    if (!panel || !last) return;
    var list = panel.querySelector(".exo-lnch-list");
    if (!list) return;
    list.textContent = "";
    if (!last.launches.length) {
      list.appendChild(el("li", "exo-lnch-empty", last.level === "unavailable"
        ? "No orbital launch data right now. Retrying automatically."
        : "No upcoming orbital launches reported."));
      return;
    }
    var now = Date.now();
    last.launches.forEach(function (ev) {
      var li = el("li", "exo-lnch-item");
      li.setAttribute("data-status", (ev.statusAbbrev || "TBD").toUpperCase());
      var go = el("button", "exo-lnch-go");
      go.type = "button";
      go.setAttribute("data-id", ev.id);

      var top = el("span", "exo-lnch-top");
      var badge = el("span", "exo-lnch-status", (ev.statusAbbrev || "TBD").toUpperCase());
      var cd = el("span", "exo-lnch-cd", L.formatCountdown(ev, now));
      top.appendChild(badge);
      top.appendChild(el("span", "exo-lnch-rocket", ev.rocket || ev.name));
      top.appendChild(cd);

      var metaParts = [ev.mission, ev.orbit ? ("Orbit: " + ev.orbit) : "", ev.provider, ev.padName, ev.location].filter(Boolean);
      var meta = el("span", "exo-lnch-meta", metaParts.join(" · "));

      go.appendChild(top);
      var br = window.EXO_BEARING && window.EXO_BEARING.formatForObserver ? window.EXO_BEARING.formatForObserver(ev.lat, ev.lon) : null;
      if (br) meta.textContent = (meta.textContent ? meta.textContent + " · " : "") + "BRG/RNG " + br.text;
      go.appendChild(meta);
      li.appendChild(go);
      list.appendChild(li);
    });
    if (selectedId) {
      list.querySelectorAll(".exo-lnch-go").forEach(function (b) {
        b.classList.toggle("is-sel", b.getAttribute("data-id") === selectedId);
      });
    }
  }

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var narrow = window.innerWidth <= 480;
    var visibleText = narrow ? "LNCH" : last.pill;
    var full = el("span", "exo-lnch-full", last.pill);
    var shortL = el("span", "exo-lnch-short", visibleText);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    btn.setAttribute("aria-label", visibleText + " · Orbital launches: " + last.line + ". Show launch list");
    btn.title = "Upcoming orbital launches (The Space Devs LL2) · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-lnch-sum"), last.summary);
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
      ["exo-volc-panel", "exo-volc"],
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
      renderList();
      if (!cdTimer) cdTimer = setInterval(renderList, 60000);
    } else if (cdTimer) {
      clearInterval(cdTimer);
      cdTimer = null;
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
      if (t.closest(".exo-lnch-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-lnch-layer")) { setLayer(!layerOn); return; }
      var go = t.closest(".exo-lnch-go");
      if (go && last) {
        var id = go.getAttribute("data-id");
        var ev = (last.launches || []).find(function (x) { return x.id === id; });
        if (ev) {
          focus(ev);
          panel.querySelectorAll(".exo-lnch-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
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
    window.addEventListener("exo:observer-changed", function () { if (last) renderList(); });
  }

  function kick() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 30 * 60 * 1000);
  }
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(kick, { timeout: 3000 });
  } else {
    setTimeout(kick, 1500);
  }

  window.EXO_LAUNCHES_RELOAD = load;
  window.EXO_LAUNCHES_SET_LAYER = setLayer;
})();
