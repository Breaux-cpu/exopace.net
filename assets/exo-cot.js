/* Clean-room ATAK Cursor on Target (CoT v2.0) XML generator and /mission/ download wiring.
   Zero ATAK SDK or GPL code. Emits standard MITRE CoT v2.0 XML with all 12 required fields.
   Verified type codes ONLY:
   - Observer (friendly ground unit): a-f-G-U-C
   - Unknown aircraft:                a-u-A
   - Spot marker (sat/quake/haz/alrt): b-m-p-s-m
   NEVER b-a-o-can (Cancel Alert) and NEVER a-u-P (unconfirmed). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_COT = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var UNKNOWN_ERROR = 9999999.0;
  var TYPES = {
    OBSERVER: "a-f-G-U-C",
    AIRCRAFT: "a-u-A",
    SPOT: "b-m-p-s-m",
  };
  var FORBIDDEN_TYPES = new Set(["b-a-o-can", "a-u-P"]);
  var DEFAULT_OBS = {
    lat: 35.3418,
    lon: -89.897,
    hae: 90.0,
    callsign: "EXOPACE-GS",
    remarks: "EXOpace Ground Station (Millington, TN)",
  };

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function escapeXml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function safeId(value, fallback) {
    var cleaned = String(value == null ? "" : value)
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return cleaned || (fallback || "TARGET");
  }

  function filenameFor(uid) {
    var slug = safeId(uid, "target").toLowerCase();
    if (slug.startsWith("exopace-")) return slug + ".cot";
    return "exopace-" + slug + ".cot";
  }

  function isoTime(input, fallbackMs) {
    if (input instanceof Date && Number.isFinite(input.getTime())) return input.toISOString();
    if (typeof input === "number" && Number.isFinite(input)) return new Date(input).toISOString();
    if (typeof input === "string" && input.trim()) {
      var parsed = Date.parse(input);
      if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
    }
    return new Date(fallbackMs != null ? fallbackMs : Date.now()).toISOString();
  }

  function buildEvent(opts) {
    if (!opts || typeof opts !== "object") throw new Error("CoT options required");
    var lat = num(opts.lat);
    var lon = num(opts.lon);
    if (lat == null || lat < -90 || lat > 90) throw new Error("Valid CoT latitude (-90..90) required");
    if (lon == null || lon < -180 || lon > 180) throw new Error("Valid CoT longitude (-180..180) required");

    var type = String(opts.type || TYPES.SPOT).trim();
    if (!type || FORBIDDEN_TYPES.has(type)) {
      throw new Error("Forbidden or empty CoT type: " + type);
    }

    var uid = String(opts.uid || "EXOPACE-TARGET").trim();
    var how = String(opts.how || "m-g").trim();
    var nowMs = opts.now != null ? (opts.now instanceof Date ? opts.now.getTime() : Number(opts.now)) : Date.now();
    if (!Number.isFinite(nowMs)) nowMs = Date.now();
    var staleMinutes = num(opts.staleMinutes);
    if (staleMinutes == null || staleMinutes <= 0) staleMinutes = 15;

    var time = isoTime(opts.time, nowMs);
    var start = isoTime(opts.start, Date.parse(time));
    var stale = isoTime(opts.stale, Date.parse(start) + Math.round(staleMinutes * 60 * 1000));

    var haeNum = num(opts.hae);
    var ceNum = num(opts.ce);
    var leNum = num(opts.le);
    var hae = (haeNum != null ? haeNum : UNKNOWN_ERROR).toFixed(1);
    var ce = (ceNum != null ? ceNum : UNKNOWN_ERROR).toFixed(1);
    var le = (leNum != null ? leNum : UNKNOWN_ERROR).toFixed(1);

    var callsign = String(opts.callsign || uid).trim();
    var remarks = String(opts.remarks || "Exported from EXOpace").trim();

    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<event version="2.0"' +
      ' uid="' + escapeXml(uid) + '"' +
      ' type="' + escapeXml(type) + '"' +
      ' how="' + escapeXml(how) + '"' +
      ' time="' + escapeXml(time) + '"' +
      ' start="' + escapeXml(start) + '"' +
      ' stale="' + escapeXml(stale) + '">' +
      '<point lat="' + lat.toFixed(6) + '"' +
      ' lon="' + lon.toFixed(6) + '"' +
      ' hae="' + hae + '"' +
      ' ce="' + ce + '"' +
      ' le="' + le + '" />' +
      '<detail>' +
      '<contact callsign="' + escapeXml(callsign) + '" />' +
      '<remarks>' + escapeXml(remarks) + '</remarks>' +
      '</detail>' +
      '</event>\n'
    );
  }

  function forObserver(opts) {
    opts = opts || {};
    var lat = num(opts.lat);
    var lon = num(opts.lon);
    if (lat == null || lon == null) {
      lat = DEFAULT_OBS.lat;
      lon = DEFAULT_OBS.lon;
    }
    var uid = "EXOPACE-OBS";
    var parts = [opts.remarks || DEFAULT_OBS.remarks];
    if (opts.mgrs) parts.push("MGRS " + opts.mgrs);
    return {
      uid: uid,
      type: TYPES.OBSERVER,
      filename: filenameFor(uid),
      xml: buildEvent({
        uid: uid,
        type: TYPES.OBSERVER,
        how: "h-e",
        lat: lat,
        lon: lon,
        hae: num(opts.hae) != null ? num(opts.hae) : DEFAULT_OBS.hae,
        ce: opts.ce,
        le: opts.le,
        staleMinutes: 15,
        callsign: opts.callsign || DEFAULT_OBS.callsign,
        remarks: parts.join(" · "),
        now: opts.now,
      }),
    };
  }

  function forSatellite(opts) {
    opts = opts || {};
    var id = safeId(opts.norad || opts.id || opts.label, "SAT");
    var uid = "EXOPACE-SAT-" + id;
    var altKm = num(opts.altKm);
    var parts = [];
    if (opts.norad) parts.push("NORAD " + opts.norad + " subpoint");
    else parts.push("Satellite subpoint");
    if (altKm != null) parts.push("alt " + Math.round(altKm) + " km");
    if (opts.mgrs) parts.push("MGRS " + opts.mgrs);
    return {
      uid: uid,
      type: TYPES.SPOT,
      filename: filenameFor(uid),
      xml: buildEvent({
        uid: uid,
        type: TYPES.SPOT,
        how: "m-g",
        lat: opts.lat,
        lon: opts.lon,
        hae: altKm != null ? altKm * 1000 : UNKNOWN_ERROR,
        staleMinutes: 5,
        callsign: opts.label || ("SAT-" + id),
        remarks: parts.join(" · "),
        now: opts.now,
      }),
    };
  }

  function forAircraft(opts) {
    opts = opts || {};
    var id = safeId(opts.hex || opts.id || opts.callsign, "AIR");
    var uid = "EXOPACE-AIR-" + id;
    var parts = ["Unknown aircraft track"];
    if (opts.hex) parts.push("ICAO " + opts.hex);
    if (opts.remarks) parts.push(opts.remarks);
    return {
      uid: uid,
      type: TYPES.AIRCRAFT,
      filename: filenameFor(uid),
      xml: buildEvent({
        uid: uid,
        type: TYPES.AIRCRAFT,
        how: "m-g",
        lat: opts.lat,
        lon: opts.lon,
        hae: num(opts.altM) != null ? num(opts.altM) : UNKNOWN_ERROR,
        staleMinutes: 5,
        callsign: opts.callsign || ("AIR-" + id),
        remarks: parts.join(" · "),
        now: opts.now,
      }),
    };
  }

  function forSpot(opts) {
    opts = opts || {};
    var kind = safeId(opts.kind || "SPOT", "SPOT").toUpperCase();
    var id = safeId(opts.id || opts.title, "1");
    var uid = "EXOPACE-" + kind + "-" + id;
    return {
      uid: uid,
      type: TYPES.SPOT,
      filename: filenameFor(uid),
      xml: buildEvent({
        uid: uid,
        type: TYPES.SPOT,
        how: "m-g",
        lat: opts.lat,
        lon: opts.lon,
        hae: num(opts.hae) != null ? num(opts.hae) : UNKNOWN_ERROR,
        staleMinutes: num(opts.staleMinutes) || 60,
        callsign: opts.title || opts.callsign || uid,
        remarks: opts.remarks || ("EXOpace " + kind.toLowerCase() + " marker"),
        now: opts.now,
      }),
    };
  }

  function validCoords(obj) {
    if (!obj) return false;
    var lat = num(obj.lat);
    var lon = num(obj.lon);
    return lat != null && lon != null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  function buildFromState(state) {
    state = state || {};
    var now = state.now;
    var t = state.target;
    if (validCoords(t)) {
      if (t.norad || t.kind === "satellite") {
        return forSatellite({ norad: t.norad, id: t.id, label: t.label, lat: t.lat, lon: t.lon, altKm: t.altKm, mgrs: t.mgrs, now: now });
      }
      if (t.kind === "aircraft") {
        return forAircraft({ hex: t.id, callsign: t.label, lat: t.lat, lon: t.lon, altM: t.altM, now: now });
      }
      return forSpot({ kind: t.kind || "TARGET", id: t.id || t.label, title: t.label || "EXOpace Target", lat: t.lat, lon: t.lon, remarks: t.mgrs ? ("MGRS " + t.mgrs) : "EXOpace target", now: now });
    }
    if (validCoords(state.alert)) {
      return forSpot({ kind: "ALRT", id: state.alert.id, title: state.alert.title, lat: state.alert.lat, lon: state.alert.lon, remarks: "Emergency alert (GDACS/NWS)", now: now });
    }
    if (validCoords(state.hazard)) {
      return forSpot({ kind: "HAZ", id: state.hazard.id, title: state.hazard.title, lat: state.hazard.lat, lon: state.hazard.lon, remarks: "NASA EONET natural hazard", now: now });
    }
    if (validCoords(state.quake)) {
      return forSpot({ kind: "EQ", id: state.quake.id, title: state.quake.title, lat: state.quake.lat, lon: state.quake.lon, remarks: "USGS M4.5+ earthquake", now: now });
    }
    return forObserver(Object.assign({}, state.observer || {}, { now: now }));
  }

  /* Browser wiring for /mission/ #exo-pill-cot button */
  function bootBrowser() {
    if (typeof document === "undefined") return;
    var btn = document.getElementById("exo-pill-cot");
    if (!btn) return;
    btn.addEventListener("click", function () {
      var target = null;
      try {
        if (window.EXO && window.EXO.state && window.EXO.state.read) target = window.EXO.state.read();
      } catch (e) { target = null; }
      var out = buildFromState({
        target: target,
        alert: window.EXO_ALERTS_TARGET || null,
        hazard: window.EXO_HAZARDS_TARGET || null,
        quake: window.EXO_SEISMIC_TARGET || null,
        observer: window.EXO_OBSERVER || null,
        now: Date.now(),
      });
      window.EXO_COT_LAST = out;
      try {
        var blob = new Blob([out.xml], { type: "application/xml;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = out.filename;
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
          try { document.body.removeChild(a); } catch (e) { /* ignore */ }
          try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        }, 250);
      } catch (e) { /* headless/no-blob fallback */ }
      var orig = btn.getAttribute("data-label") || btn.textContent;
      btn.setAttribute("data-label", orig);
      btn.textContent = "CoT ✓";
      clearTimeout(btn._t);
      btn._t = setTimeout(function () { btn.textContent = orig; }, 1600);
    });
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootBrowser);
    else bootBrowser();
  }

  return {
    TYPES: TYPES,
    UNKNOWN_ERROR: UNKNOWN_ERROR,
    DEFAULT_OBS: DEFAULT_OBS,
    escapeXml: escapeXml,
    filenameFor: filenameFor,
    buildEvent: buildEvent,
    forObserver: forObserver,
    forSatellite: forSatellite,
    forAircraft: forAircraft,
    forSpot: forSpot,
    buildFromState: buildFromState,
  };
});
