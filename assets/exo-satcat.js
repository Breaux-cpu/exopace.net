/* EXOpace on-demand CelesTrak SATCAT enrichment for satellite dossiers.
   Public source, no key:
   - https://celestrak.org/satcat/records.php?CATNR=<id>&FORMAT=JSON
   Shared by /api/satcat and the browser (/mission/). Pure functions, no I/O. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.EXO_SATCAT = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var SOURCE = "CelesTrak SATCAT";
  var CACHE_TTL_MS = 24 * 60 * 60 * 1000;

  var OBJECT_TYPES = {
    PAY: "Payload",
    "R/B": "Rocket Body",
    DEB: "Debris",
    UNK: "Unknown",
  };

  var OPS_STATUS = {
    "+": "Operational",
    "-": "Nonoperational",
    P: "Partially Operational",
    B: "Backup/Standby",
    S: "Spare",
    X: "Extended Mission",
    D: "Decayed",
    "?": "Unknown",
  };

  function cleanStr(v, maxLen) {
    if (v == null) return null;
    var s = String(v).replace(/\s+/g, " ").trim();
    if (!s) return null;
    if (maxLen && s.length > maxLen) return s.slice(0, maxLen - 1).trimEnd() + "…";
    return s;
  }

  function cleanNum(v, decimals) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    if (!Number.isFinite(n)) return null;
    if (decimals == null) return n;
    var p = Math.pow(10, decimals);
    return Math.round(n * p) / p;
  }

  /* Strip leading zeros and validate positive integer (1..9 digits, supports 6-digit CATNRs like 101783). */
  function normalizeCatnr(raw) {
    if (raw == null) return null;
    var s = String(raw).trim();
    if (!/^[0-9]{1,9}$/.test(s)) return null;
    var n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    return String(n);
  }

  function deriveRcsClass(rcsM2) {
    if (rcsM2 == null || !Number.isFinite(rcsM2) || rcsM2 < 0) return null;
    if (rcsM2 < 0.1) return "Small";
    if (rcsM2 <= 1) return "Medium";
    return "Large";
  }

  function normalizeRecord(row, fallbackCatnr) {
    if (!row || typeof row !== "object") return null;
    var norad = normalizeCatnr(row.NORAD_CAT_ID) || normalizeCatnr(fallbackCatnr);
    if (!norad) return null;
    var objectType = cleanStr(row.OBJECT_TYPE, 16);
    var opsCode = cleanStr(row.OPS_STATUS_CODE, 8);
    var decayDate = cleanStr(row.DECAY_DATE, 20);
    var rcsM2 = cleanNum(row.RCS, 4);
    var opsLabel = opsCode ? (OPS_STATUS[opsCode] || opsCode) : (decayDate ? "Decayed" : null);
    return {
      norad: norad,
      name: cleanStr(row.OBJECT_NAME, 120),
      objectId: cleanStr(row.OBJECT_ID, 32),
      objectType: objectType,
      objectTypeLabel: objectType ? (OBJECT_TYPES[objectType] || objectType) : null,
      opsStatusCode: opsCode,
      opsStatusLabel: opsLabel,
      owner: cleanStr(row.OWNER, 32),
      launchDate: cleanStr(row.LAUNCH_DATE, 20),
      launchSite: cleanStr(row.LAUNCH_SITE, 32),
      decayDate: decayDate,
      periodMin: cleanNum(row.PERIOD, 2),
      inclinationDeg: cleanNum(row.INCLINATION, 2),
      apogeeKm: cleanNum(row.APOGEE, 1),
      perigeeKm: cleanNum(row.PERIGEE, 1),
      rcsM2: rcsM2,
      rcsClassDerived: deriveRcsClass(rcsM2),
      orbitCenter: cleanStr(row.ORBIT_CENTER, 16),
      orbitType: cleanStr(row.ORBIT_TYPE, 16),
    };
  }

  /* Parse raw text from CelesTrak records.php?CATNR=<id>&FORMAT=JSON.
     Guards against HTTP 200 text/plain "No SATCAT records found" before JSON.parse. */
  function parseSatcatText(text, catnr, nowMs) {
    var normId = normalizeCatnr(catnr);
    var fetchedAt = new Date(nowMs || Date.now()).toISOString();
    var trimmed = typeof text === "string" ? text.trim() : "";
    if (!trimmed || trimmed.charAt(0) !== "[") {
      return {
        status: "not_found",
        catnr: normId,
        record: null,
        fetchedAt: fetchedAt,
        source: SOURCE,
      };
    }
    var arr;
    try {
      arr = JSON.parse(trimmed);
    } catch (_) {
      return {
        status: "not_found",
        catnr: normId,
        record: null,
        fetchedAt: fetchedAt,
        source: SOURCE,
      };
    }
    if (!Array.isArray(arr) || !arr.length) {
      return {
        status: "not_found",
        catnr: normId,
        record: null,
        fetchedAt: fetchedAt,
        source: SOURCE,
      };
    }
    var rec = normalizeRecord(arr[0], normId);
    if (!rec) {
      return {
        status: "not_found",
        catnr: normId,
        record: null,
        fetchedAt: fetchedAt,
        source: SOURCE,
      };
    }
    return {
      status: "live",
      catnr: rec.norad,
      record: rec,
      fetchedAt: fetchedAt,
      source: SOURCE,
    };
  }

  function unavailable(catnr, nowMs, error) {
    return {
      status: "unavailable",
      catnr: normalizeCatnr(catnr),
      record: null,
      fetchedAt: new Date(nowMs || Date.now()).toISOString(),
      source: SOURCE,
      error: error || "CelesTrak SATCAT could not be reached",
    };
  }

  function fmtRcs(rcsM2, rcsClassDerived) {
    if (rcsM2 == null) return "Unknown";
    var num = rcsM2 >= 10 ? rcsM2.toFixed(2) : rcsM2 >= 1 ? rcsM2.toFixed(2) : rcsM2.toFixed(4);
    return num + " m²" + (rcsClassDerived ? " (" + rcsClassDerived + ", derived)" : "");
  }

  function formatDossierRows(payload) {
    if (!payload || !payload.record) return [];
    var r = payload.record;
    var rows = [];
    if (r.objectId) rows.push(["INTL DESIG", r.objectId]);
    if (r.objectTypeLabel) rows.push(["TYPE", r.objectType && r.objectType !== r.objectTypeLabel ? r.objectTypeLabel + " (" + r.objectType + ")" : r.objectTypeLabel]);
    if (r.owner) rows.push(["OWNER", r.owner]);
    var opsVal = "Unknown";
    if (r.decayDate) {
      opsVal = (r.opsStatusLabel || "Decayed") + " (" + r.decayDate + ")";
    } else if (r.opsStatusLabel) {
      opsVal = r.opsStatusCode && r.opsStatusCode !== r.opsStatusLabel ? r.opsStatusLabel + " (" + r.opsStatusCode + ")" : r.opsStatusLabel;
    }
    rows.push(["OPS STATUS", opsVal]);
    if (r.launchDate) {
      rows.push(["LAUNCH", r.launchDate + (r.launchSite ? " · " + r.launchSite : "")]);
    }
    var orb = [];
    if (r.perigeeKm != null && r.apogeeKm != null) orb.push(Math.round(r.perigeeKm) + "×" + Math.round(r.apogeeKm) + " km");
    if (r.inclinationDeg != null) orb.push(r.inclinationDeg.toFixed(1) + "°");
    if (r.periodMin != null) orb.push(r.periodMin.toFixed(1) + " min");
    if (orb.length) rows.push(["ORBIT", orb.join(" · ")]);
    rows.push(["RCS", fmtRcs(r.rcsM2, r.rcsClassDerived)]);
    return rows;
  }

  return {
    SOURCE: SOURCE,
    CACHE_TTL_MS: CACHE_TTL_MS,
    normalizeCatnr: normalizeCatnr,
    deriveRcsClass: deriveRcsClass,
    normalizeRecord: normalizeRecord,
    parseSatcatText: parseSatcatText,
    unavailable: unavailable,
    formatDossierRows: formatDossierRows,
  };
});
