/* Clean-room, zero-dependency offline Mission Exporters (GeoJSON, KML, GPX) + Printable SITREP.
   Reuses the exact live snapshot structure from EXO_TAK_ZIP.collectLiveState():
   observer, tracked target, alerts, hazards, quakes, SIGMETs (antimeridian-safe centroids),
   volcanoes, launches, smoke plumes, and urgent PIREPs.
   Works in browser (window.EXO_MISSION_EXPORT) and Node tests (module.exports). */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_MISSION_EXPORT = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  function validLatLon(o) {
    return !!(o && typeof o.lat === "number" && typeof o.lon === "number" &&
      Number.isFinite(o.lat) && Number.isFinite(o.lon) &&
      o.lat >= -90 && o.lat <= 90 && o.lon >= -180 && o.lon <= 180);
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function stampFor(date) {
    var d = date instanceof Date ? date : new Date(date || Date.now());
    return d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + "-" +
      pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + "Z";
  }

  function escXml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  /* Antimeridian-safe circular-mean centroid for polygon rings [[lon, lat], ...]. */
  function ringCentroid(ring) {
    if (!Array.isArray(ring) || !ring.length) return null;
    var n = ring.length;
    if (n > 1 && ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1]) n--;
    var latSum = 0, sinSum = 0, cosSum = 0, count = 0;
    for (var i = 0; i < n; i++) {
      var pt = ring[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      var lon = Number(pt[0]), lat = Number(pt[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      var rad = lon * Math.PI / 180;
      latSum += lat;
      sinSum += Math.sin(rad);
      cosSum += Math.cos(rad);
      count++;
    }
    if (!count) return null;
    return {
      lat: Number((latSum / count).toFixed(4)),
      lon: Number((Math.atan2(sinSum / count, cosSum / count) * 180 / Math.PI).toFixed(4)),
    };
  }

  function collectFeatures(state) {
    state = state || {};
    var features = [];

    function push(id, kind, name, description, lat, lon, extra) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      features.push({
        id: String(id),
        kind: String(kind),
        name: String(name || kind),
        description: String(description || ""),
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        props: extra || {},
      });
    }

    // 1. Observer
    if (state.observer && validLatLon(state.observer)) {
      push("EXOPACE-OBS", "OBSERVER", state.observer.callsign || "EXOpace Observer",
        "Observer station fix", state.observer.lat, state.observer.lon,
        { callsign: state.observer.callsign || "EXOpace" });
    }

    // 2. Tracked target
    if (state.target && validLatLon(state.target)) {
      var tName = state.target.name || state.target.callsign || state.target.norad || "Tracked Target";
      push("EXOPACE-TGT", "TARGET", tName,
        ["Tracked target", state.target.norad ? "NORAD " + state.target.norad : "", state.target.altKm != null ? Number(state.target.altKm).toFixed(0) + " km" : ""].filter(Boolean).join(" · "),
        state.target.lat, state.target.lon, { norad: state.target.norad || null });
    }

    // 3. Alerts (top 10)
    var alerts = Array.isArray(state.alerts) ? state.alerts : [];
    for (var a = 0; a < Math.min(10, alerts.length); a++) {
      var al = alerts[a];
      if (!validLatLon(al)) continue;
      push("ALRT-" + (al.id || (a + 1)), "ALERT", al.title || al.event || "Alert",
        [al.source, al.severity, al.title || al.event].filter(Boolean).join(" · "),
        al.lat, al.lon, { source: al.source || "", severity: al.severity || "" });
    }

    // 4. Hazards (top 10)
    var hazards = Array.isArray(state.hazards) ? state.hazards : [];
    for (var h = 0; h < Math.min(10, hazards.length); h++) {
      var hz = hazards[h];
      if (!validLatLon(hz)) continue;
      push("HAZ-" + (hz.id || (h + 1)), "HAZARD", hz.title || "Hazard",
        [hz.categoryTitle || "NASA EONET", hz.title].filter(Boolean).join(" · "),
        hz.lat, hz.lon, { category: hz.categoryTitle || "" });
    }

    // 5. Earthquakes (top 10)
    var quakes = Array.isArray(state.quakes) ? state.quakes : [];
    for (var q = 0; q < Math.min(10, quakes.length); q++) {
      var eq = quakes[q];
      if (!validLatLon(eq)) continue;
      var eqName = eq.mag != null ? ("M" + Number(eq.mag).toFixed(1) + " " + (eq.place || eq.title || "Earthquake")) : (eq.title || "Earthquake");
      push("EQ-" + (eq.id || (q + 1)), "EARTHQUAKE", eqName,
        "USGS M4.5+ earthquake · " + eqName, eq.lat, eq.lon, { mag: eq.mag != null ? Number(eq.mag) : null });
    }

    // 6. SIGMETs (top 10, antimeridian-safe centroids)
    var sigmets = Array.isArray(state.sigmets) ? state.sigmets : [];
    var sigCount = 0;
    for (var s = 0; s < sigmets.length && sigCount < 10; s++) {
      var sg = sigmets[s];
      var center = (sg && Array.isArray(sg.ring)) ? ringCentroid(sg.ring) : (validLatLon(sg) ? { lat: Number(sg.lat), lon: Number(sg.lon) } : null);
      if (!center) continue;
      sigCount++;
      var haz = (sg.hazard || "SIGMET").toUpperCase();
      var fir = sg.firId || sg.series || sg.id || ("S" + sigCount);
      push("SIGMET-" + (sg.id || sigCount), "SIGMET", haz + " " + fir,
        [sg.kind || "SIGMET", haz, sg.firName || sg.firId || "", sg.raw ? String(sg.raw).slice(0, 140) : ""].filter(Boolean).join(" · "),
        center.lat, center.lon, { hazard: haz, fir: fir });
    }

    // 7. Elevated Volcanoes
    var volcanoes = Array.isArray(state.volcanoes) ? state.volcanoes : [];
    for (var v = 0; v < Math.min(15, volcanoes.length); v++) {
      var vc = volcanoes[v];
      if (!validLatLon(vc)) continue;
      push("VOLC-" + (vc.vnum || (v + 1)), "VOLCANO", vc.name + " (" + (vc.colorCode || "") + ")",
        ["USGS Volcano", (vc.colorCode || "") + "/" + (vc.alertLevel || ""), vc.region, vc.synopsis].filter(Boolean).join(" · "),
        vc.lat, vc.lon, { colorCode: vc.colorCode || "", alertLevel: vc.alertLevel || "" });
    }

    // 8. Upcoming Launches (top 10)
    var launches = Array.isArray(state.launches) ? state.launches : [];
    for (var l = 0; l < Math.min(10, launches.length); l++) {
      var ln = launches[l];
      if (!validLatLon(ln)) continue;
      push("LNCH-" + (ln.id || (l + 1)), "LAUNCH", ln.rocket || ln.name || "Launch Pad",
        ["Orbital Launch", ln.name, ln.padName, ln.net || "TBD", ln.statusAbbrev || ""].filter(Boolean).join(" · "),
        ln.lat, ln.lon, { net: ln.net || "", status: ln.statusAbbrev || "" });
    }

    // 9. Wildfire Smoke (top 10 Heavy/Medium)
    var smoke = Array.isArray(state.smoke) ? state.smoke : [];
    var smkCount = 0;
    for (var sm = 0; sm < smoke.length && smkCount < 10; sm++) {
      var pl = smoke[sm];
      if (!validLatLon(pl)) continue;
      if (pl.density !== "Heavy" && pl.density !== "Medium") continue;
      smkCount++;
      push("SMOKE-" + (pl.id || smkCount), "SMOKE", "SMK " + pl.density.toUpperCase() + " " + (pl.satellite || "HMS"),
        ["NOAA HMS Smoke", pl.density, pl.satellite || "", pl.startAt || "", pl.endAt || ""].filter(Boolean).join(" · "),
        pl.lat, pl.lon, { density: pl.density });
    }

    // 10. Urgent PIREPs (top 10 UUA)
    var pireps = Array.isArray(state.pireps) ? state.pireps : [];
    var prpCount = 0;
    for (var p = 0; p < pireps.length && prpCount < 10; p++) {
      var pr = pireps[p];
      if (!validLatLon(pr) || !pr.urgent) continue;
      prpCount++;
      push("PIREP-" + (pr.id || prpCount), "PIREP_URGENT",
        "UUA " + (pr.station || "AWC") + (pr.altitudeLabel ? (" " + pr.altitudeLabel) : "") + " " + (pr.hazard || ""),
        ["Urgent PIREP", pr.aircraft || "", pr.hazard || "", pr.raw || ""].filter(Boolean).join(" · "),
        pr.lat, pr.lon, { code: "UUA", altitudeFt: pr.altitudeFt != null ? pr.altitudeFt : null });
    }

    return features;
  }

  function buildGeoJson(state) {
    var nowMs = state && state.now != null ? Number(state.now) : Date.now();
    var nowDate = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    var stamp = stampFor(nowDate);
    var items = collectFeatures(state);
    var fc = {
      type: "FeatureCollection",
      metadata: {
        source: "EXOpace",
        generatedAt: nowDate.toISOString(),
        featureCount: items.length,
      },
      features: items.map(function (it) {
        return {
          type: "Feature",
          id: it.id,
          geometry: { type: "Point", coordinates: [it.lon, it.lat] },
          properties: Object.assign({
            id: it.id,
            kind: it.kind,
            name: it.name,
            description: it.description,
          }, it.props),
        };
      }),
    };
    return {
      filename: "exopace-mission-" + stamp.toLowerCase() + ".geojson",
      mime: "application/geo+json;charset=utf-8",
      text: JSON.stringify(fc, null, 2) + "\n",
      featureCount: items.length,
    };
  }

  function buildKml(state) {
    var nowMs = state && state.now != null ? Number(state.now) : Date.now();
    var nowDate = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    var stamp = stampFor(nowDate);
    var items = collectFeatures(state);
    var lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<kml xmlns="http://www.opengis.net/kml/2.2">',
      "  <Document>",
      "    <name>" + escXml("EXOpace Mission Snapshot " + stamp) + "</name>",
      "    <description>" + escXml("Generated " + nowDate.toISOString() + " by EXOpace") + "</description>",
    ];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      lines.push("    <Placemark id=\"" + escXml(it.id) + "\">");
      lines.push("      <name>" + escXml("[" + it.kind + "] " + it.name) + "</name>");
      lines.push("      <description>" + escXml(it.description) + "</description>");
      lines.push("      <Point><coordinates>" + it.lon + "," + it.lat + ",0</coordinates></Point>");
      lines.push("    </Placemark>");
    }
    lines.push("  </Document>");
    lines.push("</kml>");
    return {
      filename: "exopace-mission-" + stamp.toLowerCase() + ".kml",
      mime: "application/vnd.google-earth.kml+xml;charset=utf-8",
      text: lines.join("\n") + "\n",
      featureCount: items.length,
    };
  }

  function buildGpx(state) {
    var nowMs = state && state.now != null ? Number(state.now) : Date.now();
    var nowDate = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    var stamp = stampFor(nowDate);
    var items = collectFeatures(state);
    var lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="EXOpace" xmlns="http://www.topografix.com/GPX/1/1">',
      "  <metadata>",
      "    <name>" + escXml("EXOpace Mission Snapshot " + stamp) + "</name>",
      "    <time>" + escXml(nowDate.toISOString()) + "</time>",
      "  </metadata>",
    ];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      lines.push('  <wpt lat="' + it.lat + '" lon="' + it.lon + '">');
      lines.push("    <name>" + escXml(it.name) + "</name>");
      lines.push("    <desc>" + escXml(it.description) + "</desc>");
      lines.push("    <type>" + escXml(it.kind) + "</type>");
      lines.push("  </wpt>");
    }
    lines.push("</gpx>");
    return {
      filename: "exopace-mission-" + stamp.toLowerCase() + ".gpx",
      mime: "application/gpx+xml;charset=utf-8",
      text: lines.join("\n") + "\n",
      featureCount: items.length,
    };
  }

  function buildPrintBriefing(state) {
    var nowMs = state && state.now != null ? Number(state.now) : Date.now();
    var nowDate = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    var items = collectFeatures(state);
    var groups = {};
    var order = ["OBSERVER", "TARGET", "ALERT", "PIREP_URGENT", "SIGMET", "VOLCANO", "EARTHQUAKE", "HAZARD", "SMOKE", "LAUNCH"];
    items.forEach(function (it) {
      if (!groups[it.kind]) groups[it.kind] = [];
      groups[it.kind].push(it);
    });
    var sections = [];
    order.forEach(function (k) {
      if (groups[k] && groups[k].length) {
        sections.push({ kind: k, items: groups[k] });
      }
    });
    var ephemerisLines = [];
    var obs = state && state.observer;
    if (obs && Number.isFinite(Number(obs.lat)) && Number.isFinite(Number(obs.lon))) {
      var E = (typeof globalThis !== "undefined" && globalThis.EXO_EPHEMERIS) || null;
      if (!E && typeof require === "function") {
        try { E = require("./exo-ephemeris.js"); } catch (e) { E = null; }
      }
      if (E && typeof E.computeDayEphemeris === "function" && typeof E.formatEphemerisLines === "function") {
        var tz = state && Number.isFinite(state.tzOffsetHours) ? state.tzOffsetHours : undefined;
        ephemerisLines = E.formatEphemerisLines(E.computeDayEphemeris(Number(obs.lat), Number(obs.lon), nowDate, tz));
      }
    }
    return {
      title: "EXOPACE MISSION SITREP",
      generatedAt: nowDate.toISOString(),
      featureCount: items.length,
      ephemerisLines: ephemerisLines,
      sections: sections,
    };
  }

  function triggerDownload(result) {
    try {
      var blob = new Blob([result.text], { type: result.mime });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = result.filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        try { document.body.removeChild(a); } catch (e) { /* ignore */ }
        try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
      }, 300);
    } catch (e) { /* headless fallback */ }
  }

  function populatePrintSheet(state) {
    if (typeof document === "undefined") return;
    var root = document.getElementById("exo-print-sitrep");
    if (!root) return;
    var brief = buildPrintBriefing(state);
    root.textContent = "";
    var hdr = document.createElement("div");
    hdr.className = "exo-print-head";
    var h1 = document.createElement("h1");
    h1.textContent = brief.title;
    var meta = document.createElement("p");
    meta.textContent = "Generated " + brief.generatedAt + " · " + brief.featureCount + " mission items · EXOpace Mission Control (https://exopace.net/mission/)";
    hdr.appendChild(h1);
    hdr.appendChild(meta);
    root.appendChild(hdr);

    if (brief.ephemerisLines && brief.ephemerisLines.length) {
      var eBox = document.createElement("section");
      eBox.className = "exo-print-sec";
      var eH2 = document.createElement("h2");
      eH2.textContent = "SOLAR / LUNAR TACTICAL LIGHTING (OFFLINE)";
      eBox.appendChild(eH2);
      var eUl = document.createElement("ul");
      brief.ephemerisLines.forEach(function (line) {
        var li = document.createElement("li");
        li.textContent = line;
        eUl.appendChild(li);
      });
      eBox.appendChild(eUl);
      root.appendChild(eBox);
    }

    brief.sections.forEach(function (sec) {
      var box = document.createElement("section");
      box.className = "exo-print-sec";
      var h2 = document.createElement("h2");
      h2.textContent = sec.kind.replace(/_/g, " ") + " (" + sec.items.length + ")";
      box.appendChild(h2);
      var ul = document.createElement("ul");
      sec.items.forEach(function (it) {
        var li = document.createElement("li");
        var strong = document.createElement("strong");
        strong.textContent = it.name;
        li.appendChild(strong);
        var coords = " [" + it.lat.toFixed(3) + ", " + it.lon.toFixed(3) + "]";
        li.appendChild(document.createTextNode(coords + (it.description ? (" — " + it.description) : "")));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      root.appendChild(box);
    });
  }

  function bootBrowser() {
    if (typeof document === "undefined") return;
    var btn = document.getElementById("exo-pill-export");
    var panel = document.getElementById("exo-export-panel");
    if (!btn || !panel) return;

    function placePanel() {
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
      if (open) {
        closeOthers();
        placePanel();
      }
      panel.hidden = !open;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    }

    function getState() {
      if (window.EXO_TAK_ZIP && typeof window.EXO_TAK_ZIP.collectLiveState === "function") {
        return window.EXO_TAK_ZIP.collectLiveState();
      }
      return Promise.resolve({ observer: window.EXO_OBSERVER || null, now: Date.now() });
    }

    btn.addEventListener("click", function () {
      openPanel(panel.hidden);
    });

    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest(".exo-export-close")) { openPanel(false); btn.focus(); return; }
      var act = t.closest("[data-export-fmt]");
      if (!act) return;
      var fmt = act.getAttribute("data-export-fmt");
      getState().then(function (state) {
        if (fmt === "geojson") {
          var g = buildGeoJson(state);
          window.EXO_MISSION_EXPORT_LAST = g;
          triggerDownload(g);
        } else if (fmt === "kml") {
          var k = buildKml(state);
          window.EXO_MISSION_EXPORT_LAST = k;
          triggerDownload(k);
        } else if (fmt === "gpx") {
          var x = buildGpx(state);
          window.EXO_MISSION_EXPORT_LAST = x;
          triggerDownload(x);
        } else if (fmt === "print") {
          populatePrintSheet(state);
          openPanel(false);
          if (typeof window.print === "function") window.print();
          return;
        }
        openPanel(false);
      });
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
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootBrowser, { once: true });
    else bootBrowser();
  }

  return {
    escXml: escXml,
    ringCentroid: ringCentroid,
    collectFeatures: collectFeatures,
    buildGeoJson: buildGeoJson,
    buildKml: buildKml,
    buildGpx: buildGpx,
    buildPrintBriefing: buildPrintBriefing,
  };
});
