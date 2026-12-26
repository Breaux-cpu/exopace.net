/* FAA NAS Airport Events UI & Cesium globe layer for /mission/.
   Depends on window.EXO_AIRPORTS (/assets/exo-airports.js). */
(function () {
  "use strict";
  var A = window.EXO_AIRPORTS;
  if (!A) return;

  var POLL_MS = 300000;
  var last = null;
  var layerOn = false;
  var bag = null;
  var points = {};
  var selectedId = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function setText(node, text) {
    if (node) node.textContent = String(text);
  }
  function viewerReady() {
    return !!(window.EXOPACE_VIEWER && window.EXOPACE_VIEWER.scene && window.Cesium);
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
    points = {};
    requestRender();
  }
  function highlight(id) {
    if (!viewerReady()) return;
    var C = window.Cesium;
    Object.keys(points).forEach(function (k) {
      var p = points[k];
      if (!p) return;
      var on = k === id;
      p.outlineColor = on ? C.Color.fromCssColorString("#e6ebf0") : C.Color.fromCssColorString("#07090b");
      p.outlineWidth = on ? 3 : 1.5;
      p.pixelSize = on ? 13 : 9;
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
    var drawnAirport = {};
    (last.events || []).forEach(function (ev) {
      if (ev.lat == null || ev.lon == null || drawnAirport[ev.airportId]) return;
      drawnAirport[ev.airportId] = true;
      var p = b.add({
        id: "nas:" + ev.id,
        position: C.Cartesian3.fromDegrees(ev.lon, ev.lat, 0),
        pixelSize: ev.severity >= 4 ? 11 : 9,
        color: C.Color.fromCssColorString(A.colorHex(ev.kind)).withAlpha(0.95),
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
  function focus(ev) {
    if (!ev || ev.lat == null || ev.lon == null || !viewerReady()) return false;
    selectedId = ev.id;
    if (!layerOn) setLayer(true);
    highlight(ev.id);
    var viewer = window.EXOPACE_VIEWER;
    try { if (viewer.trackedEntity) viewer.trackedEntity = undefined; } catch (e) { /* ignore */ }
    viewer.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(ev.lon, ev.lat, 900000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.5,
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
    if (layerOn) drawPoints(); else clearPoints();
  }

  var btn = document.getElementById("exo-nas");
  var panel = document.getElementById("exo-nas-panel");
  var layerBtn = panel ? panel.querySelector(".exo-nas-layer") : null;

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var narrow = window.innerWidth <= 719;
    var visibleText = narrow ? "NAS" : last.pill;
    var full = el("span", "exo-nas-full", last.pill);
    var shortL = el("span", "exo-nas-short", "NAS");
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    btn.setAttribute("aria-label", visibleText + " · FAA NAS airport events: " + last.line + ". Show airport ops");
    btn.title = "FAA NAS Airport Ops · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-nas-sum"), last.summary);
    var list = panel.querySelector(".exo-nas-list");
    if (!list) return;
    list.textContent = "";
    if (!last.events.length) {
      list.appendChild(el("li", "exo-nas-empty", last.level === "unavailable"
        ? "No FAA NAS airport event data right now. Retrying automatically."
        : "No active FAA NAS ground stops, delays, restrictions, or deicing events."));
      return;
    }
    last.events.slice(0, 40).forEach(function (ev) {
      var li = el("li", "exo-nas-item");
      var go = el("button", "exo-nas-go");
      go.type = "button";
      go.setAttribute("data-nas-id", ev.id);
      go.setAttribute("data-kind", ev.kind);

      var badge = el("span", "exo-nas-badge", ev.badge);
      var text = el("span", "exo-nas-text");
      var title = ev.airportId + (ev.airportName && ev.airportName !== ev.airportId ? " · " + ev.airportName : "");
      text.appendChild(el("span", "exo-nas-name", title));
      text.appendChild(el("span", "exo-nas-label", ev.label));
      var metaParts = [];
      if (ev.detail && ev.detail !== ev.label) metaParts.push(ev.detail);
      if (ev.endTime) metaParts.push("Ends " + ev.endTime);
      if (ev.config && ev.config.arrivalRate != null) {
        metaParts.push("AAR " + ev.config.arrivalRate + "/h");
      }
      if (metaParts.length) {
        text.appendChild(el("span", "exo-nas-meta", metaParts.join(" · ")));
      }

      go.appendChild(badge);
      go.appendChild(text);
      li.appendChild(go);
      list.appendChild(li);
    });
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

  function load() {
    return fetch("/api/airport-events", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        last = A.describe(j);
        paint();
      });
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
      if (t.closest(".exo-nas-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-nas-layer")) { setLayer(!layerOn); return; }
      var go = t.closest(".exo-nas-go");
      if (go && last) {
        var nid = go.getAttribute("data-nas-id");
        var ev = (last.events || []).find(function (x) { return x.id === nid; });
        if (ev) {
          focus(ev);
          panel.querySelectorAll(".exo-nas-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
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
    load();
    setInterval(function () { if (!document.hidden) load(); }, POLL_MS);
  }
})();
