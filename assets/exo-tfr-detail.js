/* EXOpace FAA TFR detail XML parser (XNOTAM-Update).
   Public US Government source, no key:
   - https://tfr.faa.gov/download/detail_<n>_<seq>.xml
   Shared by /api/tfr-detail and unit tests. Pure functions, no I/O. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.EXO_TFR_DETAIL = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var SOURCE = "FAA tfr.faa.gov";
  var NOTAM_RE = /^\d+\/\d+$/;

  /* Known FAA NOTAM time zone offsets in minutes from UTC.
     Used only to check whether an effective time is in the future;
     displayed labels always preserve the NOTAM's original time zone. */
  var TZ_OFFSET_MIN = {
    UTC: 0,
    GMT: 0,
    Z: 0,
    AST: -240,
    EST: -300,
    EDT: -240,
    CST: -360,
    CDT: -300,
    MST: -420,
    MDT: -360,
    PST: -480,
    PDT: -420,
    AKST: -540,
    AKDT: -480,
    HST: -600,
    SST: -660,
    CHST: 600,
    GUAM: 600,
  };

  /* Strict validation against ^\d+/\d+$ (prevents SSRF and path traversal). */
  function normalizeNotam(raw) {
    if (raw == null) return null;
    var s = String(raw).trim();
    if (!NOTAM_RE.test(s)) return null;
    if (s.length > 24) return null;
    return s;
  }

  function notamXmlUrl(notam) {
    var clean = normalizeNotam(notam);
    if (!clean) return null;
    return "https://tfr.faa.gov/download/detail_" + clean.replace("/", "_") + ".xml";
  }

  function notamWebUrl(notam) {
    var clean = normalizeNotam(notam);
    if (!clean) return null;
    return "https://tfr.faa.gov/tfr3/?page=detail_" + clean.replace("/", "_");
  }

  function decodeEntities(s) {
    if (!s) return "";
    return String(s)
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
      .replace(/&#([0-9]+);/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");
  }

  function firstTag(xml, tag) {
    var re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i");
    var m = re.exec(xml);
    if (!m) return null;
    var val = decodeEntities(m[1]).replace(/\s+/g, " ").trim();
    return val || null;
  }

  function firstTagRaw(xml, tag) {
    var re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i");
    var m = re.exec(xml);
    if (!m) return null;
    var val = decodeEntities(m[1]).trim();
    return val || null;
  }

  function allBlocks(xml, tag) {
    var out = [];
    var re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "gi");
    var m;
    while ((m = re.exec(xml)) !== null) out.push(m[1]);
    return out;
  }

  function mapAltRef(code, uom) {
    var u = String(uom || "").trim().toUpperCase();
    var c = String(code || "").trim().toUpperCase();
    if (u === "FL" || c === "STD") return "FL";
    if (c === "HEI") return "AGL";
    if (c === "ALT") return "MSL";
    if (c === "AGL" || c === "MSL") return c;
    return c || (u === "FT" ? "MSL" : "");
  }

  function formatAltitudePoint(val, uom, ref) {
    if (val == null || !Number.isFinite(val)) return null;
    var u = String(uom || "").trim().toUpperCase();
    var r = mapAltRef(ref, u);
    if (r === "FL" || u === "FL") {
      return "FL" + Math.round(val);
    }
    if (val === 0 && r === "AGL") {
      return "SFC";
    }
    var nStr = Math.round(val).toLocaleString("en-US");
    var unit = u === "FT" || !u ? "ft" : u.toLowerCase();
    return r ? nStr + " " + unit + " " + r : nStr + " " + unit;
  }

  function parseAltitudeBound(block, which) {
    var rawVal = firstTag(block, "valDistVer" + which);
    if (rawVal == null) return null;
    var num = Number(rawVal);
    if (!Number.isFinite(num)) return null;
    var uom = (firstTag(block, "uomDistVer" + which) || "FT").toUpperCase();
    var code = (firstTag(block, "codeDistVer" + which) || "").toUpperCase();
    var ref = mapAltRef(code, uom);
    return {
      value: num,
      uom: ref === "FL" ? "FL" : uom,
      ref: ref || null,
      label: formatAltitudePoint(num, uom, ref),
    };
  }

  /* Format an FAA XML local/UTC timestamp preserving its original time zone. */
  function formatNotamTime(raw, tz) {
    if (!raw) return null;
    var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?(Z)?$/i.exec(String(raw).trim());
    var zone = tz ? String(tz).trim() : (m && m[3] ? "UTC" : "");
    if (!m) return zone ? String(raw).trim() + " " + zone : String(raw).trim();
    return m[1] + " " + m[2] + (zone ? " " + zone : "");
  }

  /* Convert a NOTAM timestamp with an explicit known zone to epoch ms, or null if zone is unknown.
     Never assumes UTC when a local zone is missing or unrecognized. */
  function notamTimeToEpochMs(raw, tz) {
    if (!raw) return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z)?$/i.exec(String(raw).trim());
    if (!m) return null;
    var zKey = tz ? String(tz).trim().toUpperCase() : (m[7] ? "UTC" : "");
    if (!zKey || !Object.prototype.hasOwnProperty.call(TZ_OFFSET_MIN, zKey)) return null;
    var offsetMin = TZ_OFFSET_MIN[zKey];
    var utcMs = Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6] || 0)
    );
    return utcMs - offsetMin * 60000;
  }

  function parseAreas(xml) {
    var blocks = allBlocks(xml, "aseTFRArea");
    var areas = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var lower = parseAltitudeBound(b, "Lower");
      var upper = parseAltitudeBound(b, "Upper");
      var name = firstTag(b, "txtName");
      var sched = firstTagRaw(b, "ScheduleGroup");
      var eff = sched ? firstTag(sched, "dateEffective") : null;
      var exp = sched ? firstTag(sched, "dateExpire") : null;
      var altLabel = null;
      if (lower && upper) altLabel = lower.label + " to " + upper.label;
      else if (upper) altLabel = "Up to " + upper.label;
      else if (lower) altLabel = "From " + lower.label + " up";
      if (!lower && !upper && !name) continue;
      areas.push({
        name: name || ("Area " + (i + 1)),
        lower: lower,
        upper: upper,
        altitudeLabel: altLabel,
        dateEffective: eff,
        dateExpire: exp,
      });
    }
    return areas;
  }

  function summarizeAltitudes(areas) {
    if (!areas || !areas.length) return null;
    var labels = [];
    for (var i = 0; i < areas.length; i++) {
      var lbl = areas[i].altitudeLabel;
      if (lbl && labels.indexOf(lbl) === -1) labels.push(lbl);
    }
    if (!labels.length) return null;
    return labels.length === 1 ? labels[0] : labels.join("; ");
  }

  function unavailable(notam, nowMs, errorMsg) {
    var clean = normalizeNotam(notam);
    return {
      status: "unavailable",
      notam: clean,
      issued: null,
      effective: null,
      expire: null,
      untilFurtherNotice: false,
      upcoming: false,
      timeZone: null,
      expirationTimeZone: null,
      city: null,
      state: null,
      facility: null,
      codeType: null,
      areas: [],
      summaryAltitude: null,
      text: null,
      link: clean ? notamWebUrl(clean) : null,
      error: errorMsg || "FAA TFR detail unavailable",
      fetchedAt: new Date(nowMs || Date.now()).toISOString(),
      source: SOURCE,
    };
  }

  function parseTfrDetailXml(xml, notam, nowMs) {
    var now = nowMs || Date.now();
    var clean = normalizeNotam(notam);
    var body = xml == null ? "" : String(xml);
    if (!body.trim() || body.indexOf("<XNOTAM-Update") === -1 || body.indexOf("<Not") === -1) {
      return {
        status: "not_found",
        notam: clean,
        issued: null,
        effective: null,
        expire: null,
        untilFurtherNotice: false,
        upcoming: false,
        timeZone: null,
        expirationTimeZone: null,
        city: null,
        state: null,
        facility: null,
        codeType: null,
        areas: [],
        summaryAltitude: null,
        text: null,
        link: clean ? notamWebUrl(clean) : null,
        error: "No FAA detail XML found for this NOTAM",
        fetchedAt: new Date(now).toISOString(),
        source: SOURCE,
      };
    }

    /* Strip <TfrNot> when reading top-level <Not> dates so area schedules do not shadow header dates. */
    var headerPart = body.split(/<TfrNot[s>]/i)[0] || body;
    var dateIssued = firstTag(headerPart, "dateIssued");
    var dateEffective = firstTag(headerPart, "dateEffective");
    var dateExpire = firstTag(headerPart, "dateExpire");
    var timeZone = firstTag(headerPart, "codeTimeZone");
    var expirationTimeZone = firstTag(headerPart, "codeExpirationTimeZone") || timeZone;
    var city = firstTag(headerPart, "txtNameCity");
    var state = firstTag(headerPart, "txtNameUSState");
    var facility = firstTag(headerPart, "codeFacility");

    var tfrNotIdx = body.search(/<TfrNot[s>]/i);
    var tfrPart = tfrNotIdx >= 0 ? body.slice(tfrNotIdx) : body;
    var codeType = firstTag(tfrPart, "codeType");
    var areas = parseAreas(tfrPart);
    var text = firstTagRaw(body, "txtDescrUSNS") || firstTagRaw(body, "txtDescrTraditional") || null;
    if (text && text.length > 2400) text = text.slice(0, 2399).trimEnd() + "…";

    /* Fall back to first area schedule only if header had no effective/expire date. */
    if (!dateEffective && areas.length && areas[0].dateEffective) dateEffective = areas[0].dateEffective;
    if (!dateExpire && areas.length && areas[0].dateExpire) dateExpire = areas[0].dateExpire;

    var untilFurtherNotice = !dateExpire;
    var effEpoch = notamTimeToEpochMs(dateEffective, timeZone);
    var upcoming = effEpoch != null && effEpoch > now + 5 * 60 * 1000;

    return {
      status: "live",
      notam: clean,
      issued: dateIssued,
      effective: dateEffective
        ? { raw: dateEffective, timeZone: timeZone, label: formatNotamTime(dateEffective, timeZone) }
        : null,
      expire: {
        raw: dateExpire || null,
        timeZone: dateExpire ? expirationTimeZone : null,
        label: dateExpire ? formatNotamTime(dateExpire, expirationTimeZone) : "Until further notice",
        untilFurtherNotice: untilFurtherNotice,
      },
      untilFurtherNotice: untilFurtherNotice,
      upcoming: upcoming,
      timeZone: timeZone,
      expirationTimeZone: expirationTimeZone,
      city: city,
      state: state,
      facility: facility,
      codeType: codeType,
      areas: areas,
      summaryAltitude: summarizeAltitudes(areas),
      text: text,
      link: clean ? notamWebUrl(clean) : null,
      fetchedAt: new Date(now).toISOString(),
      source: SOURCE,
    };
  }

  return {
    SOURCE: SOURCE,
    normalizeNotam: normalizeNotam,
    notamXmlUrl: notamXmlUrl,
    notamWebUrl: notamWebUrl,
    formatAltitudePoint: formatAltitudePoint,
    formatNotamTime: formatNotamTime,
    notamTimeToEpochMs: notamTimeToEpochMs,
    parseTfrDetailXml: parseTfrDetailXml,
    unavailable: unavailable,
  };
});
