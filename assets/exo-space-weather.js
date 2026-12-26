/* EXOpace space weather: plain-language NOAA SWPC status for /mission/ and /system/.
   Pure functions, no DOM. Works in the browser (window.EXO_SPACE_WX) and in node tests. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_SPACE_WX = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var G_TEXT = ["none", "minor", "moderate", "strong", "severe", "extreme"];
  var STALE_AFTER_S = 6 * 3600; /* SWPC issues scales every few minutes and Kp every 3 h */

  function num(v) {
    if (v == null || v === "") return null;
    var n = Number(String(v).trim());
    return Number.isFinite(n) ? n : null;
  }
  function scale(v) {
    var n = num(v);
    if (n == null) return null;
    n = Math.floor(n);
    return n >= 0 && n <= 5 ? n : null;
  }
  function utc(tag) {
    if (!tag) return null;
    var s = String(tag).trim().replace(" ", "T");
    if (!/(Z|[+-]\d\d:?\d\d)$/.test(s)) s += "Z";
    var t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }

  /* noaa-scales.json: {"0": {current}, "1".."3": forecasts, "-1": yesterday}. Current = "0". */
  function parseScales(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    var cur = payload["0"];
    if (!cur || typeof cur !== "object") return null;
    var out = {
      g: scale(cur.G && cur.G.Scale),
      r: scale(cur.R && cur.R.Scale),
      s: scale(cur.S && cur.S.Scale),
      gText: cur.G && cur.G.Text ? String(cur.G.Text) : null,
      rText: cur.R && cur.R.Text ? String(cur.R.Text) : null,
      sText: cur.S && cur.S.Text ? String(cur.S.Text) : null,
      issuedAt: cur.DateStamp ? utc(cur.DateStamp + "T" + (cur.TimeStamp || "00:00:00")) : null,
    };
    return out.g == null && out.r == null && out.s == null ? null : out;
  }

  /* noaa-planetary-k-index.json: array of {time_tag, Kp, a_running, station_count} (older copies were arrays of arrays). */
  function parseKp(payload) {
    if (!Array.isArray(payload) || !payload.length) return null;
    if (Array.isArray(payload[0])) {
      var head = payload[0].map(String);
      var ti = head.indexOf("time_tag"), ki = head.indexOf("Kp");
      if (ki < 0) return null;
      for (var j = payload.length - 1; j >= 1; j--) {
        var kv = num(payload[j] && payload[j][ki]);
        if (kv != null) return { kp: kv, kpTime: ti >= 0 ? utc(payload[j][ti]) : null };
      }
      return null;
    }
    for (var i = payload.length - 1; i >= 0; i--) {
      var row = payload[i];
      if (!row || typeof row !== "object") continue;
      var kp = num(row.Kp);
      if (kp != null) return { kp: kp, kpTime: utc(row.time_tag) };
    }
    return null;
  }

  function gFromKp(kp) {
    if (kp == null) return null;
    if (kp >= 9) return 5;
    if (kp >= 8) return 4;
    if (kp >= 7) return 3;
    if (kp >= 6) return 2;
    if (kp >= 5) return 1;
    return 0;
  }

  function fmtKp(kp) {
    return kp == null ? "—" : (Math.round(kp * 10) / 10).toFixed(1);
  }

  /* GOES X-ray flare severity tier: QUIET (< C), MINOR (C), MODERATE (M), SEVERE (X). */
  function flareTier(cls) {
    if (!cls) return null;
    var m = String(cls).trim().toUpperCase().match(/^([ABCMX])/);
    if (!m) return null;
    var letter = m[1];
    if (letter === "X") return "SEVERE";
    if (letter === "M") return "MODERATE";
    if (letter === "C") return "MINOR";
    return "QUIET";
  }

  function cleanClass(v) {
    if (!v) return null;
    var s = String(v).trim().toUpperCase();
    return /^[ABCMX]\d+(?:\.\d+)?$/.test(s) ? s : null;
  }

  /* xray-flares-latest.json: [{time_tag, current_class, max_class, max_time, ...}] */
  function parseFlare(payload) {
    var row = Array.isArray(payload) ? payload[payload.length - 1] : payload;
    if (!row || typeof row !== "object") return null;
    var currentClass = cleanClass(row.current_class || row.currentClass);
    var maxClass = cleanClass(row.max_class || row.maxClass);
    var maxTime = utc(row.max_time || row.maxTime);
    var timeTag = utc(row.time_tag || row.timeTag);
    if (!currentClass && !maxClass) return null;
    return {
      currentClass: currentClass,
      maxClass: maxClass,
      maxTime: maxTime,
      timeTag: timeTag,
      severity: flareTier(currentClass || maxClass),
    };
  }

  /* noaa-planetary-k-index-forecast.json: [{time_tag, kp, observed, noaa_scale}] (or array of arrays).
     Extracts future estimated/predicted rows over the next 72 hours and derives peak Kp + G-scale. */
  function parseKpForecast(payload, nowMs) {
    if (!Array.isArray(payload) || !payload.length) return null;
    var now = nowMs || Date.now();
    var minMs = now - 3 * 3600 * 1000;
    var maxMs = now + 72 * 3600 * 1000;
    var rows = [];
    if (Array.isArray(payload[0])) {
      var head = payload[0].map(String);
      var ti = head.indexOf("time_tag");
      var ki = head.indexOf("kp") >= 0 ? head.indexOf("kp") : head.indexOf("Kp");
      var oi = head.indexOf("observed");
      var si = head.indexOf("noaa_scale");
      if (ki < 0 || ti < 0) return null;
      for (var j = 1; j < payload.length; j++) {
        var r = payload[j];
        if (!Array.isArray(r)) continue;
        rows.push({ time_tag: r[ti], kp: r[ki], observed: oi >= 0 ? r[oi] : null, noaa_scale: si >= 0 ? r[si] : null });
      }
    } else {
      rows = payload;
    }
    var peakKp = null;
    var peakTime = null;
    var peakScale = null;
    var count = 0;
    for (var i = 0; i < rows.length; i++) {
      var item = rows[i];
      if (!item || typeof item !== "object") continue;
      var obs = String(item.observed || "").trim().toLowerCase();
      if (obs !== "predicted" && obs !== "estimated") continue;
      var iso = utc(item.time_tag);
      if (!iso) continue;
      var t = Date.parse(iso);
      if (!(t >= minMs && t <= maxMs)) continue;
      var kp = num(item.kp != null ? item.kp : item.Kp);
      if (kp == null) continue;
      count++;
      if (peakKp == null || kp > peakKp) {
        peakKp = kp;
        peakTime = iso;
        var ns = item.noaa_scale ? String(item.noaa_scale).trim().toUpperCase() : "";
        peakScale = /^G[0-5]$/.test(ns) ? ns : null;
      }
    }
    if (peakKp == null) return null;
    var peakG = peakScale || ("G" + gFromKp(peakKp));
    return {
      forecastPeakKp: peakKp,
      forecastPeakTime: peakTime,
      forecastPeakG: peakG,
      peakKp: peakKp,
      peakTime: peakTime,
      peakG: peakG,
      rows: count,
    };
  }

  function impactFor(g, r, s, kp) {
    var parts = [];
    if (g >= 3) parts.push("Strong geomagnetic storm: high LEO drag and orbit-prediction error, HF blackouts at high latitudes, GNSS errors, aurora far south");
    else if (g === 2) parts.push("Elevated LEO drag and polar HF degradation; GNSS may be less accurate at high latitudes");
    else if (g === 1) parts.push("Minor geomagnetic storm: slightly higher LEO drag, HF fading near the poles");
    else if (kp != null && kp >= 4) parts.push("Unsettled field: mostly nominal LEO drag, minor HF fading near the poles");
    else parts.push("Nominal LEO drag and HF/GNSS");
    if (r >= 3) parts.push("strong HF radio blackout on the sunlit side");
    else if (r >= 1) parts.push("HF radio blackout on the sunlit side (" + G_TEXT[r] + ")");
    if (s >= 2) parts.push("solar radiation storm: HF degraded in polar regions, satellite electronics risk");
    else if (s === 1) parts.push("minor solar radiation storm: slight HF degradation in polar regions");
    var text = parts.join("; ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function levelFor(g, r, s, kp) {
    var worst = Math.max(g || 0, r || 0, s || 0);
    if (worst >= 1 || (kp != null && kp >= 5)) return "STORM";
    if (kp != null && kp >= 4) return "ACTIVE";
    return "QUIET";
  }

  /* Build the normalized payload the API returns. scales/kp/flare/forecast may be null independently. */
  function normalize(scalesPayload, kpPayload, nowMs, flarePayload, forecastPayload) {
    var sc = parseScales(scalesPayload);
    var k = parseKp(kpPayload);
    var now = nowMs || Date.now();
    var flare = parseFlare(flarePayload);
    var forecast = parseKpForecast(forecastPayload, now);
    if (!sc && !k) {
      return {
        status: "unavailable", kp: null, kpTime: null, gScale: null, rScale: null, sScale: null,
        gText: null, rText: null, sText: null,
        flare: flare, forecast: forecast,
        summary: "UNAVAILABLE · NOAA SWPC did not return space weather",
        impact: "Space weather is unknown right now. Orbit tracking still works; try again in a few minutes.",
        updatedAt: new Date(now).toISOString(), source: "NOAA SWPC",
      };
    }
    var kp = k ? k.kp : null;
    var g = sc && sc.g != null ? sc.g : gFromKp(kp);
    var r = sc ? sc.r : null;
    var s = sc ? sc.s : null;
    var level = levelFor(g, r, s, kp);
    var scales = "G" + (g == null ? "–" : g) + "/R" + (r == null ? "–" : r) + "/S" + (s == null ? "–" : s);
    var head = level === "STORM" && g >= 1 ? "STORM · G" + g + " (Kp " + fmtKp(kp) + ")" : level + " · Kp " + fmtKp(kp);
    var impact = impactFor(g || 0, r || 0, s || 0, kp);
    var partial = !sc || !k;
    return {
      status: partial ? "partial" : "live",
      kp: kp,
      kpTime: k ? k.kpTime : null,
      gScale: g, rScale: r, sScale: s,
      gText: sc && sc.gText ? sc.gText : g != null ? G_TEXT[g] : null,
      rText: sc ? sc.rText : null,
      sText: sc ? sc.sText : null,
      level: level,
      flare: flare,
      forecast: forecast,
      summary: head + " · " + scales + " — " + impact,
      impact: impact,
      scalesIssuedAt: sc ? sc.issuedAt : null,
      updatedAt: new Date(now).toISOString(),
      source: "NOAA SWPC",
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

  function flareLine(flare) {
    if (!flare || (!flare.currentClass && !flare.maxClass)) return "";
    var cur = flare.currentClass || flare.maxClass;
    var maxPart = flare.maxClass ? " (24h max " + flare.maxClass + ")" : "";
    return "GOES X-Ray: " + cur + maxPart + (flare.severity ? " · " + flare.severity : "");
  }

  function forecastLine(fc) {
    if (!fc) return "";
    var kp = fc.forecastPeakKp != null ? fc.forecastPeakKp : fc.peakKp;
    var g = fc.forecastPeakG || fc.peakG || (kp != null ? "G" + gFromKp(kp) : null);
    if (kp == null) return "";
    return "72h Forecast: Peak Kp " + fmtKp(kp) + (g ? " (" + g + ")" : "");
  }

  /* Client view of an API answer: {level, pill, line, detail[], age, stale}. */
  function describe(data, nowMs) {
    var now = nowMs || Date.now();
    if (!data || typeof data !== "object" || data.status === "unavailable" || (data.kp == null && data.gScale == null)) {
      return {
        level: "unavailable",
        pill: "SWX —",
        line: "UNAVAILABLE · NOAA SWPC space weather did not load. Orbit tracking still works; use Check again in a few minutes.",
        detail: ["NOAA SWPC space weather did not load. Orbit tracking still works; try again in a few minutes."],
        age: "", stale: false,
      };
    }
    var fetched = Date.parse(data.updatedAt);
    var ageS = Number.isFinite(fetched) ? Math.max(0, Math.round((now - fetched) / 1000)) : null;
    var kpAgeS = data.kpTime && Number.isFinite(Date.parse(data.kpTime)) ? Math.max(0, Math.round((now - Date.parse(data.kpTime)) / 1000)) : null;
    var stale = (ageS != null && ageS > STALE_AFTER_S) || (kpAgeS != null && kpAgeS > 9 * 3600);
    var g = data.gScale, r = data.rScale, s = data.sScale;
    var scales = "G" + (g == null ? "–" : g) + "/R" + (r == null ? "–" : r) + "/S" + (s == null ? "–" : s);
    var level = data.level || levelFor(g, r, s, data.kp);
    var age = ageS == null ? "" : "updated " + ageWords(ageS);
    var pill = "SWX " + level + " · Kp " + fmtKp(data.kp);
    var flText = flareLine(data.flare);
    var fcText = forecastLine(data.forecast);
    var extras = [];
    if (flText) extras.push(flText);
    if (fcText) extras.push(fcText);
    var line = (stale ? "STALE · " : "") + (data.summary || level) + (extras.length ? " · " + extras.join(" · ") : "") + (age ? " · " + age : "") + " · NOAA SWPC";
    var detail = [
      level + " · planetary Kp " + fmtKp(data.kp) + (data.kpTime ? " (3-hour period starting " + data.kpTime.slice(11, 16) + " UTC)" : ""),
      "Geomagnetic G" + (g == null ? "–" : g) + " · Radio blackout R" + (r == null ? "–" : r) + " · Solar radiation S" + (s == null ? "–" : s),
    ];
    if (flText) detail.push(flText);
    if (fcText) detail.push(fcText);
    detail.push(data.impact || impactFor(g || 0, r || 0, s || 0, data.kp));
    if (data.status === "partial") detail.push(!data.kp && data.kp !== 0 ? "Kp did not load; scales are from NOAA." : "NOAA scales did not load; G is estimated from Kp.");
    if (stale) detail.push("This reading is old. NOAA SWPC may be delayed; it refreshes automatically.");
    detail.push("NOAA SWPC" + (age ? " · " + age : ""));
    return { level: stale ? "stale" : level.toLowerCase(), pill: pill, line: line, detail: detail, age: age, stale: stale, scales: scales };
  }

  return {
    STALE_AFTER_S: STALE_AFTER_S, parseScales: parseScales, parseKp: parseKp,
    parseFlare: parseFlare, parseKpForecast: parseKpForecast, flareTier: flareTier,
    gFromKp: gFromKp, levelFor: levelFor, impactFor: impactFor,
    normalize: normalize, describe: describe, ageWords: ageWords, fmtKp: fmtKp,
  };
});
