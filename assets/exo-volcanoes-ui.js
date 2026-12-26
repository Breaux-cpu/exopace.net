/* USGS Elevated Volcanoes + Washington VAAC Ash Advisories (+6/+12/+18 h) wiring for /mission/.
   Zero-CLS: markup is in HTML from first paint; fetch is deferred until idle.
   Color codes: RED #EF4444, ORANGE #F97316, YELLOW #F59E0B, GREEN #22C55E. */
(function () {
  var V = window.EXO_VOLCANOES;
  var VAAC = window.EXO_VAAC;
  if (!V) return;
  var last = null;
  var lastVaac = null;
  var inflight = null;
  var vaacInflight = null;
  var layerOn = true;
  var selectedId = null;
  var vaacHorizon = "ALL";
  var bag = null;
  var vaacDs = null;
  var points = {};

  var btn = document.getElementById("exo-volc");
  var panel = document.getElementById("exo-volc-panel");
  var sum = panel ? panel.querySelector(".exo-volc-sum") : null;
  var list = panel ? panel.querySelector(".exo-volc-list") : null;
  var layerBtn = panel ? panel.querySelector(".exo-volc-layer") : null;
  var vaacSum = panel ? panel.querySelector(".exo-vaac-sum") : null;
  var vaacList = panel ? panel.querySelector(".exo-vaac-list") : null;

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

  function loadVaac() {
    if (!VAAC) return Promise.resolve(null);
    if (vaacInflight) return vaacInflight;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 14000) : null;
    vaacInflight = fetch("/api/vaac", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        vaacInflight = null;
        window.EXO_VAAC_DATA = data;
        lastVaac = VAAC.describe(data, Date.now());
        lastVaac.raw = data;
        paint();
        return lastVaac;
      });
    return vaacInflight;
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
  function ensureVaacDs() {
    if (vaacDs || !viewerReady() || !window.EXOPACE_VIEWER.dataSources) return vaacDs;
    vaacDs = new window.Cesium.CustomDataSource("exo-vaac");
    window.EXOPACE_VIEWER.dataSources.add(vaacDs);
    return vaacDs;
  }
  function requestRender() {
    try { if (window.EXOPACE_VIEWER) window.EXOPACE_VIEWER.scene.requestRender(); } catch (e) { /* ignore */ }
  }

  function clearPoints() {
    if (bag) { bag.removeAll(); bag.show = false; }
    if (vaacDs) { vaacDs.entities.removeAll(); vaacDs.show = false; }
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
      p.pixelSize = on ? 14 : 9;
    });
  }

  function addVaacRing(ds, C, ring, hex, fillAlpha, outlineAlpha, width, label) {
    if (!Array.isArray(ring) || ring.length < 3) return;
    var degs = [];
    for (var i = 0; i < ring.length; i++) {
      var pt = ring[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      degs.push(pt[1], pt[0]);
    }
    if (degs.length < 6) return;
    var col = C.Color.fromCssColorString(hex);
    ds.entities.add({
      name: label,
      polygon: {
        hierarchy: C.Cartesian3.fromDegreesArray(degs),
        material: col.withAlpha(fillAlpha),
        outline: true,
        outlineColor: col.withAlpha(outlineAlpha),
        outlineWidth: width,
        height: 0,
      },
    });
  }

  function drawVaacPolygons() {
    if (!layerOn || !lastVaac || lastVaac.level === "unavailable") {
      if (vaacDs) { vaacDs.entities.removeAll(); vaacDs.show = false; }
      return;
    }
    if (!viewerReady()) return;
    var ds = ensureVaacDs();
    if (!ds) return;
    ds.entities.removeAll();
    var C = window.Cesium;
    (lastVaac.advisories || []).forEach(function (adv) {
      if ((vaacHorizon === "ALL" || vaacHorizon === "OBS") && adv.observed && Array.isArray(adv.observed.clouds)) {
        adv.observed.clouds.forEach(function (c) {
          (c.polygons || []).forEach(function (ring) {
            addVaacRing(ds, C, ring, "#F97316", 0.30, 0.90, 2, adv.volcanoName + " Observed Ash");
          });
        });
      }
      (adv.forecasts || []).forEach(function (fc) {
        var tag = "+" + fc.leadHours + "H";
        if (vaacHorizon !== "ALL" && vaacHorizon !== tag) return;
        var hex = fc.leadHours <= 6 ? "#F59E0B" : (fc.leadHours <= 12 ? "#EAB308" : "#FDE047");
        var alpha = fc.leadHours <= 6 ? 0.22 : (fc.leadHours <= 12 ? 0.16 : 0.12);
        (fc.clouds || []).forEach(function (c) {
          (c.polygons || []).forEach(function (ring) {
            addVaacRing(ds, C, ring, hex, alpha, 0.78, 1.4, adv.volcanoName + " " + tag + " Ash Forecast");
          });
        });
      });
    });
    ds.show = true;
  }

  function drawPoints() {
    if (!btn) return;
    if (!layerOn || ((!last || last.level === "unavailable") && (!lastVaac || lastVaac.level === "unavailable"))) {
      clearPoints();
      return;
    }
    if (!viewerReady()) {
      setTimeout(function () { if (layerOn) drawPoints(); }, 1000);
      return;
    }
    var b = ensureBag();
    b.removeAll();
    points = {};
    var C = window.Cesium;
    ((last && last.volcanoes) || []).forEach(function (v) {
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
    ((lastVaac && lastVaac.advisories) || []).forEach(function (adv) {
      if (adv.lat == null || adv.lon == null) return;
      var key = "vaac:" + adv.id;
      var p = b.add({
        id: key,
        position: C.Cartesian3.fromDegrees(adv.lon, adv.lat, 0),
        pixelSize: 9,
        color: C.Color.fromCssColorString("#F97316").withAlpha(0.95),
        outlineColor: C.Color.fromCssColorString("#07090b"),
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      points[key] = p;
    });
    b.show = true;
    drawVaacPolygons();
    highlight(selectedId);
    requestRender();
  }

  function focus(lat, lon, id) {
    if (lat == null || lon == null || !viewerReady()) return false;
    selectedId = id;
    if (!layerOn) setLayer(true);
    highlight(id);
    try {
      window.EXOPACE_VIEWER.camera.flyTo({
        destination: window.Cesium.Cartesian3.fromDegrees(lon, lat, 450000),
        duration: 1.2,
      });
      requestRender();
    } catch (e) { /* ignore */ }
    return true;
  }

  function setLayer(on) {
    layerOn = !!on;
    if (layerBtn) {
      layerBtn.setAttribute("aria-pressed", layerOn ? "true" : "false");
      setText(layerBtn, layerOn ? "HIDE ON GLOBE" : "SHOW ON GLOBE");
    }
    drawPoints();
  }

  function paintVaac() {
    if (!vaacSum || !vaacList) return;
    if (!lastVaac) {
      setText(vaacSum, "Loading Washington VAAC volcanic ash advisories (Americas)…");
      return;
    }
    setText(vaacSum, lastVaac.summary);
    vaacList.textContent = "";
    if (!lastVaac.advisories.length) {
      vaacList.appendChild(el("li", "exo-volc-empty", lastVaac.level === "unavailable"
        ? "Washington VAAC advisories unavailable right now."
        : "No active Washington VAAC ash advisories (Americas only)."));
      return;
    }

    var sigmets = (window.EXO_AIRSPACE_DATA && Array.isArray(window.EXO_AIRSPACE_DATA.sigmets))
      ? window.EXO_AIRSPACE_DATA.sigmets
      : [];

    lastVaac.advisories.forEach(function (adv) {
      var li = el("li", "exo-volc-item");
      li.setAttribute("data-color", "ORANGE");
      var go = el("button", "exo-volc-go");
      go.type = "button";
      go.setAttribute("data-vaac-id", adv.id);
      if (selectedId === "vaac:" + adv.id) go.classList.add("is-sel");

      var badgeLabel = adv.maxFl ? ("VA " + adv.maxFl) : "VAAC";
      var badge = el("span", "exo-volc-badge", badgeLabel);
      var text = el("span", "exo-volc-text");
      var head = adv.volcanoName + (adv.region ? " · " + adv.region : "") + (adv.volcanoNumber ? " (#" + adv.volcanoNumber + ")" : "");
      text.appendChild(el("span", "exo-volc-name", head));

      var obsCloud = adv.observed && adv.observed.clouds && adv.observed.clouds[0] ? adv.observed.clouds[0] : null;
      var move = obsCloud && obsCloud.directionDeg != null && obsCloud.speedKt != null
        ? ("Drift " + obsCloud.directionDeg + "° " + obsCloud.speedKt + " kt")
        : "";
      var horizons = [];
      if (adv.observed && adv.observed.clouds && adv.observed.clouds.some(function (c) { return c.polygons.length > 0; })) horizons.push("OBS");
      (adv.forecasts || []).forEach(function (f) {
        if (f.clouds && f.clouds.some(function (c) { return c.polygons.length > 0; })) horizons.push("+" + f.leadHours + "h");
      });
      var hasSigmet = VAAC && VAAC.matchSigmet ? VAAC.matchSigmet(adv, sigmets) : false;
      var br = (adv.lat != null && adv.lon != null && window.EXO_BEARING && window.EXO_BEARING.formatForObserver)
        ? window.EXO_BEARING.formatForObserver(adv.lat, adv.lon)
        : null;
      var meta1 = [
        adv.issuingCentre + " VAAC",
        adv.eruptionDetails,
        move,
        horizons.length ? "Polygons: " + horizons.join("/") : "Text advisory",
        hasSigmet ? "Also in VA SIGMET" : "VAAC-only (no SIGMET match)",
        br ? "BRG/RNG " + br.text : "",
      ].filter(Boolean).join(" · ");
      if (meta1) text.appendChild(el("span", "exo-volc-meta", meta1));
      if (adv.remarks) text.appendChild(el("span", "exo-volc-meta", adv.remarks.slice(0, 140)));

      go.appendChild(badge);
      go.appendChild(text);

      var link = el("a", "exo-volc-link", "NOAA");
      link.href = adv.textUrl || adv.xmlUrl || "https://www.ospo.noaa.gov/products/atmosphere/vaac/messages.html";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "Washington VAAC advisory for " + adv.volcanoName + " (opens in a new tab)");

      li.appendChild(go);
      li.appendChild(link);
      vaacList.appendChild(li);
    });
  }

  function paintMission() {
    if (!btn) return;
    if (last) {
      var vaacCount = lastVaac && lastVaac.count ? lastVaac.count : 0;
      var baseLabel = last.pill || "VOLC —";
      var fullLabel = vaacCount > 0 && last.level !== "unavailable"
        ? (baseLabel + " · " + vaacCount + " VA")
        : baseLabel;
      var level = last.level;
      if (level === "quiet" && vaacCount > 0) level = "orange";
      btn.setAttribute("data-level", level);
      setText(btn.querySelector(".exo-volc-full"), fullLabel);
      setText(btn.querySelector(".exo-volc-short"), last.short || "VOLC");
      btn.setAttribute("aria-label", fullLabel + " · " + last.summary + " Show volcanoes and Washington VAAC ash advisories");
      if (sum) setText(sum, last.summary);
      if (list) {
        list.textContent = "";
        if (!last.volcanoes.length) {
          list.appendChild(el("li", "exo-volc-empty", last.level === "unavailable"
            ? "No USGS volcano data right now. Retrying automatically."
            : "No elevated US volcanoes reported by USGS."));
        } else {
          last.volcanoes.forEach(function (v) {
            var li = el("li", "exo-volc-item");
            li.setAttribute("data-color", v.colorCode);
            var go = el("button", "exo-volc-go");
            go.type = "button";
            go.setAttribute("data-vnum", v.vnum);
            if (selectedId === v.vnum) go.classList.add("is-sel");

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
        }
      }
    }
    paintVaac();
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
      if (opening) {
        if (!last || last.level === "unavailable") load();
        if (!lastVaac || lastVaac.level === "unavailable") loadVaac();
      }
    });
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-volc-close")) { openPanel(false); btn.focus(); return; }
      if (t.closest(".exo-volc-layer")) { setLayer(!layerOn); return; }
      var hbtn = t.closest(".exo-vaac-hz");
      if (hbtn) {
        vaacHorizon = hbtn.getAttribute("data-hz") || "ALL";
        panel.querySelectorAll(".exo-vaac-hz").forEach(function (b) {
          b.setAttribute("aria-pressed", b === hbtn ? "true" : "false");
        });
        drawVaacPolygons();
        requestRender();
        return;
      }
      var go = t.closest(".exo-volc-go");
      if (go) {
        var vnum = go.getAttribute("data-vnum");
        var vaacId = go.getAttribute("data-vaac-id");
        if (vnum && last) {
          var v = (last.volcanoes || []).find(function (x) { return x.vnum === vnum; });
          if (v) {
            focus(v.lat, v.lon, v.vnum);
            panel.querySelectorAll(".exo-volc-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
          }
        } else if (vaacId && lastVaac) {
          var adv = (lastVaac.advisories || []).find(function (x) { return x.id === vaacId; });
          if (adv) {
            focus(adv.lat, adv.lon, "vaac:" + adv.id);
            panel.querySelectorAll(".exo-volc-go").forEach(function (b) { b.classList.toggle("is-sel", b === go); });
          }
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
    window.addEventListener("exo-cesium", function () { if (layerOn && (last || lastVaac)) drawPoints(); });
    window.addEventListener("exo:observer-changed", function () { if (last || lastVaac) paintMission(); });
  }

  function kick() {
    load();
    loadVaac();
    setInterval(function () { if (!document.hidden) load(); }, 15 * 60 * 1000);
    setInterval(function () { if (!document.hidden) loadVaac(); }, 10 * 60 * 1000);
  }
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(kick, { timeout: 3000 });
  } else {
    setTimeout(kick, 1700);
  }

  window.EXO_VOLCANOES_RELOAD = load;
  window.EXO_VAAC_RELOAD = loadVaac;
  window.EXO_VOLCANOES_SET_LAYER = setLayer;
})();
