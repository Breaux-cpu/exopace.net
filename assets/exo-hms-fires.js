/* NOAA/NESDIS Hazard Mapping System (HMS) Satellite Fire Detections parser & normalizer.
   Public-domain NOAA NESDIS ArcGIS FeatureServer mirror (CC0-1.0), no key required.
   Shared between Cloudflare Pages Function (/api/hms-fires) and /mission/ Smoke & Fire UI.
   Verified traps handled:
   - Include FID in outFields + orderByFields=FID for deterministic 2000-record pagination
   - Check properties.exceededTransferLimit (not top-level)
   - Dedupe by coordinates + YearDay + Time + Satellite (not FID alone)
   - Treat FRP == -999 (ANALYSIS rows) as unknown (null), never 0; FRP == 0 stays 0 */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_HMS_FIRES = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  var SERVICE_URL = "https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services/NOAA_Satellite_Fire_Detections_(v1)/FeatureServer/0/query";
  var ATTRIBUTION = "Source: NOAA/NESDIS Hazard Mapping System (CC0)";
  var CONUS_BBOX = [-125, 24, -66, 50];
  var PAGE_SIZE = 2000;
  var MAX_PAGES = 6;
  var MAX_STORED = 4500;

  function buildQueryUrl(offset, scope) {
    var off = Number.isFinite(Number(offset)) && Number(offset) >= 0 ? Math.floor(Number(offset)) : 0;
    var params = [
      "where=" + encodeURIComponent("1=1"),
      "outFields=" + encodeURIComponent("FID,YearDay,Time,Satellite,Method,FRP"),
      "outSR=4326",
      "orderByFields=FID",
      "resultOffset=" + off,
      "resultRecordCount=" + PAGE_SIZE,
      "geometryPrecision=3",
      "f=geojson",
    ];
    if (scope !== "global") {
      params.push("geometry=" + encodeURIComponent(CONUS_BBOX.join(",")));
      params.push("geometryType=esriGeometryEnvelope");
      params.push("inSR=4326");
      params.push("spatialRel=esriSpatialRelIntersects");
    }
    return SERVICE_URL + "?" + params.join("&");
  }

  function needsNextPage(page) {
    if (!page || typeof page !== "object") return false;
    if (page.properties && page.properties.exceededTransferLimit === true) return true;
    if (page.exceededTransferLimit === true) return true;
    return false;
  }

  function parseFrp(raw) {
    if (raw == null || raw === "") return null;
    var n = Number(raw);
    if (!Number.isFinite(n)) return null;
    if (n <= -999) return null;
    if (n < 0) return null;
    return Math.round(n * 10) / 10;
  }

  function cleanTime(raw) {
    if (raw == null) return "";
    var s = String(raw).replace(/[^0-9]/g, "");
    if (!s) return "";
    while (s.length < 4) s = "0" + s;
    return s.slice(0, 4);
  }

  function cleanYearDay(raw) {
    if (raw == null) return "";
    var s = String(raw).replace(/[^0-9]/g, "");
    return s.length === 7 ? s : s.slice(0, 10);
  }

  function fmtYearDayTime(yearDay, hhmm) {
    var parts = [];
    if (yearDay) parts.push("DOY " + yearDay);
    if (hhmm && hhmm.length === 4) parts.push(hhmm.slice(0, 2) + ":" + hhmm.slice(2, 4) + "Z");
    else if (hhmm) parts.push(hhmm);
    return parts.join(" ") || "Time unknown";
  }

  function frpBand(frp) {
    if (frp == null) return "unknown";
    if (frp >= 100) return "extreme";
    if (frp >= 50) return "high";
    if (frp >= 15) return "moderate";
    return "low";
  }

  function normalize(rawFeatures, nowMs, meta) {
    var now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    var m = meta && typeof meta === "object" ? meta : {};
    var scope = m.scope === "global" ? "global" : "conus";
    var pages = Number.isFinite(Number(m.pages)) ? Number(m.pages) : 1;
    var truncated = Boolean(m.truncated);

    if (!Array.isArray(rawFeatures)) {
      return {
        status: "unavailable",
        source: "NOAA/NESDIS HMS",
        attribution: ATTRIBUTION,
        scope: scope,
        updatedAt: new Date(now).toISOString(),
        stale: false,
        pages: pages,
        truncated: false,
        count: 0,
        counts: { total: 0, highFrp: 0, unknownFrp: 0 },
        bySatellite: {},
        byMethod: {},
        yearDays: [],
        maxFrp: null,
        fires: [],
      };
    }

    var seen = {};
    var fires = [];
    var bySatellite = {};
    var byMethod = {};
    var yearDaySet = {};
    var highFrp = 0;
    var unknownFrp = 0;
    var maxFrp = null;

    for (var i = 0; i < rawFeatures.length; i++) {
      var f = rawFeatures[i];
      if (!f || typeof f !== "object") continue;
      var g = f.geometry;
      var p = f.properties && typeof f.properties === "object" ? f.properties : {};
      if (!g || g.type !== "Point" || !Array.isArray(g.coordinates) || g.coordinates.length < 2) continue;
      var lon = Number(g.coordinates[0]);
      var lat = Number(g.coordinates[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

      var yearDay = cleanYearDay(p.YearDay != null ? p.YearDay : p.yearday);
      var time = cleanTime(p.Time != null ? p.Time : p.time);
      var sat = String(p.Satellite != null ? p.Satellite : (p.satellite || "HMS")).trim().slice(0, 32) || "HMS";
      var method = String(p.Method != null ? p.Method : (p.method || "")).trim().slice(0, 24);
      var frp = parseFrp(p.FRP != null ? p.FRP : p.frp);

      var dedupeKey = lon.toFixed(4) + "," + lat.toFixed(4) + "|" + yearDay + "|" + time + "|" + sat;
      if (seen[dedupeKey]) continue;
      seen[dedupeKey] = 1;

      var fid = p.FID != null ? String(p.FID) : (f.id != null ? String(f.id) : String(fires.length + 1));
      var item = {
        id: "HMSF-" + fid,
        lat: Math.round(lat * 10000) / 10000,
        lon: Math.round(lon * 10000) / 10000,
        yearDay: yearDay,
        time: time,
        satellite: sat,
        method: method || "UNKNOWN",
        frp: frp,
        band: frpBand(frp),
      };
      fires.push(item);

      bySatellite[sat] = (bySatellite[sat] || 0) + 1;
      byMethod[item.method] = (byMethod[item.method] || 0) + 1;
      if (yearDay) yearDaySet[yearDay] = 1;
      if (frp == null) unknownFrp++;
      else {
        if (frp >= 50) highFrp++;
        if (maxFrp == null || frp > maxFrp) maxFrp = frp;
      }
    }

    fires.sort(function (a, b) {
      var af = a.frp == null ? -1 : a.frp;
      var bf = b.frp == null ? -1 : b.frp;
      if (bf !== af) return bf - af;
      if (b.yearDay !== a.yearDay) return b.yearDay > a.yearDay ? 1 : -1;
      if (b.time !== a.time) return b.time > a.time ? 1 : -1;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });

    var totalCount = fires.length;
    if (fires.length > MAX_STORED) {
      fires = fires.slice(0, MAX_STORED);
      truncated = true;
    }

    return {
      status: totalCount === 0 ? "quiet" : "ok",
      source: "NOAA/NESDIS HMS",
      attribution: ATTRIBUTION,
      scope: scope,
      updatedAt: new Date(now).toISOString(),
      stale: false,
      pages: pages,
      truncated: truncated,
      count: totalCount,
      counts: { total: totalCount, highFrp: highFrp, unknownFrp: unknownFrp },
      bySatellite: bySatellite,
      byMethod: byMethod,
      yearDays: Object.keys(yearDaySet).sort(),
      maxFrp: maxFrp,
      fires: fires,
    };
  }

  function summarize(data) {
    if (!data || data.status === "unavailable") {
      return { level: "unavailable", short: "FIRE —", summary: "NOAA HMS fire detections unavailable." };
    }
    var n = Number(data.count) || 0;
    if (n === 0) {
      return { level: "quiet", short: "FIRE 0", summary: "0 active NOAA HMS CONUS fire detections." };
    }
    var high = data.counts && data.counts.highFrp ? data.counts.highFrp : 0;
    var maxPart = data.maxFrp != null ? (" · max FRP " + data.maxFrp + " MW") : "";
    var stalePart = data.stale ? " (cached)" : "";
    return {
      level: high > 0 ? "high" : "active",
      short: "FIRE " + n,
      summary: n + " CONUS fire detections" + (high ? (" (" + high + " high FRP)") : "") + maxPart + stalePart + ".",
    };
  }

  return {
    SERVICE_URL: SERVICE_URL,
    ATTRIBUTION: ATTRIBUTION,
    CONUS_BBOX: CONUS_BBOX,
    PAGE_SIZE: PAGE_SIZE,
    MAX_PAGES: MAX_PAGES,
    buildQueryUrl: buildQueryUrl,
    needsNextPage: needsNextPage,
    parseFrp: parseFrp,
    fmtYearDayTime: fmtYearDayTime,
    frpBand: frpBand,
    normalize: normalize,
    summarize: summarize,
  };
});
