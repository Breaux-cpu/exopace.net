/* NGA Maritime Safety Information (MSI) Broadcast Warnings parser & normalizer.
   Pure functions, no DOM. Works in the browser (window.EXO_NAVWARN), Pages Functions, and Node tests.
   Sources (public US Government work, no key):
   - Daily in-force text snapshots: https://msi.nga.mil/apology_objects/DailyMem{IV,XII,LAN,PAC,ARC}.txt
   - JSON API (preferred when portal is healthy): https://msi.nga.mil/api/publications/broadcast-warn?status=active&output=json
   Disclaimer: Source: NGA Maritime Safety Information (msi.nga.mil) — not for navigation. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_NAVWARN = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var ATTRIBUTION = "Source: NGA Maritime Safety Information (msi.nga.mil) — not for navigation";
  var STALE_AFTER_S = 36 * 3600;
  var JSON_API_URL = "https://msi.nga.mil/api/publications/broadcast-warn?status=active&output=json";
  var DAILY_FILES = [
    { area: "NAVAREA IV", key: "IV", url: "https://msi.nga.mil/apology_objects/DailyMemIV.txt" },
    { area: "NAVAREA XII", key: "XII", url: "https://msi.nga.mil/apology_objects/DailyMemXII.txt" },
    { area: "HYDROLANT", key: "LAN", url: "https://msi.nga.mil/apology_objects/DailyMemLAN.txt" },
    { area: "HYDROPAC", key: "PAC", url: "https://msi.nga.mil/apology_objects/DailyMemPAC.txt" },
    { area: "HYDROARC", key: "ARC", url: "https://msi.nga.mil/apology_objects/DailyMemARC.txt" },
  ];

  var MONTHS = {
    JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
    JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
  };

  var COLORS = {
    "GNSS/AIS": "#EF4444",
    "SECURITY": "#EF4444",
    "MINES/USV": "#EF4444",
    "ROCKET/SPACE": "#F59E0B",
    "HAZARD": "#F97316",
    "NAV_AID": "#7EB6D4",
  };

  function round(n, d) {
    var f = Math.pow(10, d);
    return Math.round(n * f) / f;
  }

  function cleanText(s, maxLen) {
    if (s == null) return "";
    var out = String(s).replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (maxLen && out.length > maxLen) out = out.slice(0, maxLen - 1).trimEnd() + "…";
    return out;
  }

  /* Parse NGA DTG: DDHHMMZ MON YY -> ISO UTC string (e.g. "251527Z DEC 26") */
  function parseDtg(dd, hh, mm, mon, yy) {
    var mIdx = MONTHS[String(mon || "").toUpperCase()];
    if (mIdx == null) return null;
    var day = Number(dd), hour = Number(hh), min = Number(mm), year = 2000 + Number(yy);
    if (!Number.isFinite(day) || !Number.isFinite(hour) || !Number.isFinite(min) || !Number.isFinite(year)) return null;
    if (day < 1 || day > 31 || hour > 23 || min > 59) return null;
    var ms = Date.UTC(year, mIdx, day, hour, min, 0);
    var d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }

  /* Parse NGA coordinate pair: DD-MM[.m][-SS[.s]]H  DDD-MM[.m][-SS[.s]]H
     Returns [lon, lat] (GeoJSON order) rounded to 4 decimals, or null if out of range. */
  function parseCoordPair(latD, latM, latS, latH, lonD, lonM, lonS, lonH) {
    var ld = Number(latD), lm = Number(latM), ls = latS != null && latS !== "" ? Number(latS) : 0;
    var od = Number(lonD), om = Number(lonM), os = lonS != null && lonS !== "" ? Number(lonS) : 0;
    if (!Number.isFinite(ld) || !Number.isFinite(lm) || !Number.isFinite(ls)) return null;
    if (!Number.isFinite(od) || !Number.isFinite(om) || !Number.isFinite(os)) return null;
    if (ld > 90 || od > 180 || lm >= 60 || om >= 60 || ls >= 60 || os >= 60) return null;
    var lat = ld + lm / 60 + ls / 3600;
    var lon = od + om / 60 + os / 3600;
    if (String(latH).toUpperCase() === "S") lat = -lat;
    if (String(lonH).toUpperCase() === "W") lon = -lon;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return [round(lon, 4), round(lat, 4)];
  }

  var COORD_RE = /\b(\d{1,2})-(\d{2}(?:\.\d+)?)(?:-(\d{2}(?:\.\d+)?))?\s*([NS])\b[,\s]+(\d{1,3})-(\d{2}(?:\.\d+)?)(?:-(\d{2}(?:\.\d+)?))?\s*([EW])\b/g;

  function extractCoords(text) {
    var pts = [];
    if (!text) return pts;
    COORD_RE.lastIndex = 0;
    var m;
    while ((m = COORD_RE.exec(text)) !== null) {
      var pt = parseCoordPair(m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
      if (pt) pts.push(pt);
    }
    return pts;
  }

  /* Split a polygon ring if consecutive vertices cross the antimeridian (|dlon| > 180).
     For crossing polygons, normalize longitudes into a continuous unwrapped ring or split cleanly. */
  function crossesAntimeridian(pts) {
    if (!pts || pts.length < 2) return false;
    for (var i = 1; i < pts.length; i++) {
      if (Math.abs(pts[i][0] - pts[i - 1][0]) > 180) return true;
    }
    return false;
  }

  function closeRing(pts) {
    if (!pts || pts.length < 3) return null;
    var ring = pts.map(function (p) { return [p[0], p[1]]; });
    var first = ring[0], last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    return ring;
  }

  function centroidOf(pts) {
    if (!pts || !pts.length) return null;
    var ref = pts[0][0], sx = 0, sy = 0;
    for (var i = 0; i < pts.length; i++) {
      var x = pts[i][0];
      while (x - ref > 180) x -= 360;
      while (ref - x > 180) x += 360;
      sx += x;
      sy += pts[i][1];
    }
    var lon = sx / pts.length;
    var lat = sy / pts.length;
    while (lon > 180) lon -= 360;
    while (lon < -180) lon += 360;
    return { lat: round(lat, 4), lon: round(lon, 4) };
  }

  /* Extract geometry from message body, handling lettered sub-areas ("AREAS BOUND BY: A. ... B. ...")
     and antimeridian crossings cleanly. */
  function buildGeometry(body) {
    var up = String(body || "").toUpperCase();
    var allPts = extractCoords(body);
    if (!allPts.length) return { geometry: null, lat: null, lon: null, pointCount: 0, antimeridian: false };

    var isArea = /AREAS?\s+BOUND\s+BY/.test(up);
    var isTrack = /TRACKLINE\s+JOINING/.test(up);
    var center = centroidOf(allPts);

    if (isArea) {
      /* Check for lettered sub-areas A. ... B. ... */
      var subBlocks = body.split(/(?:^|\n)\s*[A-Z]\.\s+/);
      var rings = [];
      if (subBlocks.length > 2) {
        for (var i = 1; i < subBlocks.length; i++) {
          var sPts = extractCoords(subBlocks[i]);
          if (sPts.length >= 3 && !crossesAntimeridian(sPts)) {
            rings.push(closeRing(sPts));
          }
        }
      }
      if (rings.length > 1) {
        return {
          geometry: { type: "MultiPolygon", coordinates: rings.map(function (r) { return [r]; }) },
          lat: center.lat, lon: center.lon, pointCount: allPts.length, antimeridian: false,
        };
      }
      if (rings.length === 1) {
        return {
          geometry: { type: "Polygon", coordinates: [rings[0]] },
          lat: center.lat, lon: center.lon, pointCount: allPts.length, antimeridian: false,
        };
      }
      if (allPts.length >= 3 && !crossesAntimeridian(allPts)) {
        return {
          geometry: { type: "Polygon", coordinates: [closeRing(allPts)] },
          lat: center.lat, lon: center.lon, pointCount: allPts.length, antimeridian: false,
        };
      }
      /* Antimeridian-crossing area: emit MultiPoint so globe never draws a wrap-around streak. */
      return {
        geometry: { type: "MultiPoint", coordinates: allPts },
        lat: center.lat, lon: center.lon, pointCount: allPts.length, antimeridian: true,
      };
    }

    if (isTrack && allPts.length >= 2) {
      if (crossesAntimeridian(allPts)) {
        return {
          geometry: { type: "MultiPoint", coordinates: allPts },
          lat: center.lat, lon: center.lon, pointCount: allPts.length, antimeridian: true,
        };
      }
      return {
        geometry: { type: "LineString", coordinates: allPts },
        lat: center.lat, lon: center.lon, pointCount: allPts.length, antimeridian: false,
      };
    }

    if (allPts.length === 1) {
      return {
        geometry: { type: "Point", coordinates: allPts[0] },
        lat: allPts[0][1], lon: allPts[0][0], pointCount: 1, antimeridian: false,
      };
    }

    return {
      geometry: { type: "MultiPoint", coordinates: allPts },
      lat: center.lat, lon: center.lon, pointCount: allPts.length, antimeridian: crossesAntimeridian(allPts),
    };
  }

  /* Category tagging: primary category + all matched categories */
  function classify(body) {
    var up = String(body || "").toUpperCase();
    var cats = [];
    if (/\bGPS\b|\bGNSS\b|NAVIGATION\s+(?:SYSTEM\s+)?(?:SIGNAL\s+)?(?:INTERFERENCE|DISRUPTION)|JAMMING|SPOOFING|\bAIS\b[^\n]{0,40}INTERFERENCE/.test(up)) {
      cats.push("GNSS/AIS");
    }
    if (/\bMINES?\b|UNMANNED\s+(?:SURFACE\s+)?VEHICLES?|\bUSV\b|\bUUV\b|DRIFTING\s+MINE|DRIFITNG\s+MINE/.test(up)) {
      cats.push("MINES/USV");
    }
    if (/PIRACY|PIRATE|ARMED\s+ROBBERY|ATTACK|SECURITY\s+INCIDENT|SUSPICIOUS|HIJACK|SKIFF/.test(up)) {
      cats.push("SECURITY");
    }
    if (/SPACE\s+(?:DEBRIS|LAUNCH|VEHICLE)|ROCKET\s+LAUNCH|LAUNCH(?:ING)?\s+OF|RE-?ENTRY|SPLASHDOWN|AEROSPACE|ROCKET\b|FALCON\b/.test(up)) {
      cats.push("ROCKET/SPACE");
    }
    if (!cats.length) cats.push("HAZARD");
    return { category: cats[0], categories: cats };
  }

  function colorFor(cat) {
    return COLORS[cat] || COLORS.HAZARD;
  }

  function normArea(raw) {
    return String(raw || "").replace(/\s+/g, " ").trim().toUpperCase();
  }

  /* Extract all message headers & bodies from one NGA DailyMem text file.
     Handles header suffixes like "HYDROPAC 808/26(83)." and "HYDROLANT 87/25(GEN).". */
  function parseDailyText(text, defaultArea) {
    if (typeof text !== "string" || !text.trim()) {
      return { messages: [], snapshotAt: null, inForceCount: 0 };
    }
    var src = text.replace(/\r/g, "");
    var hdrRe = /^\s*(NAVAREA\s+[IVX]+|HYDROLANT|HYDROPAC|HYDROARC)\s+(\d+)\/(\d{2})(?:\([A-Z0-9]+\))?\.?\s*$/gm;
    var dtRe = /^\s*(\d{2})(\d{2})(\d{2})Z\s+([A-Z]{3})\s+(\d{2})\s*$/gm;

    var dtMatches = [];
    var dm;
    while ((dm = dtRe.exec(src)) !== null) {
      dtMatches.push({
        index: dm.index,
        iso: parseDtg(dm[1], dm[2], dm[3], dm[4], dm[5]),
      });
    }

    var hdrMatches = [];
    var hm;
    while ((hm = hdrRe.exec(src)) !== null) {
      hdrMatches.push({
        index: hm.index,
        end: hm.index + hm[0].length,
        area: normArea(hm[1] || defaultArea),
        num: hm[2] + "/" + hm[3],
        year: 2000 + Number(hm[3]),
      });
    }

    var messages = [];
    var snapshotAt = null;
    var inForceCount = 0;
    var dtPtr = 0;

    for (var i = 0; i < hdrMatches.length; i++) {
      var cur = hdrMatches[i];
      var nextIdx = i + 1 < hdrMatches.length ? hdrMatches[i + 1].index : src.length;
      /* Cut body before the next DTG line if one precedes the next header */
      var bodySlice = src.slice(cur.end, nextIdx);
      bodySlice = bodySlice.replace(/\n\s*\d{6}Z\s+[A-Z]{3}\s+\d{2}\s*$/, "");

      while (dtPtr + 1 < dtMatches.length && dtMatches[dtPtr + 1].index < cur.index) {
        dtPtr++;
      }
      var issued = (dtMatches.length && dtMatches[dtPtr].index < cur.index) ? dtMatches[dtPtr].iso : null;

      /* Trap 8: "WARNINGS IN FORCE AS OF ..." is the summary index, not a warning. */
      if (/WARNINGS\s+IN\s+FORCE\s+AS\s+OF/i.test(bodySlice)) {
        if (!snapshotAt && issued) snapshotAt = issued;
        var seg = bodySlice.split(/\n\s*2\./)[0] || "";
        var listed = seg.match(/\b\d{1,4}\/\d{2}\b/g);
        if (listed) inForceCount = listed.length;
        continue;
      }

      messages.push({
        area: cur.area,
        num: cur.num,
        id: cur.area + " " + cur.num,
        issued: issued,
        body: bodySlice.trim(),
      });
    }

    return { messages: messages, snapshotAt: snapshotAt, inForceCount: inForceCount };
  }

  /* Extract cancellation targets from a message body (including cross-area cancellations
     like "CANCEL HYDROPAC 3789/26, 3790/26 AND HYDROLANT 3652/26."). */
  function extractCancellations(msg) {
    var out = [];
    if (!msg || !msg.body) return out;
    var clauseRe = /\bCANCEL\s+(?!THIS\s+MSG\b)([^.\n]+)/gi;
    var tokRe = /(NAVAREA\s+[IVX]+|HYDRO(?:LANT|PAC|ARC))|(\b\d{1,4}\/\d{2}\b)/gi;
    var cm;
    while ((cm = clauseRe.exec(msg.body)) !== null) {
      var curArea = normArea(msg.area);
      var clause = cm[1];
      tokRe.lastIndex = 0;
      var tm;
      while ((tm = tokRe.exec(clause)) !== null) {
        if (tm[1]) {
          curArea = normArea(tm[1]);
        } else if (tm[2]) {
          out.push(curArea + " " + tm[2]);
        }
      }
    }
    return out;
  }

  /* Parse self-cancel timestamp ("CANCEL THIS MSG 081736Z DEC 26") or "UNTIL FURTHER NOTICE". */
  function parseSelfCancel(body) {
    var str = String(body || "");
    var ufn = /UNTIL\s+FURTHER\s+NOTICE/i.test(str);
    var m = str.match(/CANCEL\s+THIS\s+MSG\s+(\d{2})(\d{2})(\d{2})Z\s+([A-Z]{3})\s+(\d{2})/i);
    if (m) {
      return { cancelAt: parseDtg(m[1], m[2], m[3], m[4], m[5]), untilFurtherNotice: ufn };
    }
    return { cancelAt: null, untilFurtherNotice: ufn };
  }

  function makeSummaryLine(body) {
    var lines = String(body || "")
      .split("\n")
      .map(function (l) { return l.trim(); })
      .filter(function (l) { return l && !/^\d+\.\s*$/.test(l); });
    if (!lines.length) return "Maritime broadcast warning";
    var first = lines[0];
    if (first.length < 40 && lines.length > 1) first = first + " · " + lines[1];
    return cleanText(first, 140);
  }

  /* Normalize all 5 area text payloads into a unified API payload.
     areaPayloads: [{ area, text, lastModified? }] */
  function normalizeDailyTexts(areaPayloads, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    var rawMsgs = [];
    var areasSeen = {};
    var snapshotMs = 0;
    var okAreas = 0;

    for (var i = 0; i < (areaPayloads || []).length; i++) {
      var item = areaPayloads[i];
      if (!item || typeof item.text !== "string" || !item.text.trim()) continue;
      okAreas++;
      var parsed = parseDailyText(item.text, item.area);
      areasSeen[item.area] = 0;
      if (parsed.snapshotAt) {
        var sm = Date.parse(parsed.snapshotAt);
        if (Number.isFinite(sm) && sm > snapshotMs) snapshotMs = sm;
      }
      if (item.lastModified) {
        var lm = Date.parse(item.lastModified);
        if (Number.isFinite(lm) && lm > snapshotMs) snapshotMs = lm;
      }
      for (var j = 0; j < parsed.messages.length; j++) {
        rawMsgs.push(parsed.messages[j]);
      }
    }

    if (!okAreas) {
      return unavailable(now, "NGA Maritime Safety Information files did not answer");
    }

    /* Deduplicate by id (area + num), keeping the latest text */
    var byId = {};
    for (var k = 0; k < rawMsgs.length; k++) {
      var rm = rawMsgs[k];
      byId[rm.id] = rm;
    }
    var uniqueMsgs = Object.keys(byId).map(function (id) { return byId[id]; });

    /* Trap 2: Collect all cancellations across ALL areas (handles cross-area cancellations) */
    var cancelledIds = {};
    for (var c = 0; c < uniqueMsgs.length; c++) {
      var targets = extractCancellations(uniqueMsgs[c]);
      for (var t = 0; t < targets.length; t++) {
        cancelledIds[targets[t]] = true;
      }
    }

    var warnings = [];
    var cancelledCount = 0;
    var expiredCount = 0;
    var categoryCounts = { "ROCKET/SPACE": 0, "GNSS/AIS": 0, "SECURITY": 0, "MINES/USV": 0, "HAZARD": 0 };

    for (var w = 0; w < uniqueMsgs.length; w++) {
      var msg = uniqueMsgs[w];
      /* Skip pure cancellation-only notices that just cancel older messages without active hazard text */
      if (cancelledIds[msg.id]) {
        cancelledCount++;
        continue;
      }
      var sc = parseSelfCancel(msg.body);
      /* Trap 5: Drop expired self-cancel timestamps */
      if (sc.cancelAt) {
        var cancelMs = Date.parse(sc.cancelAt);
        if (Number.isFinite(cancelMs) && cancelMs <= now) {
          expiredCount++;
          continue;
        }
      }

      var geomInfo = buildGeometry(msg.body);
      var catInfo = classify(msg.body);
      categoryCounts[catInfo.category] = (categoryCounts[catInfo.category] || 0) + 1;
      areasSeen[msg.area] = (areasSeen[msg.area] || 0) + 1;

      warnings.push({
        id: msg.id,
        area: msg.area,
        num: msg.num,
        issued: msg.issued,
        cancelAt: sc.cancelAt,
        untilFurtherNotice: sc.untilFurtherNotice,
        category: catInfo.category,
        categories: catInfo.categories,
        title: makeSummaryLine(msg.body),
        text: cleanText(msg.body, 900),
        lat: geomInfo.lat,
        lon: geomInfo.lon,
        pointCount: geomInfo.pointCount,
        antimeridian: geomInfo.antimeridian,
        geometry: geomInfo.geometry,
      });
    }

    /* Sort by priority category (GNSS/AIS, MINES/USV, SECURITY, ROCKET/SPACE, HAZARD) then newest issued */
    var catRank = { "GNSS/AIS": 0, "MINES/USV": 1, "SECURITY": 2, "ROCKET/SPACE": 3, "HAZARD": 4 };
    warnings.sort(function (a, b) {
      var ra = catRank[a.category] != null ? catRank[a.category] : 5;
      var rb = catRank[b.category] != null ? catRank[b.category] : 5;
      if (ra !== rb) return ra - rb;
      var ta = a.issued ? Date.parse(a.issued) : 0;
      var tb = b.issued ? Date.parse(b.issued) : 0;
      return tb - ta;
    });

    var snapshotIso = snapshotMs ? new Date(snapshotMs).toISOString() : null;
    var stale = snapshotMs ? ((now - snapshotMs) / 1000) > STALE_AFTER_S : false;

    return {
      status: warnings.length === 0 ? "quiet" : (stale ? "stale" : "live"),
      source: "nga-daily-text",
      attribution: ATTRIBUTION,
      snapshotAt: snapshotIso,
      fetchedAt: new Date(now).toISOString(),
      stale: stale,
      count: warnings.length,
      withCoordsCount: warnings.filter(function (x) { return x.lat != null && x.lon != null; }).length,
      cancelledDropped: cancelledCount,
      expiredDropped: expiredCount,
      areas: areasSeen,
      categories: categoryCounts,
      warnings: warnings,
    };
  }

  /* Optional parser for NGA JSON API if/when portal returns HTTP 200 JSON */
  function normalizeNgaJson(payload, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    var list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload["broadcast-warn"]) ? payload["broadcast-warn"] : null);
    if (!list) return null;
    var byArea = {};
    var warnings = [];
    var categoryCounts = { "ROCKET/SPACE": 0, "GNSS/AIS": 0, "SECURITY": 0, "MINES/USV": 0, "HAZARD": 0 };
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row || typeof row !== "object") continue;
      if (String(row.status || "").toUpperCase() === "C") continue;
      var area = normArea(row.navArea || row.area || "NGA");
      var num = String(row.msgNumber || row.number || "") + (row.msgYear ? "/" + String(row.msgYear).slice(-2) : "");
      var id = (area + " " + num).trim() || ("NGA-" + i);
      var body = String(row.text || row.msgText || "").trim();
      var sc = parseSelfCancel(body);
      if (sc.cancelAt && Date.parse(sc.cancelAt) <= now) continue;
      var geomInfo = buildGeometry(body);
      var catInfo = classify(body);
      categoryCounts[catInfo.category] = (categoryCounts[catInfo.category] || 0) + 1;
      byArea[area] = (byArea[area] || 0) + 1;
      warnings.push({
        id: id, area: area, num: num,
        issued: row.issueDate ? (Number.isFinite(Date.parse(row.issueDate)) ? new Date(Date.parse(row.issueDate)).toISOString() : null) : null,
        cancelAt: sc.cancelAt, untilFurtherNotice: sc.untilFurtherNotice,
        category: catInfo.category, categories: catInfo.categories,
        title: makeSummaryLine(body), text: cleanText(body, 900),
        lat: geomInfo.lat, lon: geomInfo.lon, pointCount: geomInfo.pointCount,
        antimeridian: geomInfo.antimeridian, geometry: geomInfo.geometry,
      });
    }
    return {
      status: warnings.length === 0 ? "quiet" : "live",
      source: "nga-json",
      attribution: ATTRIBUTION,
      snapshotAt: new Date(now).toISOString(),
      fetchedAt: new Date(now).toISOString(),
      stale: false,
      count: warnings.length,
      withCoordsCount: warnings.filter(function (x) { return x.lat != null && x.lon != null; }).length,
      cancelledDropped: 0,
      expiredDropped: 0,
      areas: byArea,
      categories: categoryCounts,
      warnings: warnings,
    };
  }

  function unavailable(nowMs, error) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    return {
      status: "unavailable",
      source: "nga-daily-text",
      attribution: ATTRIBUTION,
      snapshotAt: null,
      fetchedAt: new Date(now).toISOString(),
      stale: false,
      count: 0,
      withCoordsCount: 0,
      cancelledDropped: 0,
      expiredDropped: 0,
      areas: {},
      categories: { "ROCKET/SPACE": 0, "GNSS/AIS": 0, "SECURITY": 0, "MINES/USV": 0, "HAZARD": 0 },
      warnings: [],
      error: error || "NGA Maritime Safety Information did not answer",
    };
  }

  function ageWords(seconds) {
    if (!(seconds >= 0)) return "";
    if (seconds < 90) return "just now";
    var m = Math.round(seconds / 60);
    if (m < 90) return m + " min ago";
    var h = Math.round(m / 60);
    if (h < 48) return h + " h ago";
    return Math.round(h / 24) + " d ago";
  }

  function describe(data, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!data || typeof data !== "object" || data.status === "unavailable") {
      return {
        level: "unavailable",
        buttonLabel: "NAV —",
        shortLabel: "NAV",
        summary: "UNAVAILABLE · NGA maritime broadcast warnings did not load. Retrying automatically.",
        count: 0,
        stale: false,
        warnings: [],
        categories: {},
        attribution: ATTRIBUTION,
      };
    }
    var refIso = data.snapshotAt || data.fetchedAt;
    var refMs = refIso ? Date.parse(refIso) : NaN;
    var ageS = Number.isFinite(refMs) ? Math.max(0, Math.round((now - refMs) / 1000)) : null;
    var stale = Boolean(data.stale) || (ageS != null && ageS > STALE_AFTER_S);
    var list = Array.isArray(data.warnings) ? data.warnings : [];
    var count = list.length;
    var cats = data.categories || {};
    var hiPri = (cats["GNSS/AIS"] || 0) + (cats["SECURITY"] || 0) + (cats["MINES/USV"] || 0);
    var rocket = cats["ROCKET/SPACE"] || 0;
    var level = count === 0 ? "quiet" : (stale ? "stale" : (hiPri > 0 ? "critical" : (rocket > 0 ? "warn" : "active")));
    var parts = [];
    if (cats["ROCKET/SPACE"]) parts.push(cats["ROCKET/SPACE"] + " rocket/space");
    if (cats["GNSS/AIS"]) parts.push(cats["GNSS/AIS"] + " GNSS/AIS");
    if (cats["SECURITY"]) parts.push(cats["SECURITY"] + " security");
    if (cats["MINES/USV"]) parts.push(cats["MINES/USV"] + " mines/USV");
    var ageLabel = ageS != null ? "snapshot " + ageWords(ageS) : "";
    var prefix = stale ? "STALE" : (count === 0 ? "QUIET" : "LIVE");
    var summary = prefix + " · " + count + " active NGA warnings"
      + (parts.length ? " (" + parts.join(", ") + ")" : "")
      + (ageLabel ? " · " + ageLabel : "")
      + " · " + ATTRIBUTION;
    return {
      level: level,
      buttonLabel: count > 0 ? "NAV " + count : "NAV 0",
      shortLabel: count > 0 ? "NAV " + count : "NAV",
      summary: summary,
      count: count,
      stale: stale,
      warnings: list,
      categories: cats,
      attribution: data.attribution || ATTRIBUTION,
    };
  }

  return {
    ATTRIBUTION: ATTRIBUTION,
    STALE_AFTER_S: STALE_AFTER_S,
    JSON_API_URL: JSON_API_URL,
    DAILY_FILES: DAILY_FILES,
    parseDtg: parseDtg,
    parseCoordPair: parseCoordPair,
    extractCoords: extractCoords,
    buildGeometry: buildGeometry,
    classify: classify,
    colorFor: colorFor,
    parseDailyText: parseDailyText,
    extractCancellations: extractCancellations,
    parseSelfCancel: parseSelfCancel,
    normalizeDailyTexts: normalizeDailyTexts,
    normalizeNgaJson: normalizeNgaJson,
    unavailable: unavailable,
    describe: describe,
    ageWords: ageWords,
  };
});
