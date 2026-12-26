/* Hazards wiring for /mission/ (HAZ button in the status strip + hazards panel + globe points) and /system/ (status row).
   Markup is in the HTML from first paint, so filling it in never shifts the layout. Fetch is deferred until idle.
   Globe markers are a lightweight Cesium PointPrimitiveCollection (no texture atlas, no labels), drawn only after
   the data arrives, so startup stays cheap. */
(function () {
  var H = window.EXO_HAZARDS;
  if (!H) return;
  var last = null;
  var inflight = null;
  var layerOn = true;
  var selectedId = null;
  var bag = null;
  var points = {};
  var LIST_MAX = 40;

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
    inflight = fetch("/api/hazards", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        last = H.describe(data, Date.now());
        last.raw = data;
        window.EXO_HAZARDS_DATA = data;
        paint();
        return last;
      });
    return inflight;
  }

  function setText(el, text) { if (el && el.textContent !== text) el.textContent = text; }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* —— Globe points —— */
  function viewerReady() { return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.scene && window.EXOPACE_VIEWER.scene.primitives); }
  function ensureBag() {
    if (bag || !viewerReady()) return bag;
    bag = window.EXOPACE_VIEWER.scene.primitives.add(new window.Cesium.PointPrimitiveCollection());
    return bag;
  }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* continuous render mode */ }
  }
  function drawPoints() {
    if (!btn) return; /* Mission only */
    if (!layerOn || !last || last.level === "unavailable") { clearPoints(); return; }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPoints(); }, 1000);
      return;
    }
    var b = ensureBag();
    b.removeAll();
    points = {};
    var C = window.Cesium;
    (last.events || []).forEach(function (ev) {
      var p = b.add({
        id: "haz:" + ev.id,
        position: C.Cartesian3.fromDegrees(ev.lon, ev.lat, 0),
        pixelSize: 7,
        color: C.Color.fromCssColorString(H.colorFor(ev.categoryId)).withAlpha(0.9),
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
      p.pixelSize = on ? 12 : 7;
    });
  }
  function focus(ev) {
    if (!ev || !viewerReady()) return false;
    selectedId = ev.id;
    if (!layerOn) setLayer(true);
    highlight(ev.id);
    var v = window.EXOPACE_VIEWER;
    try { if (v.trackedEntity) v.trackedEntity = undefined; } catch (e) { /* ignore */ }
    v.camera.flyTo({
      destination: window.Cesium.Cartesian3.fromDegrees(ev.lon, ev.lat, 2500000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.6,
      complete: function () { window.EXO_HAZARDS_LAST_FOCUS = { id: ev.id, lat: ev.lat, lon: ev.lon }; },
    });
    window.EXO_HAZARDS_TARGET = { id: ev.id, lat: ev.lat, lon: ev.lon, title: ev.title };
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

  /* —— Mission button + panel —— */
  var btn = document.getElementById("exo-haz");
  var panel = document.getElementById("exo-haz-panel");
  var layerBtn = panel ? panel.querySelector(".exo-haz-layer") : null;

  function catLabel(k, n) {
    var words = { wildfires: ["wildfire", "wildfires"], severeStorms: ["severe storm", "severe storms"], volcanoes: ["volcano", "volcanoes"], seaLakeIce: ["sea/lake ice", "sea/lake ice"], other: ["other", "other"] };
    var w = words[k] || [k, k];
    return n === 1 ? w[0] : w[1];
  }

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var full = el("span", "exo-haz-full", last.pill);
    /* Folded cover (<= 380 px): the count would push COPY off the strip, so the short label is just "HAZ". */
    var narrow = window.innerWidth <= 380;
    var shortText = narrow ? "HAZ" : last.short;
    var shortL = el("span", "exo-haz-short", shortText);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    /* Accessible name starts with the visible label so voice control matches (WCAG 2.5.3). */
    btn.setAttribute("aria-label", (narrow ? "HAZ" : last.pill) + " · Natural hazards: " + last.line + ". Show hazards list");
    btn.title = "NASA EONET open natural hazards · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-haz-sum"), last.summary);
    var cats = panel.querySelector(".exo-haz-cats");
    if (cats) {
      cats.textContent = "";
      H.ORDER.forEach(function (k) {
        var n = Number(last.categories && last.categories[k]) || 0;
        if (!n) return;
        var li = el("li", "exo-haz-cat");
        li.setAttribute("data-cat", k);
        var dot = el("span", "exo-haz-dot");
        dot.setAttribute("aria-hidden", "true");
        li.appendChild(dot);
        li.appendChild(el("span", null, n + " " + catLabel(k, n)));
        cats.appendChild(li);
      });
    }
    var list = panel.querySelector(".exo-haz-list");
    if (!list) return;
    list.textContent = "";
    if (!last.events.length) {
      list.appendChild(el("li", "exo-haz-empty", last.level === "unavailable" ? "No hazard data right now. It retries every 5 minutes." : "No open natural hazards reported by NASA EONET."));
      return;
    }
    var now = Date.now();
    last.events.slice(0, LIST_MAX).forEach(function (ev) {
      var li = el("li", "exo-haz-item");
      li.setAttribute("data-cat", H.keyFor(ev.categoryId));
      var go = el("button", "exo-haz-go");
      go.type = "button";
      go.setAttribute("data-id", ev.id);
      /* No aria-label: the visible badge, title and meta are the accessible name. */
      var badge = el("span", "exo-haz-badge", H.shortFor(ev.categoryId));
      badge.setAttribute("aria-hidden", "true");
      var text = el("span", "exo-haz-text");
      text.appendChild(el("span", "exo-haz-title", ev.title));
      var meta = [ev.categoryTitle, H.magWords(ev), ev.updated ? H.localTime(ev.updated) + " (" + H.agoWords(ev.updated, now) + ")" : ""].filter(Boolean).join(" · ");
      text.appendChild(el("span", "exo-haz-meta", meta));
      go.appendChild(badge);
      go.appendChild(text);
      var link = el("a", "exo-haz-link", "EONET");
      link.href = ev.sourceUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "EONET record for " + ev.title + " (opens in a new tab)");
      li.appendChild(go);
      li.appendChild(link);
      list.appendChild(li);
    });
    if (selectedId) list.querySelectorAll(".exo-haz-go").forEach(function (b) { b.classList.toggle("is-sel", b.getAttribute("data-id") === selectedId); });
  }

  function placePanel() {
    if (!panel || !btn) return;
    var pill = document.getElementById("exo-pill");
    var r = (pill || btn).getBoundingClientRect();
    panel.style.top = Math.round(r.bottom + 4) + "px";
    panel.style.maxHeight = Math.max(160, Math.round(window.innerHeight - r.bottom - 12)) + "px";
  }
  function closeOthers() {
    [["exo-swx-panel", "exo-swx"], ["exo-seis-panel", "exo-seis"], ["exo-conj-panel", "exo-conj"], ["exo-alrt-panel", "exo-alrt"], ["exo-lnch-panel", "exo-lnch"], ["exo-volc-panel", "exo-volc"]].forEach(function (pair) {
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
      if (t.closest(".exo-haz-close")) { openPanel(false); btn.focus(); return; }
      var go = t.closest(".exo-haz-go");
      if (go) {
        var id = go.getAttribute("data-id");
        var ev = ((last && last.events) || []).filter(function (x) { return x.id === id; })[0];
        if (ev) {
          focus(ev);
          /* Narrow screens: the list covers the globe, so step aside after focusing. */
          if (window.innerWidth <= 719) openPanel(false);
          panel.querySelectorAll(".exo-haz-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
        }
      }
    });
    ["exo-swx", "exo-seis", "exo-conj", "exo-alrt"].forEach(function (id) {
      var other = document.getElementById(id);
      if (other) other.addEventListener("click", function () { if (!panel.hidden) openPanel(false); });
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden) { openPanel(false); btn.focus(); }
    });
    document.addEventListener("pointerdown", function (e) {
      if (panel.hidden) return;
      if (panel.contains(e.target) || btn.contains(e.target)) return;
      openPanel(false);
    }, true);
    window.addEventListener("resize", function () { if (!panel.hidden) placePanel(); if (last) paintMission(); });
  }

  /* —— System row —— */
  var sys = document.getElementById("sys-haz");
  function paintSystem() {
    if (!sys || !last) return;
    setText(sys, last.line);
    sys.setAttribute("data-level", last.level);
  }

  function paint() {
    paintMission();
    paintSystem();
    if (btn) drawPoints();
  }

  function start() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && last && last.raw) { last = Object.assign(H.describe(last.raw, Date.now()), { raw: last.raw }); paint(); }
    });
  }
  if (sys) {
    var re = document.getElementById("sys-recheck");
    if (re) re.addEventListener("click", function () { load(); });
    start();
  } else if (btn) {
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1500); };
    if (document.readyState === "complete") idle(start, { timeout: 4000 });
    else window.addEventListener("load", function () { idle(start, { timeout: 4000 }); });
  }
  window.EXO_HAZARDS_RELOAD = load;
})();
