/* Clean-room, zero-dependency offline Mission Exporters (GeoJSON, KML, GPX) + Printable SITREP.
   Reuses the exact live snapshot structure from EXO_TAK_ZIP.collectLiveState():
   observer, tracked target, alerts, hazards, quakes (with PAGER/MMI/felt), SIGMETs,
   volcanoes, launches, smoke plumes, urgent PIREPs, plus Waves 14-19 layers:
   FAA TFRs, NHC storms/cones, NWS marine warnings, Washington VAAC ash, NGA NAVWARN,
   ECCC Canada alerts, NOAA Tsunami.gov, G-AIRMET, TAF, HMS fires, and NWPS flood gauges.
   Preserves Polygon and LineString geometries in GeoJSON and KML where available.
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

  function closeRing(ring) {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    var out = [];
    for (var i = 0; i < ring.length; i++) {
      var pt = ring[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      var lon = Number(pt[0]), lat = Number(pt[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      out.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
    }
    if (out.length < 3) return null;
    var first = out[0], last = out[out.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]]);
    return out.length >= 4 ? out : null;
  }

  function cleanLine(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return null;
    var out = [];
    for (var i = 0; i < coords.length; i++) {
      var pt = coords[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      var lon = Number(pt[0]), lat = Number(pt[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      out.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
    }
    return out.length >= 2 ? out : null;
  }

  function validGeometry(g) {
    if (!g || typeof g !== "object" || typeof g.type !== "string" || !Array.isArray(g.coordinates)) return null;
    if (g.type === "Point") {
      if (g.coordinates.length >= 2 && Number.isFinite(Number(g.coordinates[0])) && Number.isFinite(Number(g.coordinates[1]))) {
        return { type: "Point", coordinates: [Number(Number(g.coordinates[0]).toFixed(5)), Number(Number(g.coordinates[1]).toFixed(5))] };
      }
      return null;
    }
    if (g.type === "MultiPoint") {
      var pts = cleanLine(g.coordinates);
      return pts ? { type: "MultiPoint", coordinates: pts } : null;
    }
    if (g.type === "LineString") {
      var ln = cleanLine(g.coordinates);
      return ln ? { type: "LineString", coordinates: ln } : null;
    }
    if (g.type === "MultiLineString") {
      var lns = g.coordinates.map(cleanLine).filter(Boolean);
      return lns.length ? { type: "MultiLineString", coordinates: lns } : null;
    }
    if (g.type === "Polygon") {
      var rings = g.coordinates.map(closeRing).filter(Boolean);
      return rings.length ? { type: "Polygon", coordinates: rings } : null;
    }
    if (g.type === "MultiPolygon") {
      var polys = g.coordinates.map(function (poly) {
        if (!Array.isArray(poly)) return null;
        var rs = poly.map(closeRing).filter(Boolean);
        return rs.length ? rs : null;
      }).filter(Boolean);
      return polys.length ? { type: "MultiPolygon", coordinates: polys } : null;
    }
    return null;
  }

  function crossesAntimeridian(ring) {
    if (!Array.isArray(ring) || ring.length < 2) return false;
    for (var i = 1; i < ring.length; i++) {
      var a = ring[i - 1], b = ring[i];
      if (Array.isArray(a) && Array.isArray(b) && Math.abs(Number(b[0]) - Number(a[0])) > 180) return true;
    }
    return false;
  }

  function ringToPolygon(ring) {
    var closed = closeRing(ring);
    if (!closed || crossesAntimeridian(closed)) return null;
    return { type: "Polygon", coordinates: [closed] };
  }

  function quakeImpactParts(eq) {
    if (!eq || typeof eq !== "object") return [];
    var parts = [];
    if (eq.pager) parts.push("PAGER " + String(eq.pager).toUpperCase());
    if (eq.mmi != null && Number.isFinite(Number(eq.mmi))) parts.push("MMI " + Number(eq.mmi).toFixed(1));
    if (eq.felt != null && Number(eq.felt) > 0) parts.push(Number(eq.felt) + " felt");
    if (eq.depthKm != null && Number.isFinite(Number(eq.depthKm))) parts.push("depth " + Number(eq.depthKm).toFixed(1) + " km");
    if (eq.tsunami) parts.push("USGS tsunami flag — check Tsunami.gov");
    return parts;
  }

  function navwarnPriority(w) {
    var cat = String((w && w.category) || "").toUpperCase();
    if (cat === "ROCKET/SPACE" || cat === "ROCKET") return 0;
    if (cat === "MINES/USV" || cat === "MINES") return 1;
    if (cat === "SECURITY") return 2;
    if (cat === "GNSS/AIS" || cat === "GNSS") return 3;
    return 4;
  }

  function collectFeatures(state) {
    state = state || {};
    var features = [];

    function push(id, kind, name, description, lat, lon, extra, geometry) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      features.push({
        id: String(id),
        kind: String(kind),
        name: String(name || kind),
        description: String(description || ""),
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        geometry: validGeometry(geometry),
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
        al.lat, al.lon, { source: al.source || "", severity: al.severity || "" }, al.geometry);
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

    // 5. Earthquakes (top 10, with PAGER/MMI/felt/tsunami flag)
    var quakes = Array.isArray(state.quakes) ? state.quakes : (Array.isArray(state.events) ? state.events : []);
    for (var q = 0; q < Math.min(10, quakes.length); q++) {
      var eq = quakes[q];
      if (!validLatLon(eq)) continue;
      var eqName = eq.mag != null ? ("M" + Number(eq.mag).toFixed(1) + " " + (eq.place || eq.title || "Earthquake")) : (eq.title || "Earthquake");
      var eqDesc = ["USGS M4.5+ earthquake", eqName].concat(quakeImpactParts(eq)).filter(Boolean).join(" · ");
      push("EQ-" + (eq.id || (q + 1)), "EARTHQUAKE", eqName, eqDesc, eq.lat, eq.lon, {
        mag: eq.mag != null ? Number(eq.mag) : null,
        pager: eq.pager || null,
        mmi: eq.mmi != null ? Number(eq.mmi) : null,
        felt: eq.felt != null ? Number(eq.felt) : null,
        tsunamiFlag: Boolean(eq.tsunami),
      });
    }

    // 6. SIGMETs (top 10, preserving Polygon when ring available)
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
        center.lat, center.lon, { hazard: haz, fir: fir },
        sg && Array.isArray(sg.ring) ? ringToPolygon(sg.ring) : null);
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

    // 9. Wildfire Smoke (top 10 Heavy/Medium, preserving Polygon when ring available)
    var smoke = Array.isArray(state.smoke) ? state.smoke : [];
    var smkCount = 0;
    for (var sm = 0; sm < smoke.length && smkCount < 10; sm++) {
      var pl = smoke[sm];
      if (!validLatLon(pl)) continue;
      if (pl.density !== "Heavy" && pl.density !== "Medium") continue;
      smkCount++;
      var smGeom = pl.geometry || (Array.isArray(pl.ring) ? ringToPolygon(pl.ring) : null);
      push("SMOKE-" + (pl.id || smkCount), "SMOKE", "SMK " + pl.density.toUpperCase() + " " + (pl.satellite || "HMS"),
        ["NOAA HMS Smoke", pl.density, pl.satellite || "", pl.startAt || "", pl.endAt || ""].filter(Boolean).join(" · "),
        pl.lat, pl.lon, { density: pl.density }, smGeom);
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

    // 11. Wave 14: FAA TFRs (top 15, preserving Polygon)
    var tfrs = Array.isArray(state.tfrs) ? state.tfrs : [];
    var tfrCount = 0;
    for (var tf = 0; tf < tfrs.length && tfrCount < 15; tf++) {
      var tr = tfrs[tf];
      var tc = (tr && Array.isArray(tr.ring)) ? ringCentroid(tr.ring) : (validLatLon(tr) ? { lat: Number(tr.lat), lon: Number(tr.lon) } : null);
      if (!tc) continue;
      tfrCount++;
      var tfrGeom = tr && tr.geometry ? tr.geometry : (tr && Array.isArray(tr.ring) ? ringToPolygon(tr.ring) : null);
      push("TFR-" + (tr.notam || tr.id || tfrCount), "TFR", "TFR " + (tr.notam || tr.type || tfrCount),
        ["FAA TFR", tr.notam || "", tr.type || "", tr.state || "", tr.description ? String(tr.description).slice(0, 140) : ""].filter(Boolean).join(" · "),
        tc.lat, tc.lon, { notam: tr.notam || "", type: tr.type || "", state: tr.state || "" }, tfrGeom);
    }

    // 12. Wave 14: NHC Tropical Cyclones & Cones/Tracks
    var storms = Array.isArray(state.storms) ? state.storms : [];
    for (var st = 0; st < Math.min(10, storms.length); st++) {
      var stm = storms[st];
      if (!validLatLon(stm)) continue;
      push("NHC-" + (stm.id || stm.binNumber || (st + 1)), "NHC_STORM",
        (stm.classificationLabel || stm.classification || "Cyclone") + " " + (stm.name || ""),
        ["NOAA NHC", stm.name || "", stm.intensityKt != null ? (stm.intensityKt + " kt") : "", stm.pressureMb != null ? (stm.pressureMb + " mb") : ""].filter(Boolean).join(" · "),
        stm.lat, stm.lon, { binNumber: stm.binNumber || "", intensityKt: stm.intensityKt != null ? stm.intensityKt : null }, stm.geometry || null);
    }
    var stormFeatures = Array.isArray(state.stormFeatures) ? state.stormFeatures : [];
    for (var sf = 0; sf < Math.min(15, stormFeatures.length); sf++) {
      var sfeat = stormFeatures[sf];
      var sg2 = validGeometry(sfeat && sfeat.geometry);
      if (!sg2) continue;
      var sc = null;
      if (sg2.type === "Polygon") sc = ringCentroid(sg2.coordinates[0]);
      else if (sg2.type === "LineString" && sg2.coordinates.length) {
        var midS = sg2.coordinates[Math.floor(sg2.coordinates.length / 2)];
        sc = { lat: midS[1], lon: midS[0] };
      }
      if (!sc) continue;
      var sp = (sfeat && sfeat.properties) || {};
      push("NHC-GEOM-" + (sf + 1), "NHC_STORM",
        (sp.stormName || sp.STORMNAME || "NHC") + " " + (sp.kind || sg2.type),
        ["NOAA NHC " + (sp.kind || sg2.type), sp.stormName || sp.STORMNAME || ""].filter(Boolean).join(" · "),
        sc.lat, sc.lon, { geomKind: sp.kind || sg2.type }, sg2);
    }

    // 13. Wave 15: NWS Marine Warnings (top 15)
    var marine = Array.isArray(state.marineWarnings) ? state.marineWarnings : [];
    var marCount = 0;
    for (var mr = 0; mr < marine.length && marCount < 15; mr++) {
      var mw = marine[mr];
      if (!validLatLon(mw)) continue;
      marCount++;
      push("MAR-" + (mw.id || marCount), "MARINE_WARNING", mw.event || "Marine Warning",
        ["NWS Marine Warning", mw.severity || "", mw.event || "", mw.areaDesc ? String(mw.areaDesc).slice(0, 120) : ""].filter(Boolean).join(" · "),
        mw.lat, mw.lon, { severity: mw.severity || "", event: mw.event || "" }, mw.geometry || null);
    }

    // 14. Wave 15: Washington VAAC Volcanic Ash Advisories (up to 10)
    var vaacList = Array.isArray(state.vaac) ? state.vaac : [];
    for (var va = 0; va < Math.min(10, vaacList.length); va++) {
      var vad = vaacList[va];
      if (!validLatLon(vad)) continue;
      var vaGeom = vad.geometry || (Array.isArray(vad.polygons) && vad.polygons.length && Array.isArray(vad.polygons[0].ring) ? ringToPolygon(vad.polygons[0].ring) : null);
      push("VAAC-" + (vad.id || vad.volcanoNumber || (va + 1)), "VAAC_ASH",
        "VAAC " + (vad.volcanoName || "Volcanic Ash"),
        ["Washington VAAC Ash", vad.volcanoName || "", vad.advisoryNumber ? ("Adv " + vad.advisoryNumber) : "", vad.maxFl || ""].filter(Boolean).join(" · "),
        vad.lat, vad.lon, { volcanoNumber: vad.volcanoNumber || "", maxFl: vad.maxFl || "" }, vaGeom);
    }

    // 15. Wave 16: NGA NAVWARN (top 20, preserving Polygon/MultiPolygon/LineString/MultiPoint/Point)
    var navwarns = Array.isArray(state.navwarn) ? state.navwarn.slice() : [];
    navwarns.sort(function (x, y) { return navwarnPriority(x) - navwarnPriority(y); });
    var navCount = 0;
    for (var nw = 0; nw < navwarns.length && navCount < 20; nw++) {
      var nwi = navwarns[nw];
      if (!validLatLon(nwi)) continue;
      navCount++;
      push("NAV-" + (nwi.id || nwi.msgNumber || navCount), "NAVWARN",
        (nwi.category || "NAVWARN") + " " + (nwi.msgNumber || nwi.navArea || ""),
        ["NGA NAVWARN", nwi.category || "", nwi.navArea || "", nwi.summary ? String(nwi.summary).slice(0, 140) : ""].filter(Boolean).join(" · "),
        nwi.lat, nwi.lon, { category: nwi.category || "", navArea: nwi.navArea || "" }, nwi.geometry || null);
    }

    // 16. Wave 16: Environment Canada Alerts (top 15, preserving Polygon/MultiPolygon)
    var caAlerts = Array.isArray(state.caAlerts) ? state.caAlerts : [];
    var caCount = 0;
    for (var ca = 0; ca < caAlerts.length && caCount < 15; ca++) {
      var cal = caAlerts[ca];
      if (!validLatLon(cal)) continue;
      caCount++;
      push("CA-" + (cal.id || caCount), "CA_ALERT", cal.title || cal.alertName || "ECCC Alert",
        ["Environment Canada", cal.severityLabel || cal.alertType || "", cal.province || "", cal.title || ""].filter(Boolean).join(" · "),
        cal.lat, cal.lon, { alertType: cal.alertType || "", province: cal.province || "" }, cal.geometry || null);
    }

    // 17. Wave 17: Active NOAA Tsunami.gov Bulletins
    var tsuList = (state.tsunami && Array.isArray(state.tsunami.active)) ? state.tsunami.active
      : (Array.isArray(state.tsunami) ? state.tsunami : []);
    for (var ts = 0; ts < Math.min(10, tsuList.length); ts++) {
      var tb = tsuList[ts];
      if (!validLatLon(tb)) continue;
      push("TSU-" + (tb.id || tb.center || (ts + 1)), "TSUNAMI",
        "TSUNAMI " + (tb.category || tb.event || "BULLETIN"),
        ["NOAA Tsunami.gov", tb.center || "", tb.category || "", tb.headline || tb.title || ""].filter(Boolean).join(" · "),
        tb.lat, tb.lon, { center: tb.center || "", category: tb.category || "" }, tb.geometry || null);
    }

    // 18. Wave 18: G-AIRMETs (top 15, preserving Polygon areas and LineString freezing-level contours)
    var gairmets = Array.isArray(state.gairmets) ? state.gairmets : [];
    var gaCount = 0;
    for (var ga = 0; ga < gairmets.length && gaCount < 15; ga++) {
      var gi = gairmets[ga];
      var gaGeom = null;
      var gaCenter = null;
      if (gi && gi.kind === "line" && Array.isArray(gi.lines) && gi.lines.length) {
        var validLines = gi.lines.map(cleanLine).filter(Boolean);
        if (validLines.length === 1) gaGeom = { type: "LineString", coordinates: validLines[0] };
        else if (validLines.length > 1) gaGeom = { type: "MultiLineString", coordinates: validLines };
        if (validLines.length) {
          var midG = validLines[0][Math.floor(validLines[0].length / 2)];
          gaCenter = { lat: midG[1], lon: midG[0] };
        }
      } else if (gi && Array.isArray(gi.rings) && gi.rings.length) {
        var validRings = gi.rings.map(closeRing).filter(Boolean);
        if (validRings.length === 1) gaGeom = { type: "Polygon", coordinates: [validRings[0]] };
        else if (validRings.length > 1) gaGeom = { type: "MultiPolygon", coordinates: validRings.map(function (r) { return [r]; }) };
        if (validRings.length) gaCenter = ringCentroid(validRings[0]);
      } else if (validLatLon(gi)) {
        gaCenter = { lat: Number(gi.lat), lon: Number(gi.lon) };
      }
      if (!gaCenter) continue;
      gaCount++;
      push("GAIR-" + (gi.id || gaCount), "GAIRMET", "G-AIRMET " + (gi.label || gi.hazard || ""),
        ["NOAA AWC G-AIRMET", gi.name || gi.hazard || "", gi.levels || "", gi.dueTo || ""].filter(Boolean).join(" · "),
        gaCenter.lat, gaCenter.lon, { hazard: gi.hazard || "", geomKind: gi.kind || "area", levels: gi.levels || "" }, gaGeom);
    }

    // 19. Wave 18: TAF Forecasts (top 15)
    var tafs = Array.isArray(state.tafs) ? state.tafs : [];
    for (var ta = 0; ta < Math.min(15, tafs.length); ta++) {
      var ti = tafs[ta];
      if (!validLatLon(ti)) continue;
      push("TAF-" + (ti.id || (ta + 1)), "TAF", "TAF " + (ti.id || "") + (ti.cat ? (" " + ti.cat) : ""),
        ["NOAA AWC TAF", ti.id || "", ti.cat || "", ti.groups ? (ti.groups + " periods") : "", ti.raw ? String(ti.raw).slice(0, 120) : ""].filter(Boolean).join(" · "),
        ti.lat, ti.lon, { icao: ti.id || "", cat: ti.cat || "", groups: ti.groups || 0 });
    }

    // 20. Wave 19: NOAA HMS Fire Detections (top 20 highest-FRP when loaded)
    var hmsFires = Array.isArray(state.hmsFires) ? state.hmsFires : [];
    for (var hf = 0; hf < Math.min(20, hmsFires.length); hf++) {
      var fi = hmsFires[hf];
      if (!validLatLon(fi)) continue;
      var frpLabel = fi.frp != null ? ("FRP " + fi.frp + " MW") : "FRP unknown";
      push(fi.id || ("HMSF-" + (hf + 1)), "HMS_FIRE", "HMS Fire " + (fi.satellite || "NOAA") + " (" + frpLabel + ")",
        ["NOAA/NESDIS HMS Fire", fi.satellite || "", fi.method || "", frpLabel, fi.yearDay ? ("DOY " + fi.yearDay) : "", fi.time || ""].filter(Boolean).join(" · "),
        fi.lat, fi.lon, { satellite: fi.satellite || "", method: fi.method || "", frp: fi.frp != null ? fi.frp : null });
    }

    // 21. Wave 19: NWPS National Flood Gauges (top 20 highest-severity when loaded)
    var floodNat = Array.isArray(state.floodNational) ? state.floodNational : [];
    for (var fn = 0; fn < Math.min(20, floodNat.length); fn++) {
      var fg = floodNat[fn];
      if (!validLatLon(fg)) continue;
      var stageTxt = fg.stage != null ? (fg.stage + " " + (fg.units || "ft")) : "";
      push(fg.id || ("NWPS-" + (fn + 1)), "FLOOD_GAUGE",
        (fg.status ? fg.status.toUpperCase() : "FLOOD") + " " + (fg.location || fg.lid || "Gauge") + (fg.state ? (", " + fg.state) : ""),
        ["NOAA NWPS Flood Gauge", fg.status || "", fg.lid || "", stageTxt, fg.waterbody || "", fg.time || ""].filter(Boolean).join(" · "),
        fg.lat, fg.lon, { lid: fg.lid || "", status: fg.status || "", stage: fg.stage != null ? fg.stage : null });
    }

    // 22. NOAA SPC outlooks, active watches, and mesoscale discussions
    var spcItems = Array.isArray(state.spcItems) ? state.spcItems : [];
    spcItems.forEach(function (it, i) {
      if (!it || !Array.isArray(it.rings)) return;
      var rings = it.rings.map(closeRing).filter(function (r) { return r && !crossesAntimeridian(r); });
      if (!rings.length) return;
      var center = ringCentroid(rings[0]);
      if (!validLatLon(center)) return;
      var kind = it.product === "watch" ? "SPC_WATCH" : it.product === "md" ? "SPC_MD" : "SPC_OUTLOOK";
      var geometry = rings.length === 1 ? { type: "Polygon", coordinates: [rings[0]] } :
        { type: "MultiPolygon", coordinates: rings.map(function (r) { return [r]; }) };
      push(it.id || ("SPC-" + (i + 1)), kind,
        "SPC " + (kind === "SPC_OUTLOOK" ? "Day " + it.day + " " : "") + (it.name || it.label || "area"),
        ["NOAA/NWS SPC", it.stale ? "STALE" : "", it.valid ? "Valid " + it.valid : "", it.expire ? "Expires " + it.expire : "", it.sourceUrl || ""].filter(Boolean).join(" · "),
        center.lat, center.lon,
        { product: it.product || "", day: it.day || null, label: it.label || "", valid: it.valid || null, expire: it.expire || null, stale: !!it.stale, sourceUrl: it.sourceUrl || null },
        geometry);
    });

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
          geometry: it.geometry || { type: "Point", coordinates: [it.lon, it.lat] },
          properties: Object.assign({}, it.props, {
            id: it.id,
            kind: it.kind,
            name: it.name,
            description: it.description,
          }),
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

  function kmlCoords(pts) {
    return pts.map(function (p) { return p[0] + "," + p[1] + ",0"; }).join(" ");
  }

  function kmlPolygonXml(rings) {
    var xml = "<Polygon><outerBoundaryIs><LinearRing><coordinates>" + kmlCoords(rings[0]) + "</coordinates></LinearRing></outerBoundaryIs>";
    for (var i = 1; i < rings.length; i++) {
      xml += "<innerBoundaryIs><LinearRing><coordinates>" + kmlCoords(rings[i]) + "</coordinates></LinearRing></innerBoundaryIs>";
    }
    return xml + "</Polygon>";
  }

  function kmlGeometryXml(it) {
    var g = it.geometry;
    if (!g) return "<Point><coordinates>" + it.lon + "," + it.lat + ",0</coordinates></Point>";
    if (g.type === "Point") return "<Point><coordinates>" + g.coordinates[0] + "," + g.coordinates[1] + ",0</coordinates></Point>";
    if (g.type === "LineString") return "<LineString><coordinates>" + kmlCoords(g.coordinates) + "</coordinates></LineString>";
    if (g.type === "Polygon") return kmlPolygonXml(g.coordinates);
    if (g.type === "MultiPoint") {
      return "<MultiGeometry>" + g.coordinates.map(function (p) {
        return "<Point><coordinates>" + p[0] + "," + p[1] + ",0</coordinates></Point>";
      }).join("") + "</MultiGeometry>";
    }
    if (g.type === "MultiLineString") {
      return "<MultiGeometry>" + g.coordinates.map(function (ln) {
        return "<LineString><coordinates>" + kmlCoords(ln) + "</coordinates></LineString>";
      }).join("") + "</MultiGeometry>";
    }
    if (g.type === "MultiPolygon") {
      return "<MultiGeometry>" + g.coordinates.map(kmlPolygonXml).join("") + "</MultiGeometry>";
    }
    return "<Point><coordinates>" + it.lon + "," + it.lat + ",0</coordinates></Point>";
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
      lines.push('    <Placemark id="' + escXml(it.id) + '">');
      lines.push("      <name>" + escXml("[" + it.kind + "] " + it.name) + "</name>");
      lines.push("      <description>" + escXml(it.description) + "</description>");
      lines.push("      " + kmlGeometryXml(it));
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
    var order = [
      "OBSERVER", "TARGET", "TSUNAMI", "ALERT", "CA_ALERT", "NHC_STORM", "MARINE_WARNING",
      "NAVWARN", "TFR", "PIREP_URGENT", "SIGMET", "GAIRMET", "TAF", "VAAC_ASH",
      "SPC_WATCH", "SPC_MD", "SPC_OUTLOOK",
      "VOLCANO", "EARTHQUAKE", "FLOOD_GAUGE", "HAZARD", "SMOKE", "HMS_FIRE", "LAUNCH",
    ];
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
    var tsunamiLine = "";
    if (state && state.tsunami && typeof state.tsunami === "object") {
      var tsuStatus = String(state.tsunami.status || "").toUpperCase();
      var tsuActive = Array.isArray(state.tsunami.active) ? state.tsunami.active.length : (Number(state.tsunami.activeCount) || 0);
      tsunamiLine = "NOAA Tsunami.gov: " + (tsuStatus || "UNKNOWN") + " (" + tsuActive + " active bulletins)";
    }
    return {
      title: "EXOPACE MISSION SITREP",
      generatedAt: nowDate.toISOString(),
      featureCount: items.length,
      tsunamiLine: tsunamiLine,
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
    meta.textContent = "Generated " + brief.generatedAt + " · " + brief.featureCount + " mission items" +
      (brief.tsunamiLine ? (" · " + brief.tsunamiLine) : "") +
      " · EXOpace Mission Control (https://exopace.net/mission/)";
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
        ["exo-mar-panel", "exo-mar"],
        ["exo-nav-panel", "exo-nav"],
        ["exo-volc-panel", "exo-volc"],
        ["exo-smk-panel", "exo-smk"],
        ["exo-fld-panel", "exo-fld"],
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
