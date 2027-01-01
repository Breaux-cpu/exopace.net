/* Clean-room, zero-dependency browser TAK Data Package (.zip) exporter.
   - Stored-ZIP (method 0), IEEE 802.3 CRC-32, UTF-8 general purpose bit 11 (0x0800), DOS timestamps.
   - MANIFEST/manifest.xml (TAK MissionPackageManifest v2) + cot/*.cot (all 12 MITRE CoT v2.0 required fields).
   - Verified CoT types ONLY via EXO_COT: a-f-G-U-C observer, a-u-A aircraft, b-m-p-s-m spot markers.
   - Antimeridian-safe circular-mean centroids for SIGMET/airspace polygon rings.
   Works in browser (window.EXO_TAK_ZIP) and Node tests (module.exports). */
(function (root, factory) {
  var cot = (typeof module === "object" && module.exports) ? require("./exo-cot.js") : (root && root.EXO_COT);
  var api = factory(cot);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_TAK_ZIP = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (COT) {
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes || ""));
    var c = 0xffffffff;
    for (var i = 0; i < arr.length; i++) {
      c = CRC_TABLE[(c ^ arr[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(when) {
    var d = when instanceof Date && Number.isFinite(when.getTime()) ? when : new Date();
    var yr = Math.max(1980, Math.min(2107, d.getUTCFullYear()));
    var time = ((d.getUTCHours() & 0x1f) << 11) | ((d.getUTCMinutes() & 0x3f) << 5) | ((d.getUTCSeconds() >> 1) & 0x1f);
    var date = (((yr - 1980) & 0x7f) << 9) | (((d.getUTCMonth() + 1) & 0x0f) << 5) | (d.getUTCDate() & 0x1f);
    return { time: time, date: date };
  }

  /* entries: [{ name: string, data: string | Uint8Array }] -> Uint8Array */
  function buildStoredZip(entries, when) {
    var list = Array.isArray(entries) ? entries : [];
    var enc = new TextEncoder();
    var dt = dosDateTime(when);
    var parts = [];
    var central = [];
    var offset = 0;

    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!e || !e.name) continue;
      var nameBytes = enc.encode(String(e.name));
      var dataBytes = e.data instanceof Uint8Array ? e.data : enc.encode(String(e.data == null ? "" : e.data));
      var crc = crc32(dataBytes);

      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 bit 11
      lv.setUint16(8, 0, true);      // Method 0: stored
      lv.setUint16(10, dt.time, true);
      lv.setUint16(12, dt.date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, dataBytes.length, true);
      lv.setUint32(22, dataBytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true); // UTF-8 bit 11
      cv.setUint16(10, 0, true);     // Method 0: stored
      cv.setUint16(12, dt.time, true);
      cv.setUint16(14, dt.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, dataBytes.length, true);
      cv.setUint32(24, dataBytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      parts.push(lh, dataBytes);
      central.push(ch);
      offset += lh.length + dataBytes.length;
    }

    var cdSize = 0;
    for (var j = 0; j < central.length; j++) cdSize += central[j].length;

    var end = new Uint8Array(22);
    var ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, central.length, true);
    ev.setUint16(10, central.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    var out = new Uint8Array(offset + cdSize + 22);
    var pos = 0;
    for (var p = 0; p < parts.length; p++) { out.set(parts[p], pos); pos += parts[p].length; }
    for (var c = 0; c < central.length; c++) { out.set(central[c], pos); pos += central[c].length; }
    out.set(end, pos);
    return out;
  }

  /* Antimeridian-safe circular-mean centroid for polygon rings.
     Accepts [[lon, lat], ...] or [{ lon, lat }, ...]. Ignores duplicated closing vertex if present. */
  function ringCentroid(ring) {
    if (!Array.isArray(ring) || !ring.length) return null;
    var pts = [];
    for (var i = 0; i < ring.length; i++) {
      var item = ring[i];
      var lon = Array.isArray(item) ? Number(item[0]) : Number(item && (item.lon != null ? item.lon : item.lng));
      var lat = Array.isArray(item) ? Number(item[1]) : Number(item && item.lat);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) continue;
      while (lon > 180) lon -= 360;
      while (lon < -180) lon += 360;
      pts.push([lon, lat]);
    }
    if (!pts.length) return null;
    if (pts.length > 1) {
      var first = pts[0];
      var last = pts[pts.length - 1];
      if (Math.abs(first[0] - last[0]) < 1e-6 && Math.abs(first[1] - last[1]) < 1e-6) {
        pts.pop();
      }
    }
    var sinSum = 0;
    var cosSum = 0;
    var latSum = 0;
    var RAD = Math.PI / 180;
    for (var j = 0; j < pts.length; j++) {
      var rLon = pts[j][0] * RAD;
      sinSum += Math.sin(rLon);
      cosSum += Math.cos(rLon);
      latSum += pts[j][1];
    }
    var meanLat = Math.max(-90, Math.min(90, latSum / pts.length));
    var meanLon = (Math.abs(sinSum) < 1e-12 && Math.abs(cosSum) < 1e-12)
      ? pts[0][0]
      : (Math.atan2(sinSum, cosSum) / RAD);
    return {
      lat: Math.round(meanLat * 1e5) / 1e5,
      lon: Math.round(meanLon * 1e5) / 1e5,
    };
  }

  function sigmetPriority(s) {
    var h = String((s && s.hazard) || "").toUpperCase();
    if (h === "VA" || h === "ASH" || h.indexOf("VOLCANIC") !== -1) return 0;
    if (s && (s.kind === "ISIGMET" || s.kind === "SIGMET")) return 1;
    return 2;
  }

  function escapeXml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function stampFor(when) {
    var d = when instanceof Date && Number.isFinite(when.getTime()) ? when : new Date();
    return d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + "-" + pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + "Z";
  }

  function validLatLon(obj) {
    if (!obj || typeof obj !== "object") return false;
    var present = function (v) {
      return (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "");
    };
    if (!present(obj.lat) || !present(obj.lon)) return false;
    var lat = Number(obj.lat);
    var lon = Number(obj.lon);
    return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  function buildManifestXml(uid, name, cotPaths) {
    var lines = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<MissionPackageManifest version="2">',
      '  <Configuration>',
      '  <Configuration>',
      '    <Parameter name="uid" value="' + escapeXml(uid) + '" />',
      '    <Parameter name="name" value="' + escapeXml(name) + '" />',
      '    <Parameter name="onReceiveImport" value="true" />',
      '    <Parameter name="onReceiveDelete" value="false" />',
      '  </Configuration>',
      '  <Contents>',
    ];
    for (var i = 0; i < cotPaths.length; i++) {
      lines.push('    <Content ignore="false" zipEntry="' + escapeXml(cotPaths[i]) + '" />');
    }
    lines.push('  </Contents>');
    lines.push('</MissionPackageManifest>');
    return lines.join("\n") + "\n";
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

  function gairmetCenter(it) {
    if (!it) return null;
    if (validLatLon(it)) return { lat: Number(it.lat), lon: Number(it.lon) };
    if (Array.isArray(it.rings) && it.rings.length && Array.isArray(it.rings[0])) return ringCentroid(it.rings[0]);
    if (Array.isArray(it.lines) && it.lines.length && Array.isArray(it.lines[0]) && it.lines[0].length) {
      var ln = it.lines[0];
      var mid = ln[Math.floor(ln.length / 2)];
      if (Array.isArray(mid) && mid.length >= 2 && Number.isFinite(Number(mid[0])) && Number.isFinite(Number(mid[1]))) {
        return { lat: Number(mid[1]), lon: Number(mid[0]) };
      }
    }
    return null;
  }

  function buildTakPackage(state) {
    var cotApi = (state && state.cot) || COT || (typeof window !== "undefined" && window.EXO_COT);
    if (!cotApi) throw new Error("EXO_COT is required to build TAK Data Package");
    state = state || {};
    var nowMs = state.now != null ? (state.now instanceof Date ? state.now.getTime() : Number(state.now)) : Date.now();
    if (!Number.isFinite(nowMs)) nowMs = Date.now();
    var nowDate = new Date(nowMs);
    var stamp = stampFor(nowDate);

    var cotEntries = [];
    var seenNames = {};
    function addCot(res) {
      if (!res || !res.xml || !res.uid) return;
      var fname = String(res.uid || "ITEM").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") + ".cot";
      var path = "cot/" + fname;
      if (seenNames[path]) return;
      seenNames[path] = true;
      cotEntries.push({ name: path, data: res.xml, uid: res.uid, type: res.type });
    }

    // 1. Observer
    addCot(cotApi.forObserver(Object.assign({}, state.observer || {}, { now: nowMs })));

    // 2. Tracked/selected target
    if (state.target && validLatLon(state.target)) {
      addCot(cotApi.buildFromState({ target: state.target, now: nowMs }));
    }

    // 3. Top 5 live alerts
    var alerts = Array.isArray(state.alerts) ? state.alerts.filter(validLatLon) : [];
    for (var a = 0; a < Math.min(5, alerts.length); a++) {
      var al = alerts[a];
      if (!validLatLon(al)) continue;
      addCot(cotApi.forSpot({
        kind: "ALRT",
        id: al.id || ("A" + (a + 1)),
        title: al.title || al.event || "Alert",
        lat: al.lat,
        lon: al.lon,
        remarks: [al.source, al.severity, al.title || al.event].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 4. Top 5 hazards
    var hazards = Array.isArray(state.hazards) ? state.hazards : [];
    for (var h = 0; h < Math.min(5, hazards.length); h++) {
      var hz = hazards[h];
      if (!validLatLon(hz)) continue;
      addCot(cotApi.forSpot({
        kind: "HAZ",
        id: hz.id || ("H" + (h + 1)),
        title: hz.title || "Hazard",
        lat: hz.lat,
        lon: hz.lon,
        remarks: [hz.categoryTitle || "NASA EONET natural hazard", hz.title].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 5. Top 5 earthquakes (with PAGER/MMI/felt/honest tsunami flag)
    var quakes = Array.isArray(state.quakes) ? state.quakes : (Array.isArray(state.events) ? state.events : []);
    for (var q = 0; q < Math.min(5, quakes.length); q++) {
      var eq = quakes[q];
      if (!validLatLon(eq)) continue;
      var eqTitle = eq.mag != null ? ("M" + Number(eq.mag).toFixed(1) + " " + (eq.place || eq.title || "Earthquake")) : (eq.title || "Earthquake");
      var eqRemarks = ["USGS M4.5+ earthquake", eqTitle].concat(quakeImpactParts(eq)).filter(Boolean).join(" · ");
      addCot(cotApi.forSpot({
        kind: "EQ",
        id: eq.id || ("Q" + (q + 1)),
        title: eqTitle,
        lat: eq.lat,
        lon: eq.lon,
        remarks: eqRemarks,
        now: nowMs,
      }));
    }

    // 6. Top 5 priority SIGMETs (Volcanic Ash first, antimeridian-safe circular-mean centroids)
    var sigmets = Array.isArray(state.sigmets) ? state.sigmets.slice() : [];
    sigmets.sort(function (x, y) { return sigmetPriority(x) - sigmetPriority(y); });
    var sigCount = 0;
    for (var s = 0; s < sigmets.length && sigCount < 5; s++) {
      var sg = sigmets[s];
      var center = (sg && Array.isArray(sg.ring)) ? ringCentroid(sg.ring) : (validLatLon(sg) ? { lat: Number(sg.lat), lon: Number(sg.lon) } : null);
      if (!center) continue;
      sigCount++;
      var hazLabel = (sg.hazard || "SIGMET").toUpperCase();
      var fir = sg.firId || sg.series || sg.id || ("S" + sigCount);
      addCot(cotApi.forSpot({
        kind: "SIGMET",
        id: sg.id || ("S" + sigCount),
        title: hazLabel + " " + fir,
        lat: center.lat,
        lon: center.lon,
        remarks: [sg.kind || "SIGMET", hazLabel, sg.firName || sg.firId || "", sg.raw ? String(sg.raw).slice(0, 140) : ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 7. Elevated volcanoes
    var volcanoes = Array.isArray(state.volcanoes) ? state.volcanoes : [];
    for (var v = 0; v < Math.min(10, volcanoes.length); v++) {
      var vc = volcanoes[v];
      if (!validLatLon(vc)) continue;
      addCot(cotApi.forSpot({
        kind: "VOLC",
        id: vc.vnum || ("V" + (v + 1)),
        title: vc.name + " " + (vc.colorCode || ""),
        lat: vc.lat,
        lon: vc.lon,
        remarks: ["USGS Volcano", vc.colorCode + "/" + vc.alertLevel, vc.region, vc.synopsis].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 8. Top 5 upcoming launch pads
    var launches = Array.isArray(state.launches) ? state.launches : [];
    var lnchCount = 0;
    for (var l = 0; l < launches.length && lnchCount < 5; l++) {
      var ln = launches[l];
      if (!validLatLon(ln)) continue;
      lnchCount++;
      addCot(cotApi.forSpot({
        kind: "LNCH",
        id: ln.id ? String(ln.id).slice(0, 12) : ("L" + lnchCount),
        title: ln.rocket || ln.name || "Launch Pad",
        lat: ln.lat,
        lon: ln.lon,
        remarks: ["Orbital Launch", ln.name, ln.padName, ln.net || "TBD", ln.statusAbbrev || ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 9. Top 5 Heavy/Medium NOAA HMS wildfire smoke plumes
    var smokePlumes = Array.isArray(state.smoke) ? state.smoke : [];
    var smkCount = 0;
    for (var sm = 0; sm < smokePlumes.length && smkCount < 5; sm++) {
      var pl = smokePlumes[sm];
      if (!validLatLon(pl)) continue;
      if (pl.density !== "Heavy" && pl.density !== "Medium") continue;
      smkCount++;
      addCot(cotApi.forSpot({
        kind: "SMOKE",
        id: pl.id || ("SMK" + smkCount),
        title: "SMK " + pl.density.toUpperCase() + " " + (pl.satellite || "HMS"),
        lat: pl.lat,
        lon: pl.lon,
        remarks: ["NOAA HMS Smoke", pl.density, pl.satellite || "", pl.startAt || "", pl.endAt || ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 10. Top 5 Urgent PIREPs (UUA)
    var pireps = Array.isArray(state.pireps) ? state.pireps : [];
    var prpCount = 0;
    for (var pr = 0; pr < pireps.length && prpCount < 5; pr++) {
      var up = pireps[pr];
      if (!validLatLon(up) || !up.urgent) continue;
      prpCount++;
      addCot(cotApi.forSpot({
        kind: "PIREP",
        id: up.id || ("UUA" + prpCount),
        title: "UUA " + (up.station || "AWC") + (up.altitudeLabel ? (" " + up.altitudeLabel) : ""),
        lat: up.lat,
        lon: up.lon,
        remarks: ["Urgent PIREP", up.aircraft || "", up.hazard || "", up.raw ? String(up.raw).slice(0, 140) : ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 11. Wave 14: Top 5 FAA TFRs
    var tfrs = Array.isArray(state.tfrs) ? state.tfrs : [];
    var tfrCount = 0;
    for (var tf = 0; tf < tfrs.length && tfrCount < 5; tf++) {
      var tr = tfrs[tf];
      var tc = (tr && Array.isArray(tr.ring)) ? ringCentroid(tr.ring) : (validLatLon(tr) ? { lat: Number(tr.lat), lon: Number(tr.lon) } : null);
      if (!tc) continue;
      tfrCount++;
      addCot(cotApi.forSpot({
        kind: "TFR",
        id: tr.notam || tr.id || ("TFR" + tfrCount),
        title: "TFR " + (tr.notam || tr.type || tfrCount),
        lat: tc.lat,
        lon: tc.lon,
        remarks: ["FAA TFR", tr.notam || "", tr.type || "", tr.state || "", tr.description ? String(tr.description).slice(0, 120) : ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 12. Wave 14: Active NHC Tropical Cyclones
    var storms = Array.isArray(state.storms) ? state.storms : [];
    for (var st = 0; st < Math.min(5, storms.length); st++) {
      var stm = storms[st];
      if (!validLatLon(stm)) continue;
      addCot(cotApi.forSpot({
        kind: "NHC",
        id: stm.id || stm.binNumber || ("NHC" + (st + 1)),
        title: (stm.classificationLabel || stm.classification || "Cyclone") + " " + (stm.name || ""),
        lat: stm.lat,
        lon: stm.lon,
        remarks: ["NOAA NHC", stm.name || "", stm.intensityKt != null ? (stm.intensityKt + " kt") : "", stm.pressureMb != null ? (stm.pressureMb + " mb") : ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 13. Wave 15: Top 5 NWS Marine Warnings
    var marine = Array.isArray(state.marineWarnings) ? state.marineWarnings : [];
    var marCount = 0;
    for (var mr = 0; mr < marine.length && marCount < 5; mr++) {
      var mw = marine[mr];
      if (!validLatLon(mw)) continue;
      marCount++;
      addCot(cotApi.forSpot({
        kind: "MARINE",
        id: mw.id || ("MAR" + marCount),
        title: mw.event || "Marine Warning",
        lat: mw.lat,
        lon: mw.lon,
        remarks: ["NWS Marine Warning", mw.severity || "", mw.event || "", mw.areaDesc ? String(mw.areaDesc).slice(0, 100) : ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 14. Wave 15: Washington VAAC Volcanic Ash Advisories
    var vaacList = Array.isArray(state.vaac) ? state.vaac : [];
    for (var va = 0; va < Math.min(5, vaacList.length); va++) {
      var vad = vaacList[va];
      if (!validLatLon(vad)) continue;
      addCot(cotApi.forSpot({
        kind: "VAAC",
        id: vad.id || vad.volcanoNumber || ("VAAC" + (va + 1)),
        title: "VAAC " + (vad.volcanoName || "Volcanic Ash"),
        lat: vad.lat,
        lon: vad.lon,
        remarks: ["Washington VAAC Ash", vad.volcanoName || "", vad.advisoryNumber ? ("Adv " + vad.advisoryNumber) : "", vad.maxFl || ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 15. Wave 16: Top 5 Priority NGA NAVWARNs
    var navwarns = Array.isArray(state.navwarn) ? state.navwarn.slice() : [];
    navwarns.sort(function (x, y) { return navwarnPriority(x) - navwarnPriority(y); });
    var navCount = 0;
    for (var nw = 0; nw < navwarns.length && navCount < 5; nw++) {
      var nwi = navwarns[nw];
      if (!validLatLon(nwi)) continue;
      navCount++;
      addCot(cotApi.forSpot({
        kind: "NAVWARN",
        id: nwi.id || nwi.msgNumber || ("NAV" + navCount),
        title: (nwi.category || "NAVWARN") + " " + (nwi.msgNumber || nwi.navArea || ""),
        lat: nwi.lat,
        lon: nwi.lon,
        remarks: ["NGA NAVWARN", nwi.category || "", nwi.navArea || "", nwi.summary ? String(nwi.summary).slice(0, 120) : ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 16. Wave 16: Top 5 Environment Canada Alerts
    var caAlerts = Array.isArray(state.caAlerts) ? state.caAlerts : [];
    var caCount = 0;
    for (var ca = 0; ca < caAlerts.length && caCount < 5; ca++) {
      var cal = caAlerts[ca];
      if (!validLatLon(cal)) continue;
      caCount++;
      addCot(cotApi.forSpot({
        kind: "CAALRT",
        id: cal.id || ("CA" + caCount),
        title: cal.title || cal.alertName || "ECCC Alert",
        lat: cal.lat,
        lon: cal.lon,
        remarks: ["Environment Canada", cal.severityLabel || cal.alertType || "", cal.province || "", cal.title || ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 17. Wave 17: Active NOAA Tsunami.gov Bulletins
    var tsuList = (state.tsunami && Array.isArray(state.tsunami.active)) ? state.tsunami.active
      : (Array.isArray(state.tsunami) ? state.tsunami : []);
    for (var ts = 0; ts < Math.min(5, tsuList.length); ts++) {
      var tb = tsuList[ts];
      if (!validLatLon(tb)) continue;
      addCot(cotApi.forSpot({
        kind: "TSUNAMI",
        id: tb.id || tb.center || ("TSU" + (ts + 1)),
        title: "TSUNAMI " + (tb.category || tb.event || "BULLETIN"),
        lat: tb.lat,
        lon: tb.lon,
        remarks: ["NOAA Tsunami.gov", tb.center || "", tb.category || "", tb.headline || tb.title || ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    // 18. Wave 18: Top 5 G-AIRMETs & TAFs
    var gairmets = Array.isArray(state.gairmets) ? state.gairmets : [];
    var gaCount = 0;
    for (var ga = 0; ga < gairmets.length && gaCount < 5; ga++) {
      var gi = gairmets[ga];
      var gc = gairmetCenter(gi);
      if (!gc) continue;
      gaCount++;
      addCot(cotApi.forSpot({
        kind: "GAIRMET",
        id: gi.id || ("GA" + gaCount),
        title: "G-AIRMET " + (gi.label || gi.hazard || ""),
        lat: gc.lat,
        lon: gc.lon,
        remarks: ["NOAA AWC G-AIRMET", gi.name || gi.hazard || "", gi.levels || "", gi.dueTo || ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    var tafs = Array.isArray(state.tafs) ? state.tafs : [];
    var tafCount = 0;
    for (var ta = 0; ta < tafs.length && tafCount < 5; ta++) {
      var ti = tafs[ta];
      if (!validLatLon(ti)) continue;
      tafCount++;
      addCot(cotApi.forSpot({
        kind: "TAF",
        id: ti.id || ("TAF" + tafCount),
        title: "TAF " + (ti.id || "") + (ti.cat ? (" " + ti.cat) : ""),
        lat: ti.lat,
        lon: ti.lon,
        remarks: ["NOAA AWC TAF", ti.id || "", ti.cat || "", ti.groups ? (ti.groups + " periods") : "", ti.raw ? String(ti.raw).slice(0, 110) : ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    }

    var spcItems = Array.isArray(state.spcItems) ? state.spcItems : [];
    spcItems.slice(0, 60).forEach(function (it, i) {
      if (!it || !Array.isArray(it.rings) || !it.rings.length) return;
      var center = ringCentroid(it.rings[0]);
      if (!validLatLon(center)) return;
      var kind = it.product === "watch" ? "SPC_WATCH" : it.product === "md" ? "SPC_MD" : "SPC_OUTLOOK";
      addCot(cotApi.forSpot({
        kind: kind,
        id: it.id || ("SPC" + (i + 1)),
        title: "SPC " + (kind === "SPC_OUTLOOK" ? "Day " + it.day + " " : "") + (it.name || it.label || "area"),
        lat: center.lat,
        lon: center.lon,
        remarks: ["NOAA/NWS SPC", it.stale ? "STALE" : "", it.label || "", it.expire ? "Expires " + it.expire : "", it.sourceUrl || ""].filter(Boolean).join(" · "),
        now: nowMs,
      }));
    });

    var pkgUid = "EXOPACE-TAK-PKG-" + stamp;
    var pkgName = "EXOpace Mission Package " + stamp;
    var cotPaths = cotEntries.map(function (e) { return e.name; });
    var manifestXml = buildManifestXml(pkgUid, pkgName, cotPaths);

    var zipEntries = [{ name: "MANIFEST/manifest.xml", data: manifestXml }].concat(
      cotEntries.map(function (e) { return { name: e.name, data: e.data }; })
    );
    var bytes = buildStoredZip(zipEntries, nowDate);
    var filename = "exopace-tak-package-" + stamp.toLowerCase() + ".zip";

    return {
      uid: pkgUid,
      name: pkgName,
      filename: filename,
      bytes: bytes,
      entryCount: zipEntries.length,
      cotCount: cotEntries.length,
      entries: zipEntries.map(function (e) { return e.name; }),
      manifestXml: manifestXml,
    };
  }

  function fetchJsonQuick(url, ms) {
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, ms || 3500) : null;
    return fetch(url, { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        return data;
      });
  }

  function collectSpc() {
    var selected = window.EXO_SPC_DATA;
    var urls = [
      "/api/spc?day=1&product=cat",
      "/api/spc?day=2&product=cat",
      "/api/spc?day=3&product=cat",
      "/api/spc?product=watch",
      "/api/spc?product=md"
    ];
    if (selected && [1, 2, 3].indexOf(selected.day) !== -1 && ["torn", "wind", "hail", "prob"].indexOf(selected.product) !== -1) {
      urls.push("/api/spc?day=" + selected.day + "&product=" + encodeURIComponent(selected.product));
    }
    return Promise.all(urls.map(function (u) { return fetchJsonQuick(u, 5000); })).then(function (list) {
      var items = [];
      var now = Date.now();
      list.forEach(function (d) {
        if (!d || !Array.isArray(d.items) || d.status === "unavailable") return;
        d.items.forEach(function (it) {
          if (!it) return;
          if (it.expire && Date.parse(it.expire) <= now) return;
          items.push(Object.assign({}, it, { stale: !!d.stale }));
        });
      });
      return items;
    });
  }

  function collectLiveState() {
    var target = null;
    try {
      if (window.EXO && window.EXO.state && window.EXO.state.read) target = window.EXO.state.read();
    } catch (e) { target = null; }

    var pAlerts = window.EXO_ALERTS_DATA ? Promise.resolve(window.EXO_ALERTS_DATA) : fetchJsonQuick("/api/alerts", 3500);
    var pHazards = window.EXO_HAZARDS_DATA ? Promise.resolve(window.EXO_HAZARDS_DATA) : fetchJsonQuick("/api/hazards", 3500);
    var pSeismic = window.EXO_SEISMIC_DATA ? Promise.resolve(window.EXO_SEISMIC_DATA) : fetchJsonQuick("/api/seismic", 3500);
    var pAirspace = window.EXO_AIRSPACE_DATA ? Promise.resolve(window.EXO_AIRSPACE_DATA) : fetchJsonQuick("/api/weather/airspace", 3500);
    var pVolcanoes = window.EXO_VOLCANOES_DATA ? Promise.resolve(window.EXO_VOLCANOES_DATA) : fetchJsonQuick("/api/volcanoes", 3500);
    var pLaunches = window.EXO_LAUNCHES_DATA ? Promise.resolve(window.EXO_LAUNCHES_DATA) : fetchJsonQuick("/api/launches", 3500);
    var pSmoke = window.EXO_SMOKE_DATA ? Promise.resolve(window.EXO_SMOKE_DATA) : fetchJsonQuick("/api/smoke", 3500);
    var pPireps = window.EXO_PIREPS_DATA ? Promise.resolve(window.EXO_PIREPS_DATA) : fetchJsonQuick("/api/pireps", 3500);
    var pStorms = window.EXO_STORMS_DATA ? Promise.resolve(window.EXO_STORMS_DATA) : fetchJsonQuick("/api/weather/storms", 3500);
    var pMarine = window.EXO_MARINE_WARNINGS_DATA ? Promise.resolve(window.EXO_MARINE_WARNINGS_DATA) : fetchJsonQuick("/api/marine-warnings", 3500);
    var pVaac = window.EXO_VAAC_DATA ? Promise.resolve(window.EXO_VAAC_DATA) : fetchJsonQuick("/api/vaac", 3500);
    var pNavwarn = window.EXO_NAVWARN_DATA ? Promise.resolve(window.EXO_NAVWARN_DATA) : fetchJsonQuick("/api/navwarn", 3500);
    var pCaAlerts = window.EXO_CA_ALERTS_DATA ? Promise.resolve(window.EXO_CA_ALERTS_DATA) : fetchJsonQuick("/api/ca-alerts", 3500);
    var pTsunami = window.EXO_TSUNAMI_DATA ? Promise.resolve(window.EXO_TSUNAMI_DATA) : fetchJsonQuick("/api/tsunami", 3500);
    var pGairmet = window.EXO_GAIRMET_DATA ? Promise.resolve(window.EXO_GAIRMET_DATA) : fetchJsonQuick("/api/gairmet?fore=3", 3500);

    return Promise.all([
      pAlerts, pHazards, pSeismic, pAirspace, pVolcanoes, pLaunches, pSmoke, pPireps,
      pStorms, pMarine, pVaac, pNavwarn, pCaAlerts, pTsunami, pGairmet, collectSpc(),
    ]).then(function (res) {
      var alertsData = res[0];
      var hazardsData = res[1];
      var seismicData = res[2];
      var airData = res[3];
      var volcData = res[4];
      var lnchData = res[5];
      var smokeData = res[6];
      var pirepsData = res[7];
      var stormsData = res[8];
      var marineData = res[9];
      var vaacData = res[10];
      var navwarnData = res[11];
      var caData = res[12];
      var tsuData = res[13];
      var gairData = res[14];

      if (airData) window.EXO_AIRSPACE_DATA = airData;
      var sigmets = [];
      if (airData && Array.isArray(airData.isigmets)) sigmets = sigmets.concat(airData.isigmets);
      if (airData && Array.isArray(airData.sigmets)) sigmets = sigmets.concat(airData.sigmets);

      var quakes = seismicData && Array.isArray(seismicData.events)
        ? seismicData.events
        : (seismicData && Array.isArray(seismicData.quakes) ? seismicData.quakes : []);

      var gairItems = [];
      if (gairData && Array.isArray(gairData.items)) {
        gairItems = gairData.items;
      } else if (gairData && Array.isArray(gairData.features) && window.EXO_GAIRMET && typeof window.EXO_GAIRMET.normalize === "function") {
        try { gairItems = window.EXO_GAIRMET.normalize(gairData).items || []; } catch (e) { gairItems = []; }
      }

      var tafData = window.EXO_TAF_DATA || null;
      var hmsFiresData = window.EXO_HMS_FIRES_DATA || null;
      var floodNatData = window.EXO_FLOOD_NATIONAL_DATA || null;

      return {
        observer: window.EXO_OBSERVER || null,
        target: target,
        alerts: alertsData && Array.isArray(alertsData.alerts) ? alertsData.alerts : [],
        hazards: hazardsData && Array.isArray(hazardsData.events) ? hazardsData.events : [],
        quakes: quakes,
        sigmets: sigmets,
        tfrs: airData && Array.isArray(airData.tfrs) ? airData.tfrs : [],
        storms: stormsData && Array.isArray(stormsData.storms) ? stormsData.storms : [],
        stormFeatures: stormsData && Array.isArray(stormsData.features) ? stormsData.features : [],
        marineWarnings: marineData && Array.isArray(marineData.warnings) ? marineData.warnings : [],
        vaac: vaacData && Array.isArray(vaacData.advisories) ? vaacData.advisories : [],
        navwarn: navwarnData && Array.isArray(navwarnData.warnings) ? navwarnData.warnings : [],
        caAlerts: caData && Array.isArray(caData.alerts) ? caData.alerts : [],
        tsunami: tsuData || null,
        gairmets: gairItems,
        tafs: tafData && Array.isArray(tafData.tafs) ? tafData.tafs : [],
        hmsFires: hmsFiresData && Array.isArray(hmsFiresData.fires) ? hmsFiresData.fires : [],
        floodNational: floodNatData && Array.isArray(floodNatData.observed) ? floodNatData.observed : [],
        spcItems: res[15] || [],
        volcanoes: volcData && Array.isArray(volcData.volcanoes) ? volcData.volcanoes : [],
        launches: lnchData && Array.isArray(lnchData.launches) ? lnchData.launches : [],
        smoke: smokeData && Array.isArray(smokeData.plumes) ? smokeData.plumes : [],
        pireps: pirepsData && Array.isArray(pirepsData.reports) ? pirepsData.reports : [],
        now: Date.now(),
      };
    });
  }

  function bootBrowser() {
    if (typeof document === "undefined") return;
    var btn = document.getElementById("exo-pill-tak-zip");
    if (!btn) return;
    var busy = false;
    btn.addEventListener("click", function () {
      if (busy) return;
      busy = true;
      var orig = btn.getAttribute("data-label") || btn.textContent;
      btn.setAttribute("data-label", orig);
      btn.textContent = "TAK …";
      collectLiveState().then(function (state) {
        var pkg = buildTakPackage(state);
        window.EXO_TAK_ZIP_LAST = pkg;
        try {
          var blob = new Blob([pkg.bytes], { type: "application/zip" });
          var url = URL.createObjectURL(blob);
          var a = document.createElement("a");
          a.href = url;
          a.download = pkg.filename;
          a.style.display = "none";
          document.body.appendChild(a);
          a.click();
          setTimeout(function () {
            try { document.body.removeChild(a); } catch (e) { /* ignore */ }
            try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
          }, 300);
        } catch (e) { /* headless fallback */ }
        btn.textContent = "TAK .ZIP ✓";
        setTimeout(function () { btn.textContent = orig; busy = false; }, 1600);
      }).catch(function () {
        btn.textContent = orig;
        busy = false;
      });
    });
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootBrowser, { once: true });
    else bootBrowser();
  }

  return {
    crc32: crc32,
    buildStoredZip: buildStoredZip,
    buildManifestXml: buildManifestXml,
    buildTakPackage: buildTakPackage,
    collectLiveState: collectLiveState,
    ringCentroid: ringCentroid,
    sigmetPriority: sigmetPriority,
    quakeImpactParts: quakeImpactParts,
  };
});
