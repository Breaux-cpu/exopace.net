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

  /* Extract 3-day R/S/G forecast probabilities from noaa-scales.json keys "1".."3" (zero extra requests). */
  function prob(v) {
    var n = num(v);
    if (n == null) return null;
    n = Math.round(n);
    return n >= 0 && n <= 100 ? n : null;
  }
  function parseForecastScales(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    var days = [];
    for (var d = 1; d <= 3; d++) {
      var row = payload[String(d)];
      if (!row || typeof row !== "object") continue;
      var rMinor = prob(row.R && row.R.MinorProb);
      var rMajor = prob(row.R && row.R.MajorProb);
      var sProb = prob(row.S && row.S.Prob);
      var gScale = scale(row.G && row.G.Scale);
      var gText = row.G && row.G.Text ? String(row.G.Text) : (gScale != null ? G_TEXT[gScale] : null);
      if (rMinor == null && rMajor == null && sProb == null && gScale == null) continue;
      days.push({
        day: d,
        date: row.DateStamp ? String(row.DateStamp).trim() : null,
        rMinorProb: rMinor,
        rMajorProb: rMajor,
        sProb: sProb,
        gScale: gScale,
        gText: gText,
      });
    }
    return days.length ? days : null;
  }
  function forecastScalesLine(fs) {
    if (!Array.isArray(fs) || !fs.length) return "";
    var parts = fs.map(function (d) {
      var tag = d.date ? d.date.slice(5) : ("D+" + d.day);
      var bits = [];
      if (d.rMinorProb != null || d.rMajorProb != null) {
        bits.push("R1-2 " + (d.rMinorProb != null ? d.rMinorProb + "%" : "—") + "/R3+ " + (d.rMajorProb != null ? d.rMajorProb + "%" : "—"));
      }
      if (d.sProb != null) bits.push("S1+ " + d.sProb + "%");
      if (d.gScale != null) bits.push("G" + d.gScale);
      return tag + ": " + bits.join(" ");
    });
    return "3-Day R/S/G Outlook: " + parts.join(" · ");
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


  /* propagated-solar-wind-1-hour.json: array of arrays with header row
     ["time_tag","speed","density","temperature","bx","by","bz","bt","vx","vy","vz","propagated_time_tag"].
     Parses by header name. Computes honest Solar Wind Driving Watch from sustained southward Bz ONLY
     (NEVER triggers on speed alone). */
  function parseSolarWind(payload, nowMs) {
    if (!Array.isArray(payload) || payload.length < 2 || !Array.isArray(payload[0])) return null;
    var head = payload[0].map(function (c) { return String(c || "").trim().toLowerCase(); });
    var iTime = head.indexOf("time_tag");
    var iSpeed = head.indexOf("speed");
    var iDens = head.indexOf("density");
    var iBt = head.indexOf("bt");
    var iBz = head.indexOf("bz");
    var iProp = head.indexOf("propagated_time_tag");
    if (iTime < 0 || (iSpeed < 0 && iBz < 0)) return null;

    var valid = [];
    for (var i = 1; i < payload.length; i++) {
      var r = payload[i];
      if (!Array.isArray(r)) continue;
      var tIso = utc(r[iTime]);
      if (!tIso) continue;
      var tMs = Date.parse(tIso);
      var spd = iSpeed >= 0 ? num(r[iSpeed]) : null;
      var dens = iDens >= 0 ? num(r[iDens]) : null;
      var bt = iBt >= 0 ? num(r[iBt]) : null;
      var bz = iBz >= 0 ? num(r[iBz]) : null;
      var pIso = iProp >= 0 ? utc(r[iProp]) : null;
      if (spd == null && bz == null && bt == null && dens == null) continue;
      valid.push({ tIso: tIso, tMs: tMs, speed: spd, density: dens, bt: bt, bz: bz, propIso: pIso });
    }
    if (!valid.length) return null;
    valid.sort(function (a, b) { return a.tMs - b.tMs; });
    var latest = valid[valid.length - 1];
    var now = nowMs || Date.now();
    var ageMin = Math.max(0, Math.round((now - latest.tMs) / 60000));
    var stale = ageMin > 30;
    var arrivalLeadMin = null;
    if (latest.propIso) {
      var pMs = Date.parse(latest.propIso);
      if (Number.isFinite(pMs)) arrivalLeadMin = Math.max(0, Math.round((pMs - latest.tMs) / 60000));
    }

    /* Sustained southward Bz evaluation over the trailing 15-minute window (never speed alone). */
    var winStart = latest.tMs - 15 * 60 * 1000;
    var bzWin = valid.filter(function (row) { return row.bz != null && row.tMs >= winStart; });
    var spanMin = bzWin.length >= 2 ? (bzWin[bzWin.length - 1].tMs - bzWin[0].tMs) / 60000 : 0;
    var drivingWatch = "QUIET";
    if (bzWin.length >= 2 && spanMin >= 10 && latest.bz != null) {
      var strongCount = 0;
      var modCount = 0;
      for (var k = 0; k < bzWin.length; k++) {
        if (bzWin[k].bz <= -10) strongCount++;
        if (bzWin[k].bz <= -5) modCount++;
      }
      var req = Math.ceil(bzWin.length * 0.8);
      if (latest.bz <= -10 && strongCount >= req) drivingWatch = "STRONG";
      else if (latest.bz <= -5 && modCount >= req) drivingWatch = "MODERATE";
    }

    return {
      speed: latest.speed != null ? Math.round(latest.speed * 10) / 10 : null,
      density: latest.density != null ? Math.round(latest.density * 100) / 100 : null,
      bt: latest.bt != null ? Math.round(latest.bt * 100) / 100 : null,
      bz: latest.bz != null ? Math.round(latest.bz * 100) / 100 : null,
      bzDir: latest.bz == null ? null : (latest.bz < 0 ? "S" : "N"),
      timeTag: latest.tIso,
      propagatedTimeTag: latest.propIso,
      arrivalLeadMin: arrivalLeadMin,
      ageMin: ageMin,
      stale: stale,
      drivingWatch: drivingWatch,
      samples: valid.length,
    };
  }

  function solarWindLine(sw) {
    if (!sw) return "";
    var parts = [];
    if (sw.speed != null) parts.push(Math.round(sw.speed) + " km/s");
    if (sw.density != null) parts.push(sw.density.toFixed(1) + " p/cm³");
    if (sw.bt != null) parts.push("Bt " + sw.bt.toFixed(1) + " nT");
    if (sw.bz != null) {
      var sign = sw.bz > 0 ? "+" : "";
      parts.push("Bz " + sign + sw.bz.toFixed(1) + " nT " + (sw.bz < 0 ? "S" : "N"));
    }
    if (sw.arrivalLeadMin != null) parts.push("~" + sw.arrivalLeadMin + "m arrival");
    var watch = sw.drivingWatch || "QUIET";
    return "DRIVING WATCH: " + watch + (parts.length ? " · Solar wind " + parts.join(" · ") : "") + (sw.stale ? " (stale)" : "");
  }


  function sScaleFromProtonFlux(flux) {
    if (flux == null || !Number.isFinite(flux) || flux < 0) return null;
    if (flux >= 100000) return 5;
    if (flux >= 10000) return 4;
    if (flux >= 1000) return 3;
    if (flux >= 100) return 2;
    if (flux >= 10) return 1;
    return 0;
  }

  function roundProton(n) {
    return Math.round(n * 10000) / 10000;
  }

  function fmtProtonFlux(n) {
    if (n == null || !Number.isFinite(n)) return "—";
    if (n >= 1000) return Math.round(n).toLocaleString("en-US");
    if (n >= 100) return n.toFixed(1);
    return n.toFixed(2);
  }

  /* Parse NOAA SWPC GOES integral-protons-plot-6-hour.json.
     Groups by exact energy channel (">=10 MeV" and ">=100 MeV"), drops negative sentinels,
     computes 6h trend (last 1h mean vs first 1h mean on >=10 MeV), peak, derived S-scale, and staleness (>30 min). */
  function parseProtons(payload, nowMs) {
    if (!Array.isArray(payload) || !payload.length) return null;
    var now = nowMs || Date.now();
    var ch10 = [];
    var ch100 = [];
    for (var i = 0; i < payload.length; i++) {
      var row = payload[i];
      if (!row || typeof row !== "object") continue;
      var energy = typeof row.energy === "string" ? row.energy.trim() : "";
      if (energy !== ">=10 MeV" && energy !== ">=100 MeV") continue;
      var tMs = Date.parse(row.time_tag);
      var flux = Number(row.flux);
      if (!Number.isFinite(tMs) || !Number.isFinite(flux) || flux < 0) continue;
      var sat = row.satellite != null && Number.isFinite(Number(row.satellite)) ? Number(row.satellite) : null;
      var entry = { tMs: tMs, tIso: new Date(tMs).toISOString(), flux: flux, sat: sat };
      if (energy === ">=10 MeV") ch10.push(entry);
      else ch100.push(entry);
    }
    if (!ch10.length) return null;
    ch10.sort(function (a, b) { return a.tMs - b.tMs; });
    ch100.sort(function (a, b) { return a.tMs - b.tMs; });
    var latest10 = ch10[ch10.length - 1];
    var latest100 = ch100.length ? ch100[ch100.length - 1] : null;
    var peak10 = ch10[0].flux;
    for (var j = 1; j < ch10.length; j++) {
      if (ch10[j].flux > peak10) peak10 = ch10[j].flux;
    }
    var trend = "STEADY";
    if (ch10.length >= 2) {
      var win = Math.min(12, Math.floor(ch10.length / 2));
      var firstSum = 0, lastSum = 0;
      for (var k = 0; k < win; k++) {
        firstSum += ch10[k].flux;
        lastSum += ch10[ch10.length - win + k].flux;
      }
      var firstMean = firstSum / win;
      var lastMean = lastSum / win;
      if (firstMean > 0) {
        var ratio = lastMean / firstMean;
        if (ratio > 1.25) trend = "RISING";
        else if (ratio < 0.8) trend = "FALLING";
      } else if (lastMean > 0) {
        trend = "RISING";
      }
    }
    var ageMin = Math.max(0, Math.round((now - latest10.tMs) / 60000));
    var stale = ageMin > 30;
    return {
      flux10: roundProton(latest10.flux),
      flux100: latest100 ? roundProton(latest100.flux) : null,
      peak10: roundProton(peak10),
      trend: trend,
      sScaleDerived: sScaleFromProtonFlux(latest10.flux),
      satellite: latest10.sat != null ? "GOES-" + latest10.sat : null,
      timeTag: latest10.tIso,
      ageMin: ageMin,
      stale: stale,
      samples10: ch10.length,
    };
  }

  /* Classify Kyoto Dst geomagnetic ring current index (nT).
     Bands: QUIET (> -20), MODERATE (-20 to -50), STORM (-50 to -100), SEVERE (< -100). */
  function dstStormLevel(valueNt) {
    if (valueNt == null || !Number.isFinite(valueNt)) return null;
    if (valueNt < -100) return "SEVERE";
    if (valueNt <= -50) return "STORM";
    if (valueNt <= -20) return "MODERATE";
    return "QUIET";
  }

  /* Parse NOAA SWPC Kyoto Dst JSON (https://services.swpc.noaa.gov/products/kyoto-dst.json).
     Object rows: [{ time_tag: "2026-12-26T04:00:00", dst: -22 }, ...].
     Also tolerates legacy array-of-arrays [["time_tag","dst"], ...]. */
  function parseDst(payload, nowMs) {
    if (!Array.isArray(payload) || !payload.length) return null;
    var rows = [];
    for (var i = 0; i < payload.length; i++) {
      var r = payload[i];
      if (!r) continue;
      var rawTime = null;
      var rawVal = null;
      if (Array.isArray(r)) {
        if (i === 0 && String(r[0] || "").toLowerCase().indexOf("time") !== -1) continue;
        rawTime = r[0];
        rawVal = r[1];
      } else if (typeof r === "object") {
        rawTime = r.time_tag != null ? r.time_tag : r.timeTag;
        rawVal = r.dst;
      }
      if (rawTime == null || rawVal === null || rawVal === undefined || rawVal === "") continue;
      var val = Number(rawVal);
      if (!Number.isFinite(val)) continue;
      var ts = String(rawTime).trim().replace(" ", "T");
      if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(ts)) ts += "Z";
      var tMs = Date.parse(ts);
      if (!Number.isFinite(tMs)) continue;
      rows.push({ tMs: tMs, tIso: new Date(tMs).toISOString(), val: Math.round(val * 10) / 10 });
    }
    if (!rows.length) return null;
    rows.sort(function (a, b) { return a.tMs - b.tMs; });
    var latest = rows[rows.length - 1];
    var change3hNt = null;
    var target3h = latest.tMs - 3 * 3600 * 1000;
    var ref3h = null;
    for (var j = rows.length - 2; j >= 0; j--) {
      if (rows[j].tMs <= target3h + 30 * 60 * 1000 && rows[j].tMs >= target3h - 90 * 60 * 1000) {
        ref3h = rows[j];
        break;
      }
    }
    if (ref3h) change3hNt = Math.round((latest.val - ref3h.val) * 10) / 10;
    var now = nowMs || Date.now();
    var ageMin = Math.max(0, Math.round((now - latest.tMs) / 60000));
    var stale = (now - latest.tMs) > 6 * 3600 * 1000;
    return {
      valueNt: latest.val,
      timeTag: latest.tIso,
      stormLevel: dstStormLevel(latest.val),
      change3hNt: change3hNt,
      ageMin: ageMin,
      stale: stale,
      source: "WDC Kyoto via NOAA SWPC",
    };
  }

  function dstLine(d) {
    if (!d || d.valueNt == null || !Number.isFinite(d.valueNt)) return "";
    var sign = d.valueNt > 0 ? "+" : "";
    var text = "Kyoto Dst " + sign + d.valueNt + " nT";
    var meta = [];
    if (d.stormLevel) meta.push(d.stormLevel);
    if (d.change3hNt != null && Number.isFinite(d.change3hNt)) {
      meta.push("3h " + (d.change3hNt > 0 ? "+" : "") + d.change3hNt + " nT");
    }
    if (meta.length) text += " (" + meta.join(" · ") + ")";
    return text + (d.stale ? " [stale]" : "");
  }

  function protonsLine(p) {
    if (!p || p.flux10 == null) return "";
    var parts = ["Protons >=10 MeV " + fmtProtonFlux(p.flux10) + " pfu"];
    if (p.flux100 != null) parts.push(">=100 MeV " + fmtProtonFlux(p.flux100) + " pfu");
    if (p.trend) parts.push("6h " + p.trend);
    if (p.sScaleDerived != null && p.sScaleDerived >= 1) parts.push("S" + p.sScaleDerived);
    if (p.satellite) parts.push(p.satellite);
    return parts.join(" · ") + (p.stale ? " (stale)" : "");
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
  function normalize(scalesPayload, kpPayload, nowMs, flarePayload, forecastPayload, solarWindPayload, protonsPayload, dstPayload) {
    var sc = parseScales(scalesPayload);
    var forecastScales = parseForecastScales(scalesPayload);
    var k = parseKp(kpPayload);
    var now = nowMs || Date.now();
    var flare = parseFlare(flarePayload);
    var forecast = parseKpForecast(forecastPayload, now);
    var solarWind = parseSolarWind(solarWindPayload, now);
    var protons = parseProtons(protonsPayload, now);
    var dst = parseDst(dstPayload, now);
    if (!sc && !k) {
      return {
        status: "unavailable", kp: null, kpTime: null, gScale: null, rScale: null, sScale: null,
        gText: null, rText: null, sText: null,
        flare: flare, forecast: forecast, forecastScales: forecastScales, solarWind: solarWind, protons: protons, dst: dst,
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
      forecastScales: forecastScales,
      solarWind: solarWind,
      protons: protons,
      dst: dst,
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
    var fsText = forecastScalesLine(data.forecastScales);
    var swText = solarWindLine(data.solarWind);
    var prText = protonsLine(data.protons);
    var dstText = dstLine(data.dst);
    var extras = [];
    if (prText) extras.push(prText);
    if (dstText) extras.push(dstText);
    if (flText) extras.push(flText);
    if (fcText) extras.push(fcText);
    if (fsText) extras.push(fsText);
    if (swText) extras.push(swText);
    var line = (stale ? "STALE · " : "") + (data.summary || level) + (extras.length ? " · " + extras.join(" · ") : "") + (age ? " · " + age : "") + " · NOAA SWPC";
    var detail = [
      level + " · planetary Kp " + fmtKp(data.kp) + (data.kpTime ? " (3-hour period starting " + data.kpTime.slice(11, 16) + " UTC)" : ""),
      "Geomagnetic G" + (g == null ? "–" : g) + " · Radio blackout R" + (r == null ? "–" : r) + " · Solar radiation S" + (s == null ? "–" : s),
    ];
    if (prText) detail.push(prText);
    if (dstText) detail.push(dstText);
    if (flText) detail.push(flText);
    if (fcText) detail.push(fcText);
    if (fsText) detail.push(fsText);
    if (swText) detail.push(swText);
    detail.push(data.impact || impactFor(g || 0, r || 0, s || 0, data.kp));
    if (data.status === "partial") detail.push(!data.kp && data.kp !== 0 ? "Kp did not load; scales are from NOAA." : "NOAA scales did not load; G is estimated from Kp.");
    if (stale) detail.push("This reading is old. NOAA SWPC may be delayed; it refreshes automatically.");
    detail.push("NOAA SWPC" + (age ? " · " + age : ""));
    return { level: stale ? "stale" : level.toLowerCase(), pill: pill, line: line, detail: detail, age: age, stale: stale, scales: scales };
  }

  return {
    STALE_AFTER_S: STALE_AFTER_S, parseScales: parseScales, parseForecastScales: parseForecastScales, forecastScalesLine: forecastScalesLine, parseKp: parseKp,
    parseFlare: parseFlare, parseKpForecast: parseKpForecast, parseSolarWind: parseSolarWind, solarWindLine: solarWindLine, parseProtons: parseProtons, protonsLine: protonsLine, sScaleFromProtonFlux: sScaleFromProtonFlux, parseDst: parseDst, dstStormLevel: dstStormLevel, dstLine: dstLine, flareTier: flareTier,
    gFromKp: gFromKp, levelFor: levelFor, impactFor: impactFor,
    normalize: normalize, describe: describe, ageWords: ageWords, fmtKp: fmtKp,
  };
});
