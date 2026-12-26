/* Seismic wiring for /mission/ (status-strip toggle + quake list panel + globe markers) and /system/ (status row).
   Markup is in the HTML from first paint, so filling it in never shifts the layout. Fetch is deferred until idle.
   The globe layer is off until the toggle is pressed; markers use a separate CustomDataSource so the
   satellite lock and other layers are untouched. */
(function () {
  var S = window.EXO_SEISMIC;
  if (!S) return;
  var last = null;
  var inflight = null;
  var layerOn = false;
  var selectedId = null;
  var src = null;
  var entities = {};
  var tsu = null; /* last /api/tsunami payload, for honest tsunami-flag wording */
  var T = window.EXO_TSUNAMI || null;

  function activeTsunamiFor(ev) {
    if (!T || !tsu || !ev) return null;
    try { return T.matchEvent(tsu, ev, Date.now()); } catch (e) { return null; }
  }

  function load() {
    if (inflight) return inflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
    var sig = ctl ? ctl.signal : undefined;
    var tsuReq = T ? fetch("/api/tsunami", { cache: "no-store", signal: sig }).then(function (res) { return res.json(); }).catch(function () { return null; }) : Promise.resolve(null);
    inflight = Promise.all([fetch("/api/seismic", { cache: "no-store", signal: sig })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; }), tsuReq])
      .then(function (pair) { tsu = pair[1]; window.EXO_TSUNAMI_DATA = pair[1] || window.EXO_TSUNAMI_DATA; return pair[0]; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        inflight = null;
        last = S.describe(data, Date.now());
        last.raw = data;
        window.EXO_SEISMIC_DATA = data;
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

  /* —— Globe markers —— */
  function viewerReady() { return !!(window.EXOPACE_VIEWER && window.Cesium && window.EXOPACE_VIEWER.dataSources); }
  function colorFor(band) {
    var C = window.Cesium.Color;
    if (band === "tsunami") return C.fromCssColorString("#ff5a4f");
    if (band === "major") return C.fromCssColorString("#e5534b");
    return C.fromCssColorString("#e5a23c");
  }
  function sizeFor(mag) {
    var m = Math.max(4.5, Math.min(8.5, mag || 4.5));
    return Math.round(8 + (m - 4.5) * 4);
  }
  function ensureSource() {
    if (src || !viewerReady()) return src;
    src = new window.Cesium.CustomDataSource("exo-seismic");
    window.EXOPACE_VIEWER.dataSources.add(src);
    return src;
  }
  function drawMarkers() {
    if (!layerOn) { clearMarkers(); return; }
    if (!viewerReady()) {
      /* Globe still starting: try again shortly, but only while the layer is on. */
      setTimeout(function () { if (layerOn) drawMarkers(); }, 1000);
      return;
    }
    var s = ensureSource();
    s.entities.removeAll();
    entities = {};
    var events = (last && last.events) || [];
    events.forEach(function (ev) {
      var band = S.band(ev, !!activeTsunamiFor(ev));
      var col = colorFor(band);
      var ent = s.entities.add({
        id: "eq:" + ev.id,
        position: window.Cesium.Cartesian3.fromDegrees(ev.lon, ev.lat, 0),
        point: {
          pixelSize: sizeFor(ev.mag),
          color: col.withAlpha(0.85),
          outlineColor: window.Cesium.Color.fromCssColorString("#07090b"),
          outlineWidth: 1.5,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: S.fmtMag(ev.mag),
          font: "600 11px 'IBM Plex Mono', ui-monospace, monospace",
          fillColor: col,
          outlineColor: window.Cesium.Color.fromCssColorString("#07090b"),
          outlineWidth: 3,
          style: window.Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new window.Cesium.Cartesian2(0, -14),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          scaleByDistance: new window.Cesium.NearFarScalar(2.0e6, 1.0, 2.0e7, 0.7),
        },
      });
      entities[ev.id] = ent;
    });
    highlight(selectedId);
    wirePopup();
    try { window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* continuous render mode */ }
  }

  /* —— Globe card for a tapped quake marker (Cesium infoBox is off on Mission) —— */
  var popHandler = null;
  function popCard() {
    var c = document.getElementById("exo-seis-pop");
    if (c) return c;
    c = el("div", "exo-seis-pop");
    c.id = "exo-seis-pop";
    c.hidden = true;
    c.setAttribute("role", "status");
    document.body.appendChild(c);
    c.addEventListener("click", function (e) {
      if (e.target && e.target.closest && e.target.closest(".exo-seis-pop-close")) { c.hidden = true; }
    });
    return c;
  }
  function showPopup(ev) {
    var c = popCard();
    c.textContent = "";
    var head = el("div", "exo-seis-pop-head");
    head.appendChild(el("span", null, S.fmtMag(ev.mag) + " · " + ev.place));
    var close = el("button", "exo-seis-pop-close", "CLOSE");
    close.type = "button";
    close.setAttribute("aria-label", "Close earthquake details");
    head.appendChild(close);
    c.appendChild(head);
    c.appendChild(el("p", "exo-seis-pop-meta", S.depthWords(ev.depthKm) + " · " + S.localTime(ev.time) + " (" + S.agoWords(ev.time, Date.now()) + ")"));
    var act = activeTsunamiFor(ev);
    var impact = S.impactWords(ev);
    var tw = S.tsunamiWords(ev, act);
    if (impact.length || tw) {
      var line = el("p", "exo-seis-pop-meta");
      if (ev.pager) {
        var pb = el("span", "exo-seis-pager", "PAGER " + String(ev.pager).toUpperCase());
        pb.setAttribute("data-pager", ev.pager);
        line.appendChild(pb);
        line.appendChild(document.createTextNode(" "));
      }
      var rest = impact.filter(function (w) { return w.indexOf("PAGER") !== 0; });
      if (tw) rest.push(tw);
      line.appendChild(document.createTextNode(rest.join(" · ")));
      c.appendChild(line);
    }
    var a = el("a", "exo-seis-pop-link", "USGS event page");
    a.href = ev.url; a.target = "_blank"; a.rel = "noopener noreferrer";
    c.appendChild(a);
    c.hidden = false;
  }
  function wirePopup() {
    if (popHandler || !viewerReady() || !window.Cesium.ScreenSpaceEventHandler) return;
    popHandler = new window.Cesium.ScreenSpaceEventHandler(window.EXOPACE_VIEWER.scene.canvas);
    popHandler.setInputAction(function (click) {
      if (!layerOn) return;
      var hit = null;
      try { hit = window.EXOPACE_VIEWER.scene.pick(click.position); } catch (e) { hit = null; }
      var id = hit && hit.id && typeof hit.id.id === "string" ? hit.id.id : "";
      var c = document.getElementById("exo-seis-pop");
      if (id.indexOf("eq:") !== 0) { if (c) c.hidden = true; return; }
      var qid = id.slice(3);
      var ev = ((last && last.events) || []).filter(function (x) { return x.id === qid; })[0];
      if (ev) { selectedId = ev.id; highlight(ev.id); showPopup(ev); }
    }, window.Cesium.ScreenSpaceEventType.LEFT_CLICK);
  }
  function clearMarkers() {
    var pc = document.getElementById("exo-seis-pop");
    if (pc) pc.hidden = true;
    if (src) src.entities.removeAll();
    entities = {};
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* ignore */ }
  }
  function highlight(id) {
    Object.keys(entities).forEach(function (k) {
      var ent = entities[k];
      if (!ent || !ent.point) return;
      var on = k === id;
      ent.point.outlineColor = on ? window.Cesium.Color.fromCssColorString("#e6ebf0") : window.Cesium.Color.fromCssColorString("#07090b");
      ent.point.outlineWidth = on ? 3 : 1.5;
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
      destination: window.Cesium.Cartesian3.fromDegrees(ev.lon, ev.lat, 3500000),
      orientation: { heading: 0, pitch: window.Cesium.Math.toRadians(-90), roll: 0 },
      duration: 1.6,
    });
    return true;
  }
  function setLayer(on) {
    layerOn = !!on;
    if (btn) btn.setAttribute("aria-pressed", layerOn ? "true" : "false");
    if (layerBtn) {
      layerBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      layerBtn.textContent = layerOn ? "HIDE ON GLOBE" : "SHOW ON GLOBE";
    }
    if (layerOn) drawMarkers(); else clearMarkers();
  }

  /* —— Mission toggle + panel —— */
  var btn = document.getElementById("exo-seis");
  var panel = document.getElementById("exo-seis-panel");
  var layerBtn = panel ? panel.querySelector(".exo-seis-layer") : null;

  function paintMission() {
    if (!btn || !last) return;
    btn.textContent = "";
    var full = el("span", "exo-seis-full", last.pill);
    var shortL = el("span", "exo-seis-short", last.short);
    shortL.setAttribute("aria-hidden", "true");
    btn.appendChild(full);
    btn.appendChild(shortL);
    btn.setAttribute("data-level", last.level);
    /* Accessible name starts with both visible labels (full and short) so voice control matches (WCAG 2.5.3). */
    btn.setAttribute("aria-label", last.pill + " " + last.short + " · Seismic: " + last.line + ". Show earthquake list and globe layer");
    btn.title = "USGS M4.5+ earthquakes, past 24 h · " + last.line;
    if (!panel) return;
    setText(panel.querySelector(".exo-seis-sum"), last.summary);
    var tl = panel.querySelector(".exo-seis-tsu");
    if (tl && T) {
      var td = T.describe(tsu, Date.now());
      setText(tl, td.line);
      tl.setAttribute("data-level", td.level);
    }
    var list = panel.querySelector(".exo-seis-list");
    if (!list) return;
    list.textContent = "";
    if (!last.events.length) {
      list.appendChild(el("li", "exo-seis-empty", last.level === "unavailable" ? "No earthquake data right now. It retries every 5 minutes." : "Nothing M4.5+ reported in the past 24 hours."));
      return;
    }
    var now = Date.now();
    last.events.forEach(function (ev) {
      var li = el("li", "exo-seis-item");
      var tsuActive = activeTsunamiFor(ev);
      li.setAttribute("data-band", S.band(ev, !!tsuActive));
      if (ev.pager) li.setAttribute("data-pager", ev.pager);
      var go = el("button", "exo-seis-go");
      go.type = "button";
      go.setAttribute("data-id", ev.id);
      /* No aria-label: the visible badge, place, depth and time are the accessible name. */
      var badge = el("span", "exo-seis-mag", Number(ev.mag).toFixed(1));
      badge.setAttribute("aria-hidden", "true");
      var text = el("span", "exo-seis-text");
      text.appendChild(el("span", "exo-seis-place", ev.place));
      var meta = S.fmtMag(ev.mag) + " · " + S.depthWords(ev.depthKm) + " · " + S.localTime(ev.time) + " (" + S.agoWords(ev.time, now) + ")";
      text.appendChild(el("span", "exo-seis-meta", meta));
      var impact = S.impactWords(ev);
      var tsuWord = S.tsunamiWords(ev, tsuActive);
      if (impact.length || tsuWord) {
        var imp = el("span", "exo-seis-impact");
        if (ev.pager) {
          var pb = el("span", "exo-seis-pager", "PAGER " + String(ev.pager).toUpperCase());
          pb.setAttribute("data-pager", ev.pager);
          imp.appendChild(pb);
        }
        var rest = impact.filter(function (w) { return w.indexOf("PAGER") !== 0; });
        if (tsuWord) rest.push(tsuWord);
        if (rest.length) imp.appendChild(el("span", "exo-seis-impact-text", (ev.pager ? " " : "") + rest.join(" · ")));
        text.appendChild(imp);
      }
      go.appendChild(badge);
      go.appendChild(text);
      var link = el("a", "exo-seis-link", "USGS");
      link.href = ev.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "USGS event page for " + S.fmtMag(ev.mag) + " " + ev.place + " (opens in a new tab)");
      li.appendChild(go);
      li.appendChild(link);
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
  function openPanel(open) {
    if (!panel || !btn) return;
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      placePanel();
      var swx = document.getElementById("exo-swx-panel");
      if (swx && !swx.hidden) { swx.hidden = true; var sb = document.getElementById("exo-swx"); if (sb) sb.setAttribute("aria-expanded", "false"); }
      if (!last) load();
    }
  }
  if (btn && panel) {
    btn.addEventListener("click", function () {
      var open = panel.hidden;
      openPanel(open);
      setLayer(open);
    });
    if (layerBtn) layerBtn.addEventListener("click", function () { setLayer(!layerOn); });
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-seis-close")) { openPanel(false); btn.focus(); return; }
      var go = t.closest(".exo-seis-go");
      if (go) {
        var id = go.getAttribute("data-id");
        var ev = ((last && last.events) || []).filter(function (x) { return x.id === id; })[0];
        if (ev) {
          focus(ev);
          /* Narrow screens: the list covers the globe, so step aside after focusing (layer stays on). */
          if (window.innerWidth <= 719) openPanel(false);
          panel.querySelectorAll(".exo-seis-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
        }
      }
    });
    var swxBtn = document.getElementById("exo-swx");
    if (swxBtn) swxBtn.addEventListener("click", function () { if (!panel.hidden) openPanel(false); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden) { openPanel(false); btn.focus(); }
    });
    document.addEventListener("pointerdown", function (e) {
      if (panel.hidden) return;
      if (panel.contains(e.target) || btn.contains(e.target)) return;
      openPanel(false);
    }, true);
    window.addEventListener("resize", function () { if (!panel.hidden) placePanel(); });
  }

  /* —— System row —— */
  var sys = document.getElementById("sys-seis");
  function paintSystem() {
    if (!sys || !last) return;
    setText(sys, last.line);
    sys.setAttribute("data-level", last.level);
  }

  function paint() {
    paintMission();
    paintSystem();
    if (layerOn) drawMarkers();
  }

  function start() {
    load();
    setInterval(function () { if (!document.hidden) load(); }, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && last && last.raw) { last = Object.assign(S.describe(last.raw, Date.now()), { raw: last.raw }); paint(); }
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
  window.EXO_SEISMIC_RELOAD = load;
})();
