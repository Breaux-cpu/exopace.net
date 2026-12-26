/* EXOpace tsunami: NOAA Tsunami.gov official bulletins from the National Tsunami Warning Center (NTWC, PAAQ)
   and the Pacific Tsunami Warning Center (PTWC, PHEB).
   Pure functions, no DOM. Works in the browser (window.EXO_TSUNAMI), in the Pages Function, and in node tests.
   Sources (public domain, NOAA; no CORS header, so the browser reads them through /api/tsunami):
   - https://www.tsunami.gov/events/xml/PAAQCAP.xml   latest NTWC bulletin (CAP 1.2)
   - https://www.tsunami.gov/events/xml/PHEBCAP.xml   latest PTWC bulletin (CAP 1.2)
   - https://www.tsunami.gov/events/xml/PAAQAtom.xml / PHEBAtom.xml   latest bulletin summary ("Category:")
   - per-bulletin JSON linked from the CAP <resource> "Event Data as a JSON document" (segments[].category)
   Honesty rules:
   - The "latest" feeds keep serving the last bulletin after it expires, so active/expired comes from CAP <expires>
     (and Cancellation), never from HTTP 200.
   - "Information" statements are not alerts. They are reported as the latest bulletin, never as a warning.
   - PTWC "Potential Threat" bulletins carry no <expires>. They are treated as current for 6 h after issue
     (PTWC normally follows up within about an hour) and flagged expiryEstimated. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_TSUNAMI = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var ATTRIBUTION = "Source: NOAA Tsunami.gov (NTWC/PTWC)";
  var CENTERS = [
    { center: "NTWC", twc: "PAAQ", cap: "https://www.tsunami.gov/events/xml/PAAQCAP.xml", atom: "https://www.tsunami.gov/events/xml/PAAQAtom.xml", name: "National Tsunami Warning Center" },
    { center: "PTWC", twc: "PHEB", cap: "https://www.tsunami.gov/events/xml/PHEBCAP.xml", atom: "https://www.tsunami.gov/events/xml/PHEBAtom.xml", name: "Pacific Tsunami Warning Center" },
  ];
  var DANGER = { Warning: 4, Advisory: 3, Watch: 2, "Potential Threat": 1 };
  var KNOWN = { Warning: 1, Advisory: 1, Watch: 1, "Potential Threat": 1, Information: 1, Cancellation: 1 };
  var NO_EXPIRY_WINDOW_MS = 6 * 3600 * 1000;
  var MAX_AREAS = 12;

  function decode(s) {
    return String(s == null ? "" : s)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); })
      .replace(/&amp;/g, "&");
  }
  function clean(s) {
    var t = decode(s).replace(/<!\[CDATA\[|\]\]>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return t;
  }
  function stripSignature(xml) {
    return String(xml || "").replace(/<(?:\w+:)?Signature[\s\S]*?<\/(?:\w+:)?Signature>/g, "");
  }
  function tag(xml, name) {
    var re = new RegExp("<(?:\\w+:)?" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:\\w+:)?" + name + ">", "i");
    var m = re.exec(xml);
    return m ? m[1] : null;
  }
  function tags(xml, name) {
    var re = new RegExp("<(?:\\w+:)?" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:\\w+:)?" + name + ">", "gi");
    var out = [], m;
    while ((m = re.exec(xml))) out.push(m[1]);
    return out;
  }
  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function round(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }

  /* tsunami.gov writes "-00:00" offsets and " UTC" suffixes. Normalize both before Date.parse. */
  function parseTime(s) {
    if (!s) return null;
    var t = String(s).trim().replace(/\s+UTC$/i, "Z").replace(/([+-]\d\d):?00$/, function (m, h) { return h === "+00" || h === "-00" ? "Z" : m; });
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(t)) t += "Z";
    var ms = Date.parse(t);
    return Number.isFinite(ms) ? ms : null;
  }
  function iso(ms) { return ms == null ? null : new Date(ms).toISOString(); }

  function categoryFromEvent(event) {
    var e = String(event || "").toLowerCase();
    if (!e) return null;
    if (/cancel/.test(e)) return "Cancellation";
    if (/potential\s*threat|threat/.test(e)) return "Potential Threat";
    if (/warning/.test(e)) return "Warning";
    if (/advisory/.test(e)) return "Advisory";
    if (/watch/.test(e)) return "Watch";
    if (/information/.test(e)) return "Information";
    return null;
  }
  function normCategory(c) {
    var s = clean(c);
    if (!s) return null;
    var keys = Object.keys(KNOWN);
    for (var i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === s.toLowerCase()) return keys[i];
    return categoryFromEvent(s);
  }

  function safeTsunamiUrl(u) {
    var s = String(u || "").trim().replace(/^http:\/\//i, "https://");
    return /^https:\/\/(www\.)?tsunami\.gov\/events\//.test(s) ? s.replace("https://tsunami.gov/", "https://www.tsunami.gov/") : null;
  }

  /* Parse one CAP 1.2 bulletin. Returns null when the body is not a CAP alert. */
  function parseCap(xml) {
    var x = stripSignature(xml);
    if (!/<(?:\w+:)?alert[\s>]/.test(x) || !/<(?:\w+:)?identifier>/.test(x)) return null;
    var info = tag(x, "info");
    var out = {
      id: clean(tag(x, "identifier")),
      sentMs: parseTime(clean(tag(x, "sent"))),
      status: clean(tag(x, "status")) || null,
      msgType: clean(tag(x, "msgType")) || null,
      source: clean(tag(x, "source")) || null,
      incident: clean(tag(x, "incidents")) || null,
      hasInfo: !!info,
      event: null, severity: null, urgency: null, expiresMs: null, headline: null, web: null, jsonUrl: null,
      params: {}, areas: [],
    };
    if (!out.incident && out.id) {
      var parts = out.id.split("-");
      if (parts.length >= 3) out.incident = parts.slice(2).join("-");
    }
    if (info) {
      out.event = clean(tag(info, "event")) || null;
      out.severity = clean(tag(info, "severity")) || null;
      out.urgency = clean(tag(info, "urgency")) || null;
      out.expiresMs = parseTime(clean(tag(info, "expires")));
      out.headline = clean(tag(info, "headline")) || null;
      out.web = safeTsunamiUrl(clean(tag(info, "web")));
      tags(info, "parameter").forEach(function (p) {
        var k = clean(tag(p, "valueName"));
        if (k) out.params[k] = clean(tag(p, "value"));
      });
      tags(info, "resource").forEach(function (r) {
        if (/json/i.test(clean(tag(r, "mimeType"))) || /json document/i.test(clean(tag(r, "resourceDesc")))) {
          out.jsonUrl = out.jsonUrl || safeTsunamiUrl(clean(tag(r, "uri")));
        }
      });
      tags(info, "area").forEach(function (a) {
        var ugc = [];
        tags(a, "geocode").forEach(function (g) { if (/UGC/i.test(clean(tag(g, "valueName")))) ugc.push(clean(tag(g, "value"))); });
        out.areas.push({ desc: clean(tag(a, "areaDesc")) || null, from: null, to: null, ugc: ugc });
      });
    }
    return out;
  }

  /* Atom summary for the latest bulletin: Category text plus the bulletin directory (for JSON when CAP has no <info>). */
  function parseAtom(xml) {
    var x = String(xml || "");
    if (!/<(?:\w+:)?feed[\s>]/.test(x)) return null;
    var entry = tag(x, "entry") || x;
    var summary = decode(tag(entry, "summary") || "");
    var m = /Category:\s*<\/strong>\s*([^<]+)/i.exec(summary);
    var href = null;
    var links = entry.match(/href="([^"]+)"/g) || [];
    for (var i = 0; i < links.length; i++) {
      var h = links[i].slice(6, -1);
      if (/\/events\/(PAAQ|PHEB)\/\d{4}\/\d\d\/\d\d\/[^/]+\/\d+\/[A-Z0-9]+\//.test(h)) { href = h; break; }
    }
    var dir = href ? safeTsunamiUrl(href.replace(/[^/]*$/, "")) : null;
    var lat = num(clean(tag(entry, "lat"))), lon = num(clean(tag(entry, "long")));
    return {
      category: m ? normCategory(m[1]) : null,
      dir: dir,
      updatedMs: parseTime(clean(tag(entry, "updated"))),
      place: clean(tag(entry, "title")) || null,
      lat: lat, lon: lon,
      title: clean(tag(x, "title")) || null,
    };
  }

  function jsonUrlFromDir(dir, twc) {
    return dir ? dir.replace(/\/?$/, "/") + twc + ".json" : null;
  }

  /* Read category + segments from the per-bulletin JSON. */
  function parseBulletinJson(j) {
    if (!j || typeof j !== "object") return null;
    var cats = [];
    var areas = [];
    var segs = Array.isArray(j.segments) ? j.segments : [];
    segs.forEach(function (s) {
      if (!s || typeof s !== "object") return;
      var c = normCategory(s.category);
      if (c) cats.push(c);
      var from = clean(s.bkp_start_location), to = clean(s.bkp_end_location);
      if (c && DANGER[c] && (from || to)) {
        areas.push({ desc: (from && to ? from + " to " + to : from || to), from: from || null, to: to || null, ugc: splitUgc(s.NWSZones) });
      }
    });
    var list = j.alerts && Array.isArray(j.alerts.areaList) ? j.alerts.areaList : [];
    list.forEach(function (grp) {
      (Array.isArray(grp) ? grp : []).forEach(function (a) {
        if (!a || typeof a !== "object") return;
        var c = normCategory(a.category);
        if (c) cats.push(c);
        if (c && DANGER[c] && !segs.length) {
          var f = clean(a.bkp_start_location), t = clean(a.bkp_end_location), z = clean(a.zone);
          var dsc = f && t ? f + " to " + t : (f || t || z);
          if (dsc) areas.push({ desc: dsc, from: f || null, to: t || null, ugc: [] });
        }
      });
    });
    return {
      categories: cats,
      areas: areas,
      bulletin: j.bulletinNr != null ? String(j.bulletinNr) : null,
      mag: num(j.eventMagnitude),
      magType: j.eventMagnitudeType ? String(j.eventMagnitudeType) : null,
      depthKm: num(j.eventDepth),
      lat: num(j.eventLat),
      lon: num(j.eventLon),
      place: j.quakeLocation ? clean(j.quakeLocation) : null,
      originMs: parseTime(j.originTime),
      issuedMs: parseTime(j.bulletinIssueTime),
      incident: j.twcEventID != null ? String(j.twcEventID) : null,
    };
  }
  function splitUgc(s) {
    var t = String(s || "").trim();
    if (!t) return [];
    return t.split("-").filter(function (p) { return /^[A-Z]{2}[CZ]\d{3}$/.test(p); });
  }

  function pickCategory(list) {
    var best = null;
    (list || []).forEach(function (c) {
      if (!c) return;
      if (best == null) { best = c; return; }
      var rb = DANGER[best] || 0, rc = DANGER[c] || 0;
      if (rc > rb) best = c;
    });
    /* A cancellation alongside a danger segment is not expected; if it happens, the danger wins. */
    if (best && !DANGER[best] && (list || []).indexOf("Cancellation") !== -1) best = "Cancellation";
    return best;
  }

  /* Build one center record from its CAP, optional Atom and optional bulletin JSON. */
  function buildCenter(def, cap, atom, bj, now) {
    if (!cap) return null;
    var j = bj || null;
    var category = null, categorySource = null;
    if (j && j.categories.length) { category = pickCategory(j.categories); categorySource = "json"; }
    if (!category && cap.event) { category = categoryFromEvent(cap.event); if (category) categorySource = "cap"; }
    if (!category && atom && atom.category) { category = atom.category; categorySource = "atom"; }
    if (/cancel/i.test(cap.msgType || "")) category = "Cancellation";
    var issuedMs = cap.sentMs != null ? cap.sentMs : (j && j.issuedMs) || (atom && atom.updatedMs) || null;
    var expiresMs = cap.expiresMs;
    var estimated = false;
    if (expiresMs == null && category && DANGER[category] && issuedMs != null) {
      expiresMs = issuedMs + NO_EXPIRY_WINDOW_MS;
      estimated = true;
    }
    var expired = expiresMs != null ? expiresMs <= now : true;
    var practice = cap.status && !/^actual$/i.test(cap.status);
    var active = !!(category && DANGER[category] && !expired && !practice);
    var lat = null, lon = null;
    var ll = cap.params.EventLatLon ? String(cap.params.EventLatLon).split(/[\s,]+/) : null;
    if (ll && ll.length >= 2) { lat = num(ll[0]); lon = num(ll[1]); }
    if (lat == null && j) { lat = j.lat; lon = j.lon; }
    if (lat == null && atom) { lat = atom.lat; lon = atom.lon; }
    if (lat != null && (lat < -90 || lat > 90)) lat = null;
    if (lon != null && (lon < -180 || lon > 180)) lon = null;
    var depth = cap.params.EventDepth ? num(String(cap.params.EventDepth).replace(/[^\d.\-]/g, "")) : null;
    if (depth == null && j) depth = j.depthKm;
    var areas = [];
    if (j && j.areas.length && category && DANGER[category]) areas = j.areas.slice();
    if (!areas.length) areas = cap.areas.filter(function (a) { return a.desc; });
    var bulletin = null;
    var idParts = String(cap.id || "").split("-");
    if (idParts.length >= 2) bulletin = idParts[1];
    if (j && j.bulletin) bulletin = j.bulletin;
    return {
      center: def.center,
      id: cap.id,
      incident: cap.incident || (j && j.incident) || null,
      bulletin: bulletin,
      category: category,
      categorySource: categorySource,
      event: cap.event || (category ? "Tsunami " + category : null),
      severity: cap.severity,
      urgency: cap.urgency,
      msgType: cap.msgType,
      capStatus: cap.status,
      issuedAt: iso(issuedMs),
      expiresAt: iso(expiresMs),
      expiryEstimated: estimated,
      expired: expired,
      active: active,
      mag: cap.params.EventPreliminaryMagnitude ? num(cap.params.EventPreliminaryMagnitude) : (j ? j.mag : null),
      magType: cap.params.EventPreliminaryMagnitudeType || (j ? j.magType : null),
      depthKm: depth,
      lat: lat == null ? null : round(lat, 3),
      lon: lon == null ? null : round(lon, 3),
      place: cap.params.EventLocationName || (j && j.place) || (atom && atom.place) || null,
      originTime: iso(parseTime(cap.params.EventOriginTime) || (j && j.originMs) || null),
      headline: cap.headline || null,
      areas: areas.slice(0, MAX_AREAS),
      url: cap.web || (atom && atom.dir) || "https://www.tsunami.gov/",
    };
  }

  /* Overall status from center records.
     quiet: every center reachable and parsed, none with an unexpired Warning/Advisory/Watch/Potential Threat.
     active: at least one such bulletin.
     partial (one center unreachable, none active on the reachable one) is reported as status "partial":
     it is not honest to call that quiet. */
  function summarize(centers, failed, now, extra) {
    var active = centers.filter(function (c) { return c.active; });
    var status;
    if (!centers.length) status = "unavailable";
    else if (active.length) status = "active";
    else if (failed.length) status = "partial";
    else status = "quiet";
    var top = null;
    active.forEach(function (c) { if (!top || (DANGER[c.category] || 0) > (DANGER[top.category] || 0)) top = c; });
    return Object.assign({
      status: status,
      source: "NOAA Tsunami.gov",
      attribution: ATTRIBUTION,
      fetchedAt: iso(now),
      partial: failed.length > 0 && centers.length > 0,
      unavailableCenters: failed.slice(),
      activeCount: active.length,
      topCategory: top ? top.category : null,
      centers: centers,
    }, extra || {});
  }

  function unavailable(now, reason) {
    return {
      status: "unavailable", source: "NOAA Tsunami.gov", attribution: ATTRIBUTION, fetchedAt: iso(now),
      partial: false, unavailableCenters: ["NTWC", "PTWC"], activeCount: 0, topCategory: null, centers: [],
      error: reason || "NOAA Tsunami.gov did not answer",
    };
  }

  /* Re-evaluate expiry at read time (edge cache / stale copies can outlive a bulletin's <expires>). */
  function reevaluate(payload, now) {
    if (!payload || !Array.isArray(payload.centers)) return payload;
    var centers = payload.centers.map(function (c) {
      var exp = c.expiresAt ? Date.parse(c.expiresAt) : null;
      var expired = exp != null && Number.isFinite(exp) ? exp <= now : true;
      var practice = c.capStatus && !/^actual$/i.test(c.capStatus);
      var active = !!(c.category && DANGER[c.category] && !expired && !practice && c.category !== "Cancellation");
      return Object.assign({}, c, { expired: expired, active: active });
    });
    var s = summarize(centers, payload.unavailableCenters || [], Date.parse(payload.fetchedAt) || now);
    return Object.assign({}, payload, s, { fetchedAt: payload.fetchedAt });
  }

  function severityFor(category) {
    if (category === "Warning") return "RED";
    if (category && DANGER[category]) return "ORANGE";
    return "INFO";
  }

  function categoryLabel(category) {
    if (category === "Information") return "Information Statement";
    if (category === "Potential Threat") return "Potential Threat";
    if (category === "Cancellation") return "Cancellation";
    return category || "Unknown";
  }

  function areaWords(c) {
    var a = (c.areas || []).map(function (x) { return x.desc; }).filter(Boolean);
    return a.length ? a.join("; ") : (c.place || "");
  }

  /* Map active bulletins to ALRT drawer rows (same shape as GDACS/NWS/ECCC rows). */
  function alertRows(payload) {
    if (!payload || !Array.isArray(payload.centers)) return [];
    if (payload.status !== "active" && payload.status !== "stale") return [];
    return payload.centers.filter(function (c) { return c.active; }).map(function (c) {
      var sev = severityFor(c.category);
      return {
        id: "tsu:" + c.center + ":" + c.id,
        source: "TSUNAMI",
        center: c.center,
        category: c.category,
        severity: sev,
        severityLabel: "Tsunami " + categoryLabel(c.category) + " · " + c.center,
        badge: c.category === "Warning" ? "WARN" : c.category === "Advisory" ? "ADV" : c.category === "Watch" ? "WATCH" : "THRT",
        title: "Tsunami " + categoryLabel(c.category) + " (" + c.center + ")" + (c.place ? " · " + c.place : ""),
        area: areaWords(c),
        updated: c.issuedAt,
        expires: c.expiresAt,
        lat: c.lat,
        lon: c.lon,
        url: c.url || "https://www.tsunami.gov/",
        stale: !!payload.stale,
      };
    });
  }

  function describe(payload, now) {
    now = now || Date.now();
    var src = ATTRIBUTION;
    if (!payload || !Array.isArray(payload.centers) || payload.status === "unavailable") {
      return { level: "unavailable", line: "TSUNAMI · UNAVAILABLE · NOAA Tsunami.gov did not answer · " + src, active: [] };
    }
    var p = reevaluate(payload, now);
    var stale = !!payload.stale || payload.status === "stale";
    var latest = p.centers.map(function (c) {
      return c.center + " latest: " + categoryLabel(c.category) + (c.category === "Information" ? " (no tsunami warning)" : "") + (c.issuedAt ? " " + c.issuedAt.slice(0, 16).replace("T", " ") + "Z" : "");
    }).join(" · ");
    var active = p.centers.filter(function (c) { return c.active; });
    var prefix = stale ? "STALE · " : "";
    if (active.length) {
      var words = active.map(function (c) { return "Tsunami " + categoryLabel(c.category) + " (" + c.center + ")" + (areaWords(c) ? " · " + areaWords(c) : ""); }).join(" | ");
      return { level: stale ? "stale" : (active.some(function (c) { return c.category === "Warning"; }) ? "critical" : "warn"), line: "TSUNAMI · " + prefix + "ACTIVE · " + words + (p.partial ? " · " + p.unavailableCenters.join("/") + " unreachable" : "") + " · " + src, active: active };
    }
    if (p.status === "partial" || (p.partial && !stale)) {
      return { level: "unavailable", line: "TSUNAMI · " + prefix + "PARTIAL · " + p.unavailableCenters.join("/") + " unreachable · no active bulletin from " + p.centers.map(function (c) { return c.center; }).join("/") + " · " + src, active: [] };
    }
    if (stale) return { level: "stale", line: "TSUNAMI · STALE · last check " + String(payload.fetchedAt || "").slice(0, 16).replace("T", " ") + "Z · 0 active bulletins then · " + src, active: [] };
    return { level: "quiet", line: "TSUNAMI · QUIET · 0 active warnings, advisories or watches · " + latest + " · " + src, active: [] };
  }

  /* Does an active bulletin belong to this USGS event? Match the tsunami incident id inside the USGS id
     (USGS "attqlyja" carries NTWC incident "tqlyja"), else epicenter within 150 km and origin within 3 h. */
  function matchEvent(payload, ev, now) {
    if (!payload || !Array.isArray(payload.centers) || !ev) return null;
    var p = reevaluate(payload, now || Date.now());
    var hit = null;
    p.centers.forEach(function (c) {
      if (!c.active || hit) return;
      var id = String(ev.id || "").toLowerCase();
      var inc = String(c.incident || "").toLowerCase();
      if (inc && id && (id === inc || (id.length > inc.length && id.slice(-inc.length) === inc))) { hit = c; return; }
      if (ev.lat != null && ev.lon != null && c.lat != null && c.lon != null) {
        var d = haversineKm(ev.lat, ev.lon, c.lat, c.lon);
        var t1 = Date.parse(ev.time), t2 = Date.parse(c.originTime || c.issuedAt);
        if (d <= 150 && Number.isFinite(t1) && Number.isFinite(t2) && Math.abs(t1 - t2) <= 3 * 3600 * 1000) hit = c;
      }
    });
    return hit;
  }
  function haversineKm(a, b, c, d) {
    var R = 6371, r = Math.PI / 180;
    var dLat = (c - a) * r, dLon = (d - b) * r;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  return {
    ATTRIBUTION: ATTRIBUTION, CENTERS: CENTERS, DANGER: DANGER, NO_EXPIRY_WINDOW_MS: NO_EXPIRY_WINDOW_MS,
    parseCap: parseCap, parseAtom: parseAtom, parseBulletinJson: parseBulletinJson, jsonUrlFromDir: jsonUrlFromDir,
    buildCenter: buildCenter, summarize: summarize, unavailable: unavailable, reevaluate: reevaluate,
    alertRows: alertRows, describe: describe, matchEvent: matchEvent, severityFor: severityFor, categoryLabel: categoryLabel,
    parseTime: parseTime, categoryFromEvent: categoryFromEvent,
  };
});
