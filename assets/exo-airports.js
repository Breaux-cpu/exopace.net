/* FAA NAS Airport Events parser, XML closure merger, and UI descriptor.
   Sources:
     - https://nasstatus.faa.gov/api/airport-events (JSON)
     - https://nasstatus.faa.gov/api/airport-status-information (XML, optional multi-NOTAM merge)
   Honest labeling rule:
     - airportClosure non-null -> AIRPORT CLOSURE
     - freeForm matching "CLSD TO <...>" -> RESTRICTION: closed to <...> (never bare CLOSED)
     - freeForm matching "CLSD" without "TO" -> CLOSURE (see NOTAM)
   Works in browser (window.EXO_AIRPORTS) and Node/Workers (module.exports). */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_AIRPORTS = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  "use strict";

  var SEVERITY = {
    GROUND_STOP: 4,
    AIRPORT_CLOSURE: 4,
    GROUND_DELAY: 3,
    DELAY: 3,
    RESTRICTION: 2,
    CLOSURE_NOTAM: 2,
    DEICING: 1,
  };

  var BADGES = {
    GROUND_STOP: "STOP",
    AIRPORT_CLOSURE: "CLOSED",
    GROUND_DELAY: "GDP",
    DELAY: "DELAY",
    RESTRICTION: "RESTR",
    CLOSURE_NOTAM: "NOTAM",
    DEICING: "DEICE",
  };

  function colorHex(kind) {
    if (kind === "GROUND_STOP" || kind === "AIRPORT_CLOSURE") return "#EF4444";
    if (kind === "GROUND_DELAY" || kind === "DELAY") return "#F59E0B";
    if (kind === "RESTRICTION" || kind === "CLOSURE_NOTAM") return "#e5a23c";
    return "#7eb6d4";
  }

  function finiteNum(v) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim()) {
      var n = Number(v.trim());
      if (Number.isFinite(n)) return n;
    }
    return null;
  }

  function decodeXmlEntities(s) {
    return String(s || "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .trim();
  }

  function extractNotamKey(text) {
    var m = String(text || "").match(/![A-Z0-9]{3,4}\s+(\d+\/\d+)/i);
    if (m) return m[1];
    return String(text || "").trim().toUpperCase().slice(0, 64);
  }

  function classifyNotam(simpleText, fallbackText) {
    var raw = String(simpleText || fallbackText || "").trim();
    var mTo = raw.match(/\bCLSD\s+TO\s+(.+?)(?:\s+\d{10}-\d{10}|$)/i);
    if (mTo && mTo[1]) {
      return {
        kind: "RESTRICTION",
        badge: BADGES.RESTRICTION,
        label: "RESTRICTION: closed to " + mTo[1].trim(),
        notam: raw,
      };
    }
    if (/\bCLSD\b/i.test(raw)) {
      return {
        kind: "CLOSURE_NOTAM",
        badge: BADGES.CLOSURE_NOTAM,
        label: "CLOSURE (see NOTAM)",
        notam: raw,
      };
    }
    return {
      kind: "RESTRICTION",
      badge: BADGES.RESTRICTION,
      label: fallbackText ? ("RESTRICTION: " + String(fallbackText).trim()) : "RESTRICTION (see NOTAM)",
      notam: raw,
    };
  }

  function parseXmlClosures(xmlText) {
    if (typeof xmlText !== "string" || !xmlText.trim()) return [];
    var listMatch = xmlText.match(/<Airport_Closure_List>([\s\S]*?)<\/Airport_Closure_List>/i);
    if (!listMatch) return [];
    var body = listMatch[1];
    var out = [];
    var re = /<Airport>([\s\S]*?)<\/Airport>/gi;
    var m;
    while ((m = re.exec(body)) !== null) {
      var block = m[1];
      var arptM = block.match(/<ARPT>([\s\S]*?)<\/ARPT>/i);
      var reasonM = block.match(/<Reason>([\s\S]*?)<\/Reason>/i);
      var startM = block.match(/<Start>([\s\S]*?)<\/Start>/i);
      var reopenM = block.match(/<Reopen>([\s\S]*?)<\/Reopen>/i);
      var arpt = arptM ? decodeXmlEntities(arptM[1]).toUpperCase() : "";
      var reason = reasonM ? decodeXmlEntities(reasonM[1]) : "";
      if (!arpt || !reason) continue;
      out.push({
        airportId: arpt,
        reason: reason,
        notamKey: extractNotamKey(reason),
        startText: startM ? decodeXmlEntities(startM[1]) : null,
        endText: reopenM ? decodeXmlEntities(reopenM[1]) : null,
      });
    }
    return out;
  }

  function parseAirportEvents(jsonArray, xmlText) {
    var rows = Array.isArray(jsonArray) ? jsonArray : [];
    var events = [];
    var airportMeta = {};
    var seenNotams = {};

    for (var i = 0; i < rows.length; i++) {
      var a = rows[i];
      if (!a || !a.airportId) continue;
      var code = String(a.airportId).trim().toUpperCase();
      var name = typeof a.airportLongName === "string" ? a.airportLongName.trim() : code;
      var lat = finiteNum(a.latitude);
      var lon = finiteNum(a.longitude);
      var cfg = a.airportConfig && typeof a.airportConfig === "object" ? {
        arrRunway: a.airportConfig.arrivalRunwayConfig || null,
        depRunway: a.airportConfig.departureRunwayConfig || null,
        arrivalRate: finiteNum(a.airportConfig.arrivalRate),
      } : null;
      airportMeta[code] = { airportId: code, airportName: name, lat: lat, lon: lon, config: cfg };

      if (a.groundStop && typeof a.groundStop === "object") {
        var gs = a.groundStop;
        var gsReason = gs.impactingCondition || gs.reason || "Ground Stop";
        events.push({
          id: code + ":GS",
          airportId: code,
          airportName: name,
          lat: lat,
          lon: lon,
          kind: "GROUND_STOP",
          badge: BADGES.GROUND_STOP,
          severity: SEVERITY.GROUND_STOP,
          label: "GROUND STOP · " + gsReason,
          detail: gs.endTime ? ("Until " + gs.endTime) : (gs.probabilityOfExtension ? ("Ext prob " + gs.probabilityOfExtension) : ""),
          notam: null,
          endTime: gs.endTime || null,
          config: cfg,
        });
      }

      if (a.airportClosure && typeof a.airportClosure === "object") {
        var ac = a.airportClosure;
        var acText = ac.simpleText || ac.text || ac.reason || "Airport closed";
        events.push({
          id: code + ":CLOSURE",
          airportId: code,
          airportName: name,
          lat: lat,
          lon: lon,
          kind: "AIRPORT_CLOSURE",
          badge: BADGES.AIRPORT_CLOSURE,
          severity: SEVERITY.AIRPORT_CLOSURE,
          label: "AIRPORT CLOSURE",
          detail: acText,
          notam: acText,
          endTime: ac.endTime || null,
          config: cfg,
        });
      }

      if (a.groundDelay && typeof a.groundDelay === "object") {
        var gd = a.groundDelay;
        var avg = gd.avgDelay != null ? ("avg " + gd.avgDelay + " min") : "";
        var gdReason = gd.impactingCondition || gd.reason || "";
        events.push({
          id: code + ":GDP",
          airportId: code,
          airportName: name,
          lat: lat,
          lon: lon,
          kind: "GROUND_DELAY",
          badge: BADGES.GROUND_DELAY,
          severity: SEVERITY.GROUND_DELAY,
          label: "GROUND DELAY" + (avg ? " · " + avg : ""),
          detail: gdReason,
          notam: null,
          endTime: gd.endTime || null,
          config: cfg,
        });
      }

      if (a.arrivalDelay && typeof a.arrivalDelay === "object") {
        var ad = a.arrivalDelay;
        var adMin = ad.arrivalDeparture && ad.arrivalDeparture.min ? ad.arrivalDeparture.min : (ad.min || "");
        var adMax = ad.arrivalDeparture && ad.arrivalDeparture.max ? ad.arrivalDeparture.max : (ad.max || "");
        var adRange = adMin && adMax ? (adMin + "–" + adMax) : (adMax || adMin || "");
        events.push({
          id: code + ":AD",
          airportId: code,
          airportName: name,
          lat: lat,
          lon: lon,
          kind: "DELAY",
          badge: BADGES.DELAY,
          severity: SEVERITY.DELAY,
          label: "ARRIVAL DELAY" + (adRange ? " · " + adRange : ""),
          detail: ad.reason || "",
          notam: null,
          endTime: null,
          config: cfg,
        });
      }

      if (a.departureDelay && typeof a.departureDelay === "object") {
        var dd = a.departureDelay;
        var ddMin = dd.arrivalDeparture && dd.arrivalDeparture.min ? dd.arrivalDeparture.min : (dd.min || "");
        var ddMax = dd.arrivalDeparture && dd.arrivalDeparture.max ? dd.arrivalDeparture.max : (dd.max || "");
        var ddRange = ddMin && ddMax ? (ddMin + "–" + ddMax) : (ddMax || ddMin || "");
        events.push({
          id: code + ":DD",
          airportId: code,
          airportName: name,
          lat: lat,
          lon: lon,
          kind: "DELAY",
          badge: BADGES.DELAY,
          severity: SEVERITY.DELAY,
          label: "DEPARTURE DELAY" + (ddRange ? " · " + ddRange : ""),
          detail: dd.reason || "",
          notam: null,
          endTime: null,
          config: cfg,
        });
      }

      if (a.freeForm && typeof a.freeForm === "object") {
        var ff = a.freeForm;
        var cls = classifyNotam(ff.simpleText, ff.text);
        var nKey = extractNotamKey(cls.notam);
        seenNotams[code + ":" + nKey] = true;
        events.push({
          id: code + ":FF:" + (ff.notamNumber != null ? ff.notamNumber : nKey),
          airportId: code,
          airportName: name,
          lat: lat,
          lon: lon,
          kind: cls.kind,
          badge: cls.badge,
          severity: SEVERITY[cls.kind],
          label: cls.label,
          detail: cls.notam,
          notam: cls.notam,
          endTime: ff.endTime || null,
          config: cfg,
        });
      }

      if (a.deicing && typeof a.deicing === "object") {
        var dc = a.deicing;
        events.push({
          id: code + ":DEICE",
          airportId: code,
          airportName: name,
          lat: lat,
          lon: lon,
          kind: "DEICING",
          badge: BADGES.DEICING,
          severity: SEVERITY.DEICING,
          label: "DEICING ACTIVE",
          detail: dc.expTime ? ("Until " + dc.expTime) : "",
          notam: null,
          endTime: dc.expTime || null,
          config: cfg,
        });
      }
    }

    var xmlClosures = parseXmlClosures(xmlText);
    for (var j = 0; j < xmlClosures.length; j++) {
      var xc = xmlClosures[j];
      var key = xc.airportId + ":" + xc.notamKey;
      if (seenNotams[key]) continue;
      seenNotams[key] = true;
      var meta = airportMeta[xc.airportId] || { airportId: xc.airportId, airportName: xc.airportId, lat: null, lon: null, config: null };
      var xcls = classifyNotam(xc.reason, "");
      events.push({
        id: xc.airportId + ":XML:" + xc.notamKey,
        airportId: xc.airportId,
        airportName: meta.airportName,
        lat: meta.lat,
        lon: meta.lon,
        kind: xcls.kind,
        badge: xcls.badge,
        severity: SEVERITY[xcls.kind],
        label: xcls.label,
        detail: xcls.notam,
        notam: xcls.notam,
        endTime: xc.endText || null,
        config: meta.config,
      });
    }

    events.sort(function (a, b) {
      if (b.severity !== a.severity) return b.severity - a.severity;
      return a.airportId < b.airportId ? -1 : (a.airportId > b.airportId ? 1 : 0);
    });

    return events;
  }

  function countByKind(events) {
    var c = { stops: 0, closures: 0, delays: 0, restrictions: 0, deicing: 0, total: 0 };
    if (!Array.isArray(events)) return c;
    for (var i = 0; i < events.length; i++) {
      var k = events[i].kind;
      c.total++;
      if (k === "GROUND_STOP") c.stops++;
      else if (k === "AIRPORT_CLOSURE") c.closures++;
      else if (k === "GROUND_DELAY" || k === "DELAY") c.delays++;
      else if (k === "RESTRICTION" || k === "CLOSURE_NOTAM") c.restrictions++;
      else if (k === "DEICING") c.deicing++;
    }
    return c;
  }

  function describe(payload) {
    if (!payload || payload.status === "unavailable" || !Array.isArray(payload.events)) {
      return {
        level: "unavailable",
        pill: "NAS —",
        line: "FAA NAS status unavailable",
        summary: "FAA NAS airport events unavailable right now.",
        counts: countByKind([]),
        events: [],
        updatedAt: null,
      };
    }
    var events = payload.events;
    var c = payload.counts || countByKind(events);
    if (!events.length) {
      return {
        level: "quiet",
        pill: "NAS 0",
        line: "No active FAA NAS events",
        summary: "0 active FAA NAS ground stops, delays, restrictions, or deicing events.",
        counts: c,
        events: [],
        updatedAt: payload.updatedAt || null,
      };
    }
    var urgent = c.stops > 0 || c.closures > 0;
    var level = urgent ? "urgent" : "active";
    var pill = c.stops > 0 ? ("NAS STOP " + c.stops) : ("NAS " + c.total);
    var parts = [];
    if (c.stops) parts.push(c.stops + " ground stop" + (c.stops === 1 ? "" : "s"));
    if (c.closures) parts.push(c.closures + " closure" + (c.closures === 1 ? "" : "s"));
    if (c.delays) parts.push(c.delays + " delay" + (c.delays === 1 ? "" : "s"));
    if (c.restrictions) parts.push(c.restrictions + " restriction" + (c.restrictions === 1 ? "" : "s"));
    if (c.deicing) parts.push(c.deicing + " deicing");
    var line = parts.join(", ");
    var summary = "FAA NAS: " + line + (payload.source === "kv-stale" ? " (cached)" : "") + ".";
    return {
      level: level,
      pill: pill,
      line: line,
      summary: summary,
      counts: c,
      events: events,
      updatedAt: payload.updatedAt || null,
    };
  }

  return {
    colorHex: colorHex,
    classifyNotam: classifyNotam,
    parseXmlClosures: parseXmlClosures,
    parseAirportEvents: parseAirportEvents,
    countByKind: countByKind,
    describe: describe,
  };
});
