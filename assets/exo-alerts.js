/* EXOpace alerts: live GDACS Orange/Red global disasters + NWS Extreme/Severe US alerts for /mission/ and /system/.
   Pure functions, no DOM. Works in the browser (window.EXO_ALERTS), in the Pages Function, and in node tests.
   Sources (public, no key):
   - https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;VO;DR;WF&alertlevel=Orange;Red
   - https://api.weather.gov/alerts/active?severity=Extreme,Severe */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_ALERTS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var MAX_ALERTS = 60;
  var STALE_AFTER_S = 60 * 60;
  var SOURCE = "GDACS + NWS";
  var COLORS = { RED: "#EF4444", ORANGE: "#F97316" };
  var GDACS_TYPES = {
    EQ: "Earthquake",
    TC: "Cyclone",
    FL: "Flood",
    VO: "Volcano",
    DR: "Drought",
    WF: "Wildfire",
  };

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function round(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }
  function iso(ms) {
    var n = num(ms);
    if (n == null) return null;
    var d = new Date(n);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  function parseTime(s) {
    if (s == null || s === "") return null;
    var str = String(s).trim();
    if (!str) return null;
    /* GDACS emits naive UTC timestamps like "2026-12-25T05:57:06" without a Z suffix. */
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(str)) str += "Z";
    var t = Date.parse(str);
    return Number.isFinite(t) ? iso(t) : null;
  }
  function validLatLon(lat, lon) {
    return lat != null && lon != null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }
  function cleanText(s, maxLen) {
    if (s == null) return "";
    var out = String(s)
      .replace(/\s+/g, " ")
      .replace(/,\s*,+/g, ",")
      .replace(/^[,;\s]+|[,;\s]+$/g, "")
      .trim();
    if (maxLen && out.length > maxLen) out = out.slice(0, maxLen - 1).trimEnd() + "…";
    return out;
  }
  function safeUrl(u, fallback) {
    if (typeof u === "string" && /^https?:\/\//i.test(u.trim())) return u.trim();
    return fallback;
  }

  /* Outer-ring centroid of a Polygon (average of vertices, closing vertex dropped). Longitudes are
     unwrapped around the first vertex so rings crossing the antimeridian average correctly. */
  function ringCentroid(ring) {
    if (!Array.isArray(ring) || !ring.length) return null;
    var pts = [];
    for (var i = 0; i < ring.length; i++) {
      var p = ring[i];
      if (!Array.isArray(p)) continue;
      var lon = num(p[0]), lat = num(p[1]);
      if (lon == null || lat == null) continue;
      pts.push([lon, lat]);
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (!pts.length) return null;
    var ref = pts[0][0], sx = 0, sy = 0;
    for (var j = 0; j < pts.length; j++) {
      var x = pts[j][0];
      while (x - ref > 180) x -= 360;
      while (ref - x > 180) x += 360;
      sx += x; sy += pts[j][1];
    }
    var lon2 = sx / pts.length, lat2 = sy / pts.length;
    while (lon2 > 180) lon2 -= 360;
    while (lon2 < -180) lon2 += 360;
    return validLatLon(lat2, lon2) ? { lat: lat2, lon: lon2 } : null;
  }

  function geomPoint(g) {
    if (!g || typeof g !== "object" || !Array.isArray(g.coordinates)) return null;
    if (g.type === "Point") {
      var lon = num(g.coordinates[0]), lat = num(g.coordinates[1]);
      return validLatLon(lat, lon) ? { lat: lat, lon: lon } : null;
    }
    if (g.type === "Polygon") return ringCentroid(g.coordinates[0]);
    if (g.type === "MultiPolygon") return Array.isArray(g.coordinates[0]) ? ringCentroid(g.coordinates[0][0]) : null;
    return null;
  }

  function shortenArea(areaDesc) {
    var raw = cleanText(areaDesc, 0);
    if (!raw) return "";
    var parts = raw.split(/\s*;\s*/).filter(Boolean);
    if (parts.length > 3) {
      var head = parts.slice(0, 3).join("; ") + " (+" + (parts.length - 3) + " more)";
      return cleanText(head, 110);
    }
    return cleanText(raw, 110);
  }

  function fromGdacs(feed) {
    if (!feed || typeof feed !== "object" || !Array.isArray(feed.features)) return null;
    var out = [];
    for (var i = 0; i < feed.features.length; i++) {
      var f = feed.features[i];
      if (!f || typeof f !== "object" || !f.properties || typeof f.properties !== "object") continue;
      var p = f.properties;
      if (String(p.iscurrent == null ? "" : p.iscurrent).trim().toLowerCase() !== "true") continue;
      var lvl = String(p.alertlevel || "").trim().toLowerCase();
      if (lvl !== "red" && lvl !== "orange") continue;
      var et = cleanText(p.eventtype || "ALERT", 16).toUpperCase();
      var eid = p.eventid != null ? String(p.eventid).trim() : (f.id != null ? String(f.id).trim() : "");
      if (!eid) continue;
      var pt = geomPoint(f.geometry);
      var title = cleanText(p.name || p.eventname || p.description || (typeLabel(et) + " alert"), 160);
      var area = cleanText(p.country || "", 110);
      var updated = parseTime(p.datemodified) || parseTime(p.todate) || parseTime(p.fromdate);
      var url = safeUrl(p.url && p.url.report, "https://www.gdacs.org/");
      out.push({
        id: "gdacs:" + et + ":" + eid,
        title: title,
        eventType: et,
        severity: lvl === "red" ? "RED" : "ORANGE",
        severityLabel: lvl === "red" ? "Red" : "Orange",
        area: area,
        lat: pt ? round(pt.lat, 4) : null,
        lon: pt ? round(pt.lon, 4) : null,
        updated: updated,
        expires: null,
        source: "GDACS",
        url: url,
      });
    }
    return out;
  }

  function fromNws(feed) {
    if (!feed || typeof feed !== "object" || !Array.isArray(feed.features)) return null;
    var out = [];
    for (var i = 0; i < feed.features.length; i++) {
      var f = feed.features[i];
      if (!f || typeof f !== "object" || !f.properties || typeof f.properties !== "object") continue;
      var p = f.properties;
      var sev = String(p.severity || "").trim().toLowerCase();
      if (sev !== "extreme" && sev !== "severe") continue;
      var rawId = p.id != null ? String(p.id).trim() : (f.id != null ? String(f.id).trim() : "");
      if (!rawId) continue;
      var pt = geomPoint(f.geometry);
      var evName = cleanText(p.event || "Weather Alert", 120);
      var area = shortenArea(p.areaDesc || "");
      var updated = parseTime(p.sent) || parseTime(p.effective) || parseTime(p.onset);
      var expires = parseTime(p.expires) || parseTime(p.ends);
      var url = safeUrl(p["@id"] || f.id, "https://alerts.weather.gov/");
      out.push({
        id: "nws:" + rawId,
        title: evName,
        eventType: evName,
        severity: sev === "extreme" ? "RED" : "ORANGE",
        severityLabel: sev === "extreme" ? "Extreme" : "Severe",
        area: area,
        lat: pt ? round(pt.lat, 4) : null,
        lon: pt ? round(pt.lon, 4) : null,
        updated: updated,
        expires: expires,
        source: "NWS",
        url: url,
      });
    }
    return out;
  }

  function sevRank(a) { return a && a.severity === "RED" ? 0 : 1; }
  function timeOf(a) { var t = a && a.updated ? Date.parse(a.updated) : NaN; return Number.isFinite(t) ? t : -Infinity; }

  function unavailable(now, error) {
    return {
      status: "unavailable",
      source: SOURCE,
      fetchedAt: iso(now),
      count: 0,
      redCount: 0,
      orangeCount: 0,
      gdacsCount: 0,
      nwsCount: 0,
      note: null,
      alerts: [],
      error: error || "GDACS and NWS alerts feeds did not answer",
    };
  }

  function normalize(gdacsRes, nwsRes, now) {
    var gList = gdacsRes && gdacsRes.feed ? fromGdacs(gdacsRes.feed) : null;
    var nList = nwsRes && nwsRes.feed ? fromNws(nwsRes.feed) : null;
    var gOk = Array.isArray(gList);
    var nOk = Array.isArray(nList);
    if (!gOk && !nOk) {
      var errs = [gdacsRes && gdacsRes.error, nwsRes && nwsRes.error].filter(Boolean);
      return unavailable(now, errs.length ? errs.join("; ") : "GDACS and NWS alerts feeds did not answer");
    }
    var byId = {};
    var merged = (gOk ? gList : []).concat(nOk ? nList : []);
    for (var i = 0; i < merged.length; i++) {
      var item = merged[i];
      var prev = byId[item.id];
      if (!prev || timeOf(item) >= timeOf(prev)) byId[item.id] = item;
    }
    var all = Object.keys(byId).map(function (k) { return byId[k]; });
    all.sort(function (a, b) {
      return (sevRank(a) - sevRank(b)) || (timeOf(b) - timeOf(a)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    var alerts = all.slice(0, MAX_ALERTS);
    var redCount = 0, orangeCount = 0, gdacsCount = 0, nwsCount = 0;
    for (var j = 0; j < alerts.length; j++) {
      if (alerts[j].severity === "RED") redCount++; else orangeCount++;
      if (alerts[j].source === "GDACS") gdacsCount++; else nwsCount++;
    }
    var status = gOk && nOk ? "live" : "partial";
    var note = null;
    if (!gOk) note = "GDACS unavailable — showing NWS alerts only";
    else if (!nOk) note = "NWS unavailable — showing GDACS alerts only";
    return {
      status: status,
      source: SOURCE,
      fetchedAt: iso(now),
      count: alerts.length,
      redCount: redCount,
      orangeCount: orangeCount,
      gdacsCount: gdacsCount,
      nwsCount: nwsCount,
      note: note,
      alerts: alerts,
    };
  }

  function colorFor(severity) { return severity === "RED" ? COLORS.RED : COLORS.ORANGE; }
  function typeLabel(code) { return GDACS_TYPES[code] || code || "Alert"; }
  function badgeFor(alert) {
    if (!alert) return "ALRT";
    if (alert.source === "GDACS") return alert.severity === "RED" ? "RED" : "ORNG";
    return alert.severity === "RED" ? "EXTR" : "SEVR";
  }

  function ageWords(s) {
    if (s == null) return "";
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " d ago";
  }
  function agoWords(timeIso, now) {
    var t = Date.parse(timeIso);
    if (!Number.isFinite(t)) return "";
    return ageWords(Math.max(0, Math.round((now - t) / 1000)));
  }
  function localTime(timeIso) {
    var t = Date.parse(timeIso);
    if (!Number.isFinite(t)) return "";
    var d = new Date(t);
    try { return d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { return d.toISOString().slice(0, 16).replace("T", " ") + " UTC"; }
  }

  function describe(data, now) {
    now = now || Date.now();
    if (!data || (data.status !== "live" && data.status !== "partial") || !Array.isArray(data.alerts)) {
      return {
        level: "unavailable",
        pill: "ALRT —",
        short: "ALRT —",
        line: "UNAVAILABLE · GDACS and NWS alerts feeds did not answer · try Check again",
        summary: "GDACS and NWS emergency alerts are unavailable right now.",
        count: 0,
        redCount: 0,
        orangeCount: 0,
        gdacsCount: 0,
        nwsCount: 0,
        note: null,
        alerts: [],
      };
    }
    var n = Number(data.count) || 0;
    var red = Number(data.redCount) || 0;
    var orange = Number(data.orangeCount) || 0;
    var fetched = Date.parse(data.fetchedAt);
    var ageS = Number.isFinite(fetched) ? Math.max(0, Math.round((now - fetched) / 1000)) : null;
    var stale = ageS != null && ageS > STALE_AFTER_S;
    var age = ageS == null ? "" : "updated " + ageWords(ageS);
    var parts = [];
    if (red > 0) parts.push(red + " red/extreme");
    if (orange > 0) parts.push(orange + " orange/severe");
    var breakdown = parts.length ? " (" + parts.join(", ") + ")" : "";
    var prefix = stale ? "STALE · " : data.status === "partial" ? "PARTIAL · " : "LIVE · ";
    var src = data.source || SOURCE;
    var core = n + " active" + breakdown;
    var line = prefix + core + " · " + src + (age ? " · " + age : "") + (data.note ? " · " + data.note : "");
    var level = stale ? "stale" : red > 0 ? "critical" : n > 0 ? "active" : "quiet";
    return {
      level: level,
      pill: "ALRT " + n,
      short: "ALRT " + n,
      line: line,
      summary: line,
      count: n,
      redCount: red,
      orangeCount: orange,
      gdacsCount: Number(data.gdacsCount) || 0,
      nwsCount: Number(data.nwsCount) || 0,
      note: data.note || null,
      alerts: data.alerts,
      stale: stale,
      partial: data.status === "partial",
    };
  }

  return {
    MAX_ALERTS: MAX_ALERTS,
    STALE_AFTER_S: STALE_AFTER_S,
    SOURCE: SOURCE,
    COLORS: COLORS,
    fromGdacs: fromGdacs,
    fromNws: fromNws,
    normalize: normalize,
    unavailable: unavailable,
    describe: describe,
    ringCentroid: ringCentroid,
    geomPoint: geomPoint,
    shortenArea: shortenArea,
    colorFor: colorFor,
    typeLabel: typeLabel,
    badgeFor: badgeFor,
    ageWords: ageWords,
    agoWords: agoWords,
    localTime: localTime,
  };
});
