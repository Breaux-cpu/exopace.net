/* AIRSPACE on the Mission globe: FAA temporary flight restrictions (TFRs), US NOAA SIGMETs/AIRMETs,
   and International SIGMETs (including Volcanic Ash) as outlined areas. Loaded only when AIRSPACE is turned on.
   Data: /api/weather/airspace (5 min) and on-demand /api/tfr-detail?notam=<id> (30 min). */
(function () {
  "use strict";
  var API = "/api/weather/airspace";
  var TFR_DETAIL_API = "/api/tfr-detail?notam=";
  var COLOR = {
    TFR: "#ff4f4f",
    SIGMET: "#ffb84d",
    AIRMET: "#ffe08a",
    ISIGMET: "#ff9f43",
    VA: "#ff5c33",
  };
  var HAZ = {
    CONVECTIVE: "thunderstorms",
    TURB: "turbulence",
    ICE: "icing",
    IFR: "low clouds or poor visibility",
    "MTN OBSCN": "mountains hidden in cloud",
    ASH: "volcanic ash",
    VA: "volcanic ash",
    TS: "thunderstorms",
    MTW: "mountain wave",
    LLWS: "low-level wind shear",
  };
  var on = false, src = null, handler = null, viewer = null, timer = 0, token = 0, detailToken = 0;
  var items = new Map();
  var detailCache = new Map();
  var textOnlyList = [];
  var textOnlyOpen = false;

  function status(text) {
    var n = document.getElementById("exo-airsp-status");
    if (n) n.textContent = text;
  }
  function card() {
    var c = document.getElementById("exo-airsp");
    if (c) return c;
    c = document.createElement("div");
    c.id = "exo-airsp";
    c.hidden = true;
    c.setAttribute("role", "dialog");
    c.setAttribute("aria-label", "Airspace details");
    var host = document.getElementById("exo-storm");
    (host && host.parentNode ? host.parentNode : document.body).appendChild(c);
    return c;
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; });
  }
  function when(sec) {
    if (!sec) return "";
    try { return new Date(sec * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }); } catch (e) { return ""; }
  }
  function feet(n) { return n == null ? null : n === 0 ? "the surface" : Number(n).toLocaleString() + " ft"; }
  function hazardText(h) { return HAZ[h] || (h ? h.toLowerCase() : "a weather hazard"); }

  function renderTfrDetailBlock(d) {
    if (!d) return "<p class=\"exo-avwx-src\">Loading FAA NOTAM altitudes and effective times…</p>";
    if (d.status !== "live" && d.status !== "stale") {
      return "<p class=\"exo-avwx-src\">FAA NOTAM detail unavailable right now. Open the official FAA link below.</p>";
    }
    var rows = [];
    var badges = [];
    if (d.upcoming) badges.push('<span class="exo-tfr-badge">UPCOMING</span>');
    if (d.untilFurtherNotice) badges.push('<span class="exo-tfr-badge">UNTIL FURTHER NOTICE</span>');
    if (d.status === "stale") badges.push('<span class="exo-tfr-badge">CACHED</span>');
    if (badges.length) rows.push('<p class="exo-tfr-badges">' + badges.join(" ") + "</p>");

    var eff = d.effective && d.effective.label ? d.effective.label : "Active per NOTAM";
    var exp = d.expire && d.expire.label ? d.expire.label : "Until further notice";
    rows.push("<p><b>Effective:</b> " + esc(eff) + "<br><b>Expires:</b> " + esc(exp) + "</p>");

    if (Array.isArray(d.areas) && d.areas.length === 1 && d.areas[0].altitudeLabel) {
      rows.push("<p><b>Altitude:</b> " + esc(d.areas[0].altitudeLabel) + "</p>");
    } else if (Array.isArray(d.areas) && d.areas.length > 1) {
      var list = d.areas.map(function (a) {
        return "<li><b>" + esc(a.name || "Area") + ":</b> " + esc(a.altitudeLabel || "Per NOTAM") + "</li>";
      }).join("");
      rows.push('<p><b>Altitudes:</b></p><ul class="exo-tfr-areas">' + list + "</ul>");
    } else if (d.summaryAltitude) {
      rows.push("<p><b>Altitude:</b> " + esc(d.summaryAltitude) + "</p>");
    } else {
      rows.push("<p><b>Altitude:</b> Text-only notice (see NOTAM text below)</p>");
    }

    if (d.text) {
      rows.push('<p class="exo-avwx-raw"><code>' + esc(d.text.slice(0, 700)) + (d.text.length > 700 ? "…" : "") + "</code></p>");
    }
    return rows.join("");
  }

  function showTfr(t, isTextOnly) {
    var c = card();
    var mine = ++detailToken;
    var cached = detailCache.get(t.notam);
    var head = '<p class="exo-avwx-h"><span class="exo-avwx-dot" style="background:' + COLOR.TFR + '"></span><b>TFR ' + esc(t.notam) + "</b>" +
      (t.type ? " · " + esc(t.type) : "") + (isTextOnly ? " · Text-only" : "") + "</p>" +
      (t.title ? "<p>" + esc(t.title) + "</p>" : "") +
      (t.state || t.facility ? '<p class="exo-avwx-src">' + esc([t.state, t.facility].filter(Boolean).join(" · ")) + "</p>" : "");
    var tail = '<p><a href="' + esc(t.link) + '" target="_blank" rel="noopener">Open official FAA NOTAM</a></p>' +
      '<p class="exo-avwx-src">FAA tfr.faa.gov. Not for flight planning; get an official briefing (1800wxbrief.com).</p>' +
      '<button type="button" class="btn" id="exo-airsp-close">CLOSE</button>';

    c.innerHTML = head + '<div id="exo-tfr-detail-slot">' + renderTfrDetailBlock(cached || null) + "</div>" + tail;
    c.hidden = false;
    var closeBtn = document.getElementById("exo-airsp-close");
    if (closeBtn) closeBtn.addEventListener("click", function () { c.hidden = true; });

    if (cached) return;
    fetch(TFR_DETAIL_API + encodeURIComponent(t.notam), { credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (detail) {
        if (detail && (detail.status === "live" || detail.status === "stale")) {
          detailCache.set(t.notam, detail);
        }
        if (mine !== detailToken || c.hidden) return;
        var slot = document.getElementById("exo-tfr-detail-slot");
        if (slot) slot.innerHTML = renderTfrDetailBlock(detail || { status: "unavailable" });
      })
      .catch(function () {
        if (mine !== detailToken || c.hidden) return;
        var slot = document.getElementById("exo-tfr-detail-slot");
        if (slot) slot.innerHTML = renderTfrDetailBlock({ status: "unavailable" });
      });
  }

  function show(id) {
    var it = items.get(id);
    var c = card();
    if (!it) { c.hidden = true; return; }
    if (it.k === "TFR") {
      showTfr(it.d, false);
      return;
    }
    var html;
    if (it.k === "ISIGMET" || it.k === "VA") {
      var s = it.d;
      var dotColor = s.hazard === "VA" ? COLOR.VA : COLOR.ISIGMET;
      var alt = s.lo != null && s.hi != null ? "<br>From " + feet(s.lo) + " to " + feet(s.hi)
        : s.hi != null ? "<br>Up to " + feet(s.hi) + " (lower limit not given)"
        : s.lo != null ? "<br>From " + feet(s.lo) + " up (upper limit not given)" : "";
      var fir = s.firName || s.firId || "";
      html = '<p class="exo-avwx-h"><span class="exo-avwx-dot" style="background:' + dotColor + '"></span><b>INTL SIGMET' + (s.series ? " " + esc(s.series) : "") + "</b> · " + esc(hazardText(s.hazard)) + "</p>" +
        (fir || s.qualifier ? "<p>" + (fir ? "<b>" + esc(fir) + "</b>" : "") + (fir && s.qualifier ? " · " : "") + (s.qualifier ? esc(s.qualifier) : "") + "</p>" : "") +
        "<p>Valid " + esc(when(s.from)) + " to " + esc(when(s.to)) + alt + "</p>" +
        (s.raw ? '<p class="exo-avwx-raw"><code>' + esc(s.raw) + "</code></p>" : "");
    } else {
      var u = it.d;
      var uAlt = u.lo != null && u.hi != null ? "<br>From " + feet(u.lo) + " to " + feet(u.hi)
        : u.hi != null ? "<br>Up to " + feet(u.hi) + " (lower limit not given)"
        : u.lo != null ? "<br>From " + feet(u.lo) + " up (upper limit not given)" : "";
      html = '<p class="exo-avwx-h"><span class="exo-avwx-dot" style="background:' + COLOR[u.kind] + '"></span><b>' + esc(u.kind) + (u.series ? " " + esc(u.series) : "") + "</b> · " + esc(hazardText(u.hazard)) + "</p>" +
        "<p>Valid " + esc(when(u.from)) + " to " + esc(when(u.to)) + uAlt + "</p>" +
        (u.raw ? '<p class="exo-avwx-raw"><code>' + esc(u.raw) + "</code></p>" : "");
    }
    c.innerHTML = html +
      '<p class="exo-avwx-src">NOAA Aviation Weather Center. Not for flight planning; get an official briefing (1800wxbrief.com).</p>' +
      '<button type="button" class="btn" id="exo-airsp-close">CLOSE</button>';
    c.hidden = false;
    document.getElementById("exo-airsp-close").addEventListener("click", function () { c.hidden = true; });
  }

  function clearTextOnlyUi() {
    textOnlyOpen = false;
    var wrap = document.getElementById("exo-tfr-text-wrap");
    if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
  }

  function paintTextOnlyUi(list, shapesUnavailable) {
    var suffix = shapesUnavailable ? " listed TFR" : " text-only TFR";
    var detail = shapesUnavailable ? " (shapes unavailable)" : " (no map shape)";
    textOnlyList = Array.isArray(list) ? list : [];
    var statusNode = document.getElementById("exo-airsp-status");
    if (!statusNode || !statusNode.parentNode || !textOnlyList.length) {
      clearTextOnlyUi();
      return;
    }
    var wrap = document.getElementById("exo-tfr-text-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "exo-tfr-text-wrap";
      statusNode.parentNode.insertBefore(wrap, statusNode.nextSibling);
    }
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "exo-tfr-text-btn";
    btn.setAttribute("aria-expanded", textOnlyOpen ? "true" : "false");
    btn.textContent = (textOnlyOpen ? "Hide " : "Show ") + textOnlyList.length + suffix + (textOnlyList.length === 1 ? "" : "s") + detail;
    var panel = document.createElement("div");
    panel.id = "exo-tfr-text-list";
    panel.hidden = !textOnlyOpen;
    textOnlyList.forEach(function (t) {
      var row = document.createElement("button");
      row.type = "button";
      row.className = "exo-tfr-text-row";
      row.innerHTML = "<b>" + esc(t.notam) + "</b>" +
        (t.type ? " · " + esc(t.type) : "") +
        (t.state ? " (" + esc(t.state) + ")" : "") +
        (t.title ? " — " + esc(t.title.slice(0, 84)) + (t.title.length > 84 ? "…" : "") : "");
      row.addEventListener("click", function () { showTfr(t, true); });
      panel.appendChild(row);
    });
    btn.addEventListener("click", function () {
      textOnlyOpen = !textOnlyOpen;
      btn.setAttribute("aria-expanded", textOnlyOpen ? "true" : "false");
      btn.textContent = (textOnlyOpen ? "Hide " : "Show ") + textOnlyList.length + suffix + (textOnlyList.length === 1 ? "" : "s") + detail;
      panel.hidden = !textOnlyOpen;
    });
    wrap.innerHTML = "";
    wrap.appendChild(btn);
    wrap.appendChild(panel);
  }

  function add(id, kind, ring, data) {
    if (!Array.isArray(ring) || ring.length < 3) return;
    var C = Cesium.Color;
    var col = C.fromCssColorString(COLOR[kind] || COLOR.SIGMET);
    var flat = [];
    ring.forEach(function (p) { flat.push(p[0], p[1]); });
    if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) flat.push(ring[0][0], ring[0][1]);
    items.set(id, { k: kind, d: data });
    var fillAlpha = kind === "TFR" ? 0.28 : kind === "VA" ? 0.24 : 0.16;
    var lineWidth = kind === "VA" ? 2.2 : kind === "TFR" ? 2 : 1.5;
    src.entities.add({
      id: id,
      polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(flat), material: col.withAlpha(fillAlpha), height: 0 },
      polyline: { positions: Cesium.Cartesian3.fromDegreesArray(flat), width: lineWidth, material: col, clampToGround: false },
    });
  }
  function paint(j) {
    src.entities.removeAll();
    items.clear();
    (j.sigmets || []).forEach(function (s) { add("as:s:" + s.id, s.kind, s.ring, s); });
    (j.isigmets || []).forEach(function (s) {
      var kind = s.hazard === "VA" ? "VA" : "ISIGMET";
      var rings = Array.isArray(s.rings) && s.rings.length ? s.rings : (s.ring ? [s.ring] : []);
      rings.forEach(function (r, idx) { add("as:i:" + s.id + ":" + idx, kind, r, s); });
    });
    (j.tfrs || []).forEach(function (t) { add("as:t:" + t.id, "TFR", t.ring, t); });
    if (j.tfrShapesUnavailable) paintTextOnlyUi(j.unknownShapeTfrs || [], true);
    else paintTextOnlyUi(j.textOnlyTfrs || []);
    if (viewer && viewer.scene && typeof viewer.scene.requestRender === "function") viewer.scene.requestRender();
  }
  function ago(ms) {
    var m = Math.max(0, Math.round((Date.now() - ms) / 60000));
    return m < 1 ? "just now" : m + " min ago";
  }
  function refresh() {
    if (!on || !viewer) return;
    var mine = ++token;
    status("Loading TFRs, US & International SIGMETs…");
    fetch(API, { credentials: "omit" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (mine !== token || !on) return;
        paint(j);
        var e = j.errors || {};
        var tfrNotams = {};
        (j.tfrs || []).forEach(function (t) { tfrNotams[t.notam] = 1; });
        var nT = j.tfrCount != null ? j.tfrCount : Object.keys(tfrNotams).length;
        var nTextOnly = Array.isArray(j.textOnlyTfrs) ? j.textOnlyTfrs.length : 0;
        var nS = (j.sigmets || []).filter(function (s) { return s.kind === "SIGMET"; }).length;
        var nA = (j.sigmets || []).length - nS;
        var isigs = j.isigmets || [];
        var nI = j.isigmetCount != null ? j.isigmetCount : isigs.length;
        var nVa = isigs.filter(function (s) { return s.hazard === "VA"; }).length;
        var parts = [];
        parts.push(j.tfrShapesUnavailable ? "TFR partial (" + (e.tfr || "FAA TFR shapes unavailable") + ")" : e.tfr ? "TFRs did not load (" + e.tfr + ")" : nT + (nT === 1 ? " TFR" : " TFRs") + (nTextOnly ? " + " + nTextOnly + " text-only" : ""));
        parts.push(e.sigmet ? "US SIGMETs did not load (" + e.sigmet + ")" : nS + " US SIGMET" + (nS === 1 ? "" : "s") + (nA ? " · " + nA + " AIRMET" + (nA === 1 ? "" : "s") : ""));
        parts.push(e.isigmet ? "Intl SIGMETs did not load (" + e.isigmet + ")" : nI + " Intl SIGMET" + (nI === 1 ? "" : "s") + (nVa ? " (" + nVa + " volcanic ash)" : ""));
        status(parts.join(" · ") + " · checked " + ago(j.fetched || Date.now()) + " · Tap an area for details.");
      })
      .catch(function () {
        if (mine === token) status("Airspace did not load (no connection). Turn AIRSPACE off and on to retry.");
      });
  }
  function start() {
    viewer = window.EXOPACE_VIEWER;
    if (!viewer || !window.Cesium) { status("Airspace needs the 3D globe, which has not started."); return; }
    src = new Cesium.CustomDataSource("airspace");
    viewer.dataSources.add(src);
    handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction(function (click) {
      var hit = viewer.scene.pick(click.position);
      var id = hit && hit.id && typeof hit.id.id === "string" ? hit.id.id : "";
      if (id.indexOf("as:") === 0) show(id);
      else card().hidden = true;
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    refresh();
    timer = setInterval(refresh, 5 * 60 * 1000);
  }
  function stop() {
    token++;
    detailToken++;
    clearInterval(timer);
    if (handler) handler.destroy();
    handler = null;
    if (src && viewer) viewer.dataSources.remove(src, true);
    src = null;
    items.clear();
    clearTextOnlyUi();
    var c = document.getElementById("exo-airsp");
    if (c) c.hidden = true;
    status("");
    if (viewer && viewer.scene && typeof viewer.scene.requestRender === "function") viewer.scene.requestRender();
  }
  window.EXO_AIRSPACE = {
    set: function (next) {
      if (next === on) return;
      on = next;
      if (on) start(); else stop();
    },
    _test: { hazardText: hazardText, feet: feet, COLOR: COLOR, show: show, showTfr: showTfr, renderTfrDetailBlock: renderTfrDetailBlock, ids: function () { return Array.from(items.keys()); } },
  };
})();
