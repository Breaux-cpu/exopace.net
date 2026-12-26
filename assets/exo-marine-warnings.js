/* NOAA NWS Marine & Offshore Warnings: normalizer, centroid mapper, severity sort, and status summary.
   Pure functions, no DOM. Works in browser (window.EXO_MARINE_WARNINGS), Pages Functions, and Node tests. */
(function (root, factory) {
  var zonesApi = null;
  if (typeof module === "object" && module.exports) {
    try { zonesApi = require("./exo-marine-zones.js"); } catch (e) { /* injected */ }
  }
  if (!zonesApi && root && root.EXO_MARINE_ZONES) zonesApi = root.EXO_MARINE_ZONES;
  var api = factory(zonesApi);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_MARINE_WARNINGS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (defaultZones) {
  var SOURCE = "NOAA NWS Marine Alerts";
  var UPSTREAM_URL = "https://api.weather.gov/alerts/active?status=actual&message_type=alert&region_type=marine";
  var STALE_MS = 30 * 60 * 1000;
  var MAX_WARNINGS = 250;

  var SEVERITY_RANK = {
    Extreme: 0,
    Severe: 1,
    Moderate: 2,
    Minor: 3,
    Unknown: 4,
  };

  var EVENT_PRIORITY = {
    "Hurricane Force Wind Warning": 0,
    "Hurricane Warning": 0,
    "Storm Warning": 1,
    "Special Marine Warning": 2,
    "Heavy Freezing Spray Warning": 3,
    "Gale Warning": 4,
    "Hazardous Seas Warning": 5,
    "Storm Watch": 6,
    "Gale Watch": 7,
    "Small Craft Advisory": 8,
    "Brisk Wind Advisory": 9,
    "Low Water Advisory": 10,
    "Marine Weather Statement": 11,
  };

  function cleanStr(v, maxLen) {
    if (v == null) return "";
    var s = String(v).replace(/\s+/g, " ").trim();
    return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
  }

  function normSeverity(v) {
    var s = cleanStr(v, 24);
    if (!s) return "Unknown";
    var lc = s.toLowerCase();
    if (lc === "extreme") return "Extreme";
    if (lc === "severe") return "Severe";
    if (lc === "moderate") return "Moderate";
    if (lc === "minor") return "Minor";
    return "Unknown";
  }

  function severityColor(sev) {
    if (sev === "Extreme" || sev === "Severe") return "#EF4444";
    if (sev === "Moderate") return "#F97316";
    if (sev === "Minor") return "#F59E0B";
    return "#0EA5E9";
  }

  function round3(n) {
    return Math.round(n * 1000) / 1000;
  }

  function parseSections(desc) {
    var out = { what: "", where: "", when: "" };
    if (!desc || typeof desc !== "string") return out;
    var text = desc.replace(/\r/g, "");
    var re = /(?:^|\n)\s*(?:\*\s*)?(WHAT|WHERE|WHEN)\.{2,3}\s*([\s\S]*?)(?=(?:\n\s*(?:\*\s*)?(?:WHAT|WHERE|WHEN|IMPACTS|PRECAUTIONARY|ADDITIONAL)\.{2,3})|$)/gi;
    var m;
    while ((m = re.exec(text)) !== null) {
      var key = m[1].toLowerCase();
      if (!out[key]) out[key] = cleanStr(m[2], 240);
    }
    return out;
  }

  function geometryCentroid(geom) {
    if (!geom || typeof geom !== "object") return null;
    var pts = [];
    function collect(coords) {
      if (!Array.isArray(coords) || !coords.length) return;
      if (typeof coords[0] === "number" && typeof coords[1] === "number") {
        if (Number.isFinite(coords[1]) && Number.isFinite(coords[0])) {
          pts.push([coords[1], coords[0]]);
        }
        return;
      }
      for (var i = 0; i < coords.length; i++) collect(coords[i]);
    }
    collect(geom.coordinates);
    if (!pts.length) return null;
    return circularCentroid(pts);
  }

  function circularCentroid(pts) {
    if (!pts || !pts.length) return null;
    var latSum = 0;
    var sinLon = 0;
    var cosLon = 0;
    var count = 0;
    for (var i = 0; i < pts.length; i++) {
      var lat = Number(pts[i][0]);
      var lon = Number(pts[i][1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      latSum += lat;
      var rad = (lon * Math.PI) / 180;
      sinLon += Math.sin(rad);
      cosLon += Math.cos(rad);
      count++;
    }
    if (!count) return null;
    var meanLat = latSum / count;
    var meanLon = (Math.atan2(sinLon / count, cosLon / count) * 180) / Math.PI;
    return { lat: round3(meanLat), lon: round3(meanLon) };
  }

  function resolveZones(props, zonesApi) {
    var api = zonesApi || defaultZones || (typeof globalThis !== "undefined" ? globalThis.EXO_MARINE_ZONES : null);
    var rawIds = [];
    if (props && Array.isArray(props.affectedZones)) {
      for (var i = 0; i < props.affectedZones.length; i++) rawIds.push(props.affectedZones[i]);
    }
    if (props && props.geocode && Array.isArray(props.geocode.UGC)) {
      for (var j = 0; j < props.geocode.UGC.length; j++) rawIds.push(props.geocode.UGC[j]);
    }
    var seen = {};
    var matched = [];
    var unmapped = [];
    for (var k = 0; k < rawIds.length; k++) {
      var id = api && api.extractId ? api.extractId(rawIds[k]) : "";
      if (!id || seen[id]) continue;
      seen[id] = true;
      var hit = api && api.lookup ? api.lookup(id) : null;
      if (hit) matched.push(hit);
      else unmapped.push(id);
    }
    return { matched: matched, unmapped: unmapped };
  }

  function normalize(nwsJson, nowMs, zonesApi) {
    var fetchedAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
    var features = nwsJson && Array.isArray(nwsJson.features) ? nwsJson.features : [];
    var seenIds = {};
    var warnings = [];
    var skippedUpdates = 0;
    var unmappedCount = 0;
    var greatLakesCount = 0;
    var bySeverity = { severe: 0, moderate: 0, minor: 0, other: 0 };

    for (var i = 0; i < features.length; i++) {
      var f = features[i];
      if (!f || typeof f !== "object") continue;
      var p = f.properties && typeof f.properties === "object" ? f.properties : {};
      var status = cleanStr(p.status, 24);
      var msgType = cleanStr(p.messageType, 24);
      if (status && status.toLowerCase() !== "actual") continue;
      if (msgType && msgType.toLowerCase() !== "alert") {
        skippedUpdates++;
        continue;
      }

      var event = cleanStr(p.event, 80);
      if (!event) continue;
      var id = cleanStr(p.id || f.id, 160) || (event + "|" + cleanStr(p.areaDesc, 80) + "|" + cleanStr(p.onset || p.effective, 40));
      if (seenIds[id]) continue;
      seenIds[id] = true;

      var severity = normSeverity(p.severity);
      var z = resolveZones(p, zonesApi);
      var center = null;
      var geomSource = "none";
      if (z.matched.length) {
        center = circularCentroid(z.matched.map(function (m) { return [m.lat, m.lon]; }));
        geomSource = "zone-centroid";
      } else {
        center = geometryCentroid(f.geometry);
        if (center) geomSource = "geometry";
      }
      if (!center) unmappedCount++;

      var isGreatLakes = z.matched.length > 0 && z.matched.every(function (m) { return m.isGreatLakes; });
      if (isGreatLakes) greatLakesCount++;

      var sec = parseSections(p.description);
      var ends = cleanStr(p.ends || p.expires, 40) || null;
      var onset = cleanStr(p.onset || p.effective || p.sent, 40) || null;
      var url = typeof p["@id"] === "string" && /^https?:\/\//i.test(p["@id"])
        ? p["@id"]
        : (typeof f.id === "string" && /^https?:\/\//i.test(f.id) ? f.id : "https://alerts.weather.gov/");

      if (severity === "Extreme" || severity === "Severe") bySeverity.severe++;
      else if (severity === "Moderate") bySeverity.moderate++;
      else if (severity === "Minor") bySeverity.minor++;
      else bySeverity.other++;

      warnings.push({
        id: id,
        event: event,
        severity: severity,
        urgency: cleanStr(p.urgency, 24) || "Unknown",
        certainty: cleanStr(p.certainty, 24) || "Unknown",
        headline: cleanStr(p.headline, 220) || event,
        areaDesc: cleanStr(p.areaDesc, 220),
        senderName: cleanStr(p.senderName, 100),
        onset: onset,
        ends: ends,
        what: sec.what,
        where: sec.where,
        when: sec.when,
        lat: center ? center.lat : null,
        lon: center ? center.lon : null,
        geomSource: geomSource,
        zoneIds: z.matched.map(function (m) { return m.id; }).concat(z.unmapped),
        zoneCount: z.matched.length + z.unmapped.length,
        isGreatLakes: isGreatLakes,
        url: url,
      });
    }

    warnings.sort(function (a, b) {
      var ra = SEVERITY_RANK[a.severity] != null ? SEVERITY_RANK[a.severity] : 9;
      var rb = SEVERITY_RANK[b.severity] != null ? SEVERITY_RANK[b.severity] : 9;
      if (ra !== rb) return ra - rb;
      var ea = EVENT_PRIORITY[a.event] != null ? EVENT_PRIORITY[a.event] : 50;
      var eb = EVENT_PRIORITY[b.event] != null ? EVENT_PRIORITY[b.event] : 50;
      if (ea !== eb) return ea - eb;
      var ta = Date.parse(a.ends || "") || Infinity;
      var tb = Date.parse(b.ends || "") || Infinity;
      if (ta !== tb) return ta - tb;
      return a.event.localeCompare(b.event);
    });

    var truncated = warnings.length > MAX_WARNINGS;
    if (truncated) warnings = warnings.slice(0, MAX_WARNINGS);
    var plottedCount = warnings.filter(function (w) { return w.lat != null && w.lon != null; }).length;

    return {
      ok: true,
      source: SOURCE,
      upstream: UPSTREAM_URL,
      fetchedAt: fetchedAt,
      stale: false,
      count: warnings.length,
      plottedCount: plottedCount,
      unmappedCount: unmappedCount,
      greatLakesCount: greatLakesCount,
      skippedUpdates: skippedUpdates,
      truncated: truncated,
      bySeverity: bySeverity,
      warnings: warnings,
    };
  }

  function describe(payload, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!payload || payload.ok === false || !Array.isArray(payload.warnings)) {
      return {
        level: "unavailable",
        stale: false,
        count: 0,
        plottedCount: 0,
        bySeverity: { severe: 0, moderate: 0, minor: 0, other: 0 },
        warnings: [],
        buttonLabel: "MAR —",
        shortLabel: "MAR",
        summary: "NWS marine warnings unavailable right now.",
        freshness: "Unavailable",
      };
    }

    var warnings = payload.warnings;
    var count = warnings.length;
    var fetchedMs = Date.parse(payload.fetchedAt || "");
    var ageMs = Number.isFinite(fetchedMs) ? Math.max(0, now - fetchedMs) : 0;
    var stale = Boolean(payload.stale) || (Number.isFinite(fetchedMs) && ageMs > STALE_MS);
    var by = payload.bySeverity || { severe: 0, moderate: 0, minor: 0, other: 0 };
    var level = "quiet";
    if (by.severe > 0) level = "severe";
    else if (by.moderate > 0) level = "moderate";
    else if (count > 0) level = "minor";

    var ageMin = Number.isFinite(fetchedMs) ? Math.max(0, Math.round(ageMs / 60000)) : null;
    var freshness = stale
      ? ("Stale" + (ageMin != null ? " (" + ageMin + "m ago)" : ""))
      : (ageMin != null ? ("Live · " + (ageMin < 1 ? "just now" : ageMin + "m ago")) : "Live");

    var summary;
    if (count === 0) {
      summary = "Quiet — no active NWS marine warnings or advisories. " + freshness + ".";
    } else {
      var parts = [];
      if (by.severe) parts.push(by.severe + " severe/storm");
      if (by.moderate) parts.push(by.moderate + " gale/moderate");
      if (by.minor) parts.push(by.minor + " small craft/minor");
      summary = count + " active NWS marine alert" + (count === 1 ? "" : "s")
        + (parts.length ? " (" + parts.join(", ") + ")" : "")
        + " · " + (payload.plottedCount != null ? payload.plottedCount : count) + " plotted via zone centroids · " + freshness + ".";
    }

    return {
      level: level,
      stale: stale,
      count: count,
      plottedCount: payload.plottedCount != null ? payload.plottedCount : count,
      bySeverity: by,
      warnings: warnings,
      buttonLabel: "MAR " + count + (stale ? "*" : ""),
      shortLabel: "MAR " + count,
      summary: summary,
      freshness: freshness,
    };
  }

  return {
    SOURCE: SOURCE,
    UPSTREAM_URL: UPSTREAM_URL,
    STALE_MS: STALE_MS,
    MAX_WARNINGS: MAX_WARNINGS,
    severityColor: severityColor,
    parseSections: parseSections,
    circularCentroid: circularCentroid,
    normalize: normalize,
    describe: describe,
  };
});
