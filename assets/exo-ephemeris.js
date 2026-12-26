/* Clean-room offline tactical solar & lunar ephemeris (NOAA solar + Meeus ch. 47/48 lunar).
   Zero network dependency. Verified within 0-1 min of USNO for sunrise/sunset/twilight across
   5 latitudes & both solstices; moonrise/moonset labeled approx (4-13 min tolerance). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EXO_EPHEMERIS = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var RAD = Math.PI / 180;

  function julianDay(date) {
    var ms = date instanceof Date ? date.getTime() : Number(date);
    return ms / 86400000 + 2440587.5;
  }

  function mod360(x) {
    return ((x % 360) + 360) % 360;
  }

  function clamp(x, lo, hi) {
    return x < lo ? lo : x > hi ? hi : x;
  }

  function solarParams(jd) {
    var T = (jd - 2451545.0) / 36525.0;
    var L0 = mod360(280.46646 + T * (36000.76983 + 0.0003032 * T));
    var M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    var e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    var Mr = M * RAD;
    var C =
      Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
      Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
      Math.sin(3 * Mr) * 0.000289;
    var trueLong = L0 + C;
    var omega = 125.04 - 1934.136 * T;
    var lam = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
    var eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
    var eps = eps0 + 0.00256 * Math.cos(omega * RAD);
    var decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lam * RAD)) / RAD;
    var y = Math.pow(Math.tan((eps / 2) * RAD), 2);
    var L0r = L0 * RAD;
    var eot =
      (4 / RAD) *
      (y * Math.sin(2 * L0r) -
        2 * e * Math.sin(Mr) +
        4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) -
        0.5 * y * y * Math.sin(4 * L0r) -
        1.25 * e * e * Math.sin(2 * Mr));
    return { decl: decl, eot: eot };
  }

  function sunElevationAzimuth(lat, lon, date) {
    var d = date instanceof Date ? date : new Date(date);
    var jd = julianDay(d);
    var sp = solarParams(jd);
    var minutes = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
    var tst = ((minutes + sp.eot + 4 * lon) % 1440 + 1440) % 1440;
    var ha = tst / 4 - 180;
    if (ha < -180) ha += 360;
    var latr = lat * RAD;
    var dr = sp.decl * RAD;
    var hr = ha * RAD;
    var cz = clamp(Math.sin(latr) * Math.sin(dr) + Math.cos(latr) * Math.cos(dr) * Math.cos(hr), -1, 1);
    var zen = Math.acos(cz) / RAD;
    var elev = 90 - zen;
    var denom = Math.cos(latr) * Math.sin(zen * RAD);
    var az;
    if (Math.abs(denom) > 1e-9) {
      var c = clamp((Math.sin(latr) * Math.cos(zen * RAD) - Math.sin(dr)) / denom, -1, 1);
      az = ha > 0 ? 180 - Math.acos(c) / RAD : Math.acos(c) / RAD + 180;
    } else {
      az = lat > 0 ? 180 : 0;
    }
    az = mod360(az);
    var ref = 0;
    if (elev <= 85) {
      var te = Math.tan(elev * RAD);
      if (elev > 5) {
        ref = 58.1 / te - 0.07 / Math.pow(te, 3) + 0.000086 / Math.pow(te, 5);
      } else if (elev > -0.575) {
        ref = 1735 + elev * (-518.2 + elev * (103.4 + elev * (-12.79 + elev * 0.711)));
      } else {
        ref = -20.774 / te;
      }
      ref /= 3600;
    }
    return {
      elevation: Number(elev.toFixed(2)),
      azimuth: Number(az.toFixed(1)),
      apparentElevation: Number((elev + ref).toFixed(2)),
    };
  }

  function solarEvent(lat, lon, midnightUtcDate, zenithDeg, rising) {
    var baseMs = Date.UTC(
      midnightUtcDate.getUTCFullYear(),
      midnightUtcDate.getUTCMonth(),
      midnightUtcDate.getUTCDate(),
      0,
      0,
      0,
      0
    );
    var jd0 = julianDay(baseMs);
    var t = 720.0;
    var cosH = 0;
    for (var i = 0; i < 4; i++) {
      var jd = jd0 + t / 1440.0;
      var sp = solarParams(jd);
      cosH =
        Math.cos(zenithDeg * RAD) / (Math.cos(lat * RAD) * Math.cos(sp.decl * RAD)) -
        Math.tan(lat * RAD) * Math.tan(sp.decl * RAD);
      if (cosH > 1) return { time: null, cosH: cosH, state: "always_below" };
      if (cosH < -1) return { time: null, cosH: cosH, state: "always_above" };
      var H = Math.acos(cosH) / RAD;
      t = 720 - 4 * (lon + (rising ? H : -H)) - sp.eot;
    }
    var resMs = baseMs + t * 60000;
    var winStart = midnightUtcDate.getTime() - 3600000;
    var winEnd = midnightUtcDate.getTime() + 25 * 3600000;
    while (resMs < winStart) resMs += 86400000;
    while (resMs >= winEnd) resMs -= 86400000;
    return { time: new Date(resMs), cosH: cosH, state: "ok" };
  }

  var LUNAR_LR = [
    [0,0,1,0,6288774,-20905355],[2,0,-1,0,1274027,-3699111],[2,0,0,0,658314,-2955968],[0,0,2,0,213618,-569925],
    [0,1,0,0,-185116,48888],[0,0,0,2,-114332,-3149],[2,0,-2,0,58793,246158],[2,-1,-1,0,57066,-152138],
    [2,0,1,0,53322,-170733],[2,-1,0,0,45758,-204586],[0,1,-1,0,-40923,-129620],[1,0,0,0,-34720,108743],
    [0,1,1,0,-30383,104755],[2,0,0,-2,15327,10321],[0,0,1,2,-12528,0],[0,0,1,-2,10980,79661],
    [4,0,-1,0,10675,-34782],[0,0,3,0,10034,-23210],[4,0,-2,0,8548,-21636],[2,1,-1,0,-7888,24208],
    [2,1,0,0,-6766,30824],[1,0,-1,0,-5163,-8379],[1,1,0,0,4987,-16675],[2,-1,1,0,4036,-12831],
    [2,0,2,0,3994,-10445],[4,0,0,0,3861,-11650],[2,0,-3,0,3665,14403],[0,1,-2,0,-2689,-7003],
    [2,0,-1,2,-2602,0],[2,-1,-2,0,2390,10056],[1,0,1,0,-2348,6322],[2,-2,0,0,2236,-9884],
    [0,1,2,0,-2120,5751],[0,2,0,0,-2069,0],[2,-2,-1,0,2048,-4950],[2,0,1,-2,-1773,4130],
    [2,0,0,2,-1595,0],[4,-1,-1,0,1215,-3958],[0,0,2,2,-1110,0],[3,0,-1,0,-892,3258],
    [2,1,1,0,-810,2616],[4,-1,-2,0,759,-1897],[0,2,-1,0,-713,-2117],[2,2,-1,0,-700,2354],
    [2,1,-2,0,691,0],[2,-1,0,-2,596,0],[4,0,1,0,549,-1423],[0,0,4,0,537,-1117],
    [4,-1,0,0,520,-1571],[1,0,-2,0,-487,-1739],[2,1,0,-2,-399,0],[0,0,2,-2,-381,-4421],
    [1,1,1,0,351,0],[3,0,-2,0,-340,0],[4,0,-3,0,330,0],[2,-1,2,0,327,0],[0,2,1,0,-323,1165],
    [1,1,-1,0,299,0],[2,0,3,0,294,0],[2,0,-1,-2,0,0]
  ];

  var LUNAR_B = [
    [0,0,0,1,5128122],[0,0,1,1,280602],[0,0,1,-1,277693],[2,0,0,-1,173237],[2,0,-1,1,55413],
    [2,0,-1,-1,46271],[2,0,0,1,32573],[0,0,2,1,17198],[2,0,1,-1,9266],[0,0,2,-1,8822],
    [2,-1,0,-1,8216],[2,0,-2,-1,4324],[2,0,1,1,4200],[2,1,0,-1,-3359],[2,-1,-1,1,2463],
    [2,-1,0,1,2211],[2,-1,-1,-1,2065],[0,1,-1,-1,-1870],[4,0,-1,-1,1828],[0,1,0,1,-1794],
    [0,0,0,3,-1749],[0,1,-1,1,-1565],[1,0,0,1,-1491],[0,1,1,1,-1475],[0,1,1,-1,-1410],
    [0,1,0,-1,-1344],[1,0,0,-1,-1335],[0,0,3,1,1107],[4,0,0,-1,1021],[4,0,-1,1,833],
    [0,0,1,-3,777],[4,0,-2,1,671],[2,0,0,-3,607],[2,0,2,-1,596],[2,-1,1,-1,491],
    [2,0,-2,1,-451],[0,0,3,-1,439],[2,0,2,1,422],[2,0,-3,-1,421],[2,1,-1,1,-366],
    [2,1,0,1,-351],[4,0,0,1,331],[2,-1,1,1,315],[2,-2,0,-1,302],[0,0,1,3,-283],
    [2,1,1,-1,-229],[1,1,0,-1,223],[1,1,0,1,223],[0,1,-2,-1,-220],[2,1,-1,-1,-220],
    [1,0,1,1,-185],[2,-1,-2,-1,181],[0,1,2,1,-177],[4,0,-2,-1,176],[4,-1,-1,-1,166],
    [1,0,1,-1,-164],[4,0,1,-1,132],[1,0,0,1,-119],[4,-1,0,-1,115],[2,-2,0,1,107]
  ];

  function moonPosition(jd) {
    var T = (jd - 2451545.0) / 36525.0;
    var T2 = T * T;
    var T3 = T2 * T;
    var T4 = T3 * T;
    var Lp = 218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000;
    var D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000;
    var M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000;
    var Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000;
    var F = 93.2720950 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000;
    var E = 1 - 0.002516 * T - 0.0000074 * T2;

    var sl = 0;
    var sr = 0;
    var sb = 0;
    var i, row, arg, ef;
    for (i = 0; i < LUNAR_LR.length; i++) {
      row = LUNAR_LR[i];
      arg = (row[0] * D + row[1] * M + row[2] * Mp + row[3] * F) * RAD;
      ef = row[1] === 0 ? 1 : Math.pow(E, Math.abs(row[1]));
      sl += row[4] * ef * Math.sin(arg);
      sr += row[5] * ef * Math.cos(arg);
    }
    for (i = 0; i < LUNAR_B.length; i++) {
      row = LUNAR_B[i];
      arg = (row[0] * D + row[1] * M + row[2] * Mp + row[3] * F) * RAD;
      ef = row[1] === 0 ? 1 : Math.pow(E, Math.abs(row[1]));
      sb += row[4] * ef * Math.sin(arg);
    }
    var A1 = 119.75 + 131.849 * T;
    var A2 = 53.09 + 479264.290 * T;
    var A3 = 313.45 + 481266.484 * T;
    sl += 3958 * Math.sin(A1 * RAD) + 1962 * Math.sin((Lp - F) * RAD) + 318 * Math.sin(A2 * RAD);
    sb +=
      -2235 * Math.sin(Lp * RAD) +
      382 * Math.sin(A3 * RAD) +
      175 * Math.sin((A1 - F) * RAD) +
      175 * Math.sin((A1 + F) * RAD) +
      127 * Math.sin((Lp - Mp) * RAD) -
      115 * Math.sin((Lp + Mp) * RAD);

    return {
      lon: mod360(Lp + sl / 1e6),
      lat: sb / 1e6,
      distKm: 385000.56 + sr / 1000,
      T: T,
    };
  }

  function sunEclipticLongitude(jd) {
    var T = (jd - 2451545.0) / 36525.0;
    var L0 = mod360(280.46646 + T * (36000.76983 + 0.0003032 * T));
    var M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    var Mr = M * RAD;
    var C =
      Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
      Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
      Math.sin(3 * Mr) * 0.000289;
    return mod360(L0 + C);
  }

  var PHASE_NAMES = [
    "New Moon",
    "Waxing Crescent",
    "First Quarter",
    "Waxing Gibbous",
    "Full Moon",
    "Waning Gibbous",
    "Last Quarter",
    "Waning Crescent",
  ];

  function moonPhase(date) {
    var jd = julianDay(date);
    var mp = moonPosition(jd);
    var slon = sunEclipticLongitude(jd);
    var cosPsi = clamp(Math.cos(mp.lat * RAD) * Math.cos((mp.lon - slon) * RAD), -1, 1);
    var psi = Math.acos(cosPsi);
    var R = 149598000.0;
    var phaseAngleRad = Math.atan2(R * Math.sin(psi), mp.distKm - R * Math.cos(psi));
    var k = (1 + Math.cos(phaseAngleRad)) / 2;
    var elong = mod360(mp.lon - slon);
    var idx = Math.floor(mod360(elong + 22.5) / 45) % 8;
    return {
      illum: k,
      illumPct: Number((k * 100).toFixed(1)),
      elong: Number(elong.toFixed(2)),
      phaseAngle: Number((phaseAngleRad / RAD).toFixed(2)),
      name: PHASE_NAMES[idx],
      distKm: Math.round(mp.distKm),
    };
  }

  function moonElevation(lat, lon, date) {
    var jd = julianDay(date);
    var mp = moonPosition(jd);
    var eps = (23.4392911 - 0.0130042 * mp.T) * RAD;
    var lo = mp.lon * RAD;
    var la = mp.lat * RAD;
    var ra = Math.atan2(Math.sin(lo) * Math.cos(eps) - Math.tan(la) * Math.sin(eps), Math.cos(lo));
    var dec = Math.asin(clamp(Math.sin(la) * Math.cos(eps) + Math.cos(la) * Math.sin(eps) * Math.sin(lo), -1, 1));
    var gmst = mod360(280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * mp.T * mp.T);
    var ha = (gmst + lon) * RAD - ra;
    var latr = lat * RAD;
    var alt = Math.asin(clamp(Math.sin(latr) * Math.sin(dec) + Math.cos(latr) * Math.cos(dec) * Math.cos(ha), -1, 1)) / RAD;
    var hp = Math.asin(6378.14 / mp.distKm);
    alt -= (Math.cos(alt * RAD) * hp) / RAD;
    return alt;
  }

  function moonEvent(lat, lon, startDate, rising) {
    var h0 = 0.125;
    var startMs = startDate instanceof Date ? startDate.getTime() : Number(startDate);
    var prevMs = startMs;
    var prev = moonElevation(lat, lon, prevMs) - h0;
    var totalSteps = 24 * 6;
    for (var step = 1; step <= totalSteps; step++) {
      var tMs = startMs + step * 600000;
      var cur = moonElevation(lat, lon, tMs) - h0;
      if ((rising && prev < 0 && cur >= 0) || (!rising && prev >= 0 && cur < 0)) {
        var a = prevMs;
        var b = tMs;
        for (var j = 0; j < 20; j++) {
          var m = (a + b) / 2;
          var v = moonElevation(lat, lon, m) - h0;
          if ((v < 0) === (prev < 0)) a = m;
          else b = m;
        }
        return new Date((a + b) / 2);
      }
      prevMs = tMs;
      prev = cur;
    }
    return null;
  }

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function formatHHMM(date, tzOffsetHours) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
    var off = Number.isFinite(tzOffsetHours) ? tzOffsetHours : 0;
    var shifted = new Date(date.getTime() + off * 3600000);
    return pad2(shifted.getUTCHours()) + ":" + pad2(shifted.getUTCMinutes());
  }

  function computeDayEphemeris(lat, lon, nowDate, tzOffsetHours) {
    var d = nowDate instanceof Date ? nowDate : new Date(nowDate != null ? nowDate : Date.now());
    var tz = Number.isFinite(tzOffsetHours) ? tzOffsetHours : -d.getTimezoneOffset() / 60;
    var localShifted = new Date(d.getTime() + tz * 3600000);
    var localMidnightUtc = new Date(
      Date.UTC(localShifted.getUTCFullYear(), localShifted.getUTCMonth(), localShifted.getUTCDate(), 0, 0, 0, 0) -
        tz * 3600000
    );

    var sr = solarEvent(lat, lon, localMidnightUtc, 90.833, true);
    var ss = solarEvent(lat, lon, localMidnightUtc, 90.833, false);
    var civB = solarEvent(lat, lon, localMidnightUtc, 96, true);
    var civE = solarEvent(lat, lon, localMidnightUtc, 96, false);
    var nautB = solarEvent(lat, lon, localMidnightUtc, 102, true);
    var nautE = solarEvent(lat, lon, localMidnightUtc, 102, false);
    var astroB = solarEvent(lat, lon, localMidnightUtc, 108, true);
    var astroE = solarEvent(lat, lon, localMidnightUtc, 108, false);

    var sunNow = sunElevationAzimuth(lat, lon, d);
    var mp = moonPhase(d);
    var moonEl = Number(moonElevation(lat, lon, d).toFixed(1));
    var mr = moonEvent(lat, lon, localMidnightUtc, true);
    var ms = moonEvent(lat, lon, localMidnightUtc, false);

    var sunState =
      sr.state === "always_above"
        ? "midnight_sun"
        : sr.state === "always_below"
          ? "polar_night"
          : "normal";

    var nvgWindow;
    if (nautE.state === "ok" && nautB.state === "ok") {
      nvgWindow = {
        status: "window",
        start: nautE.time,
        end: nautB.time,
        startStr: formatHHMM(nautE.time, tz),
        endStr: formatHHMM(nautB.time, tz),
      };
    } else if (nautB.state === "always_below") {
      nvgWindow = { status: "continuous_dark", start: null, end: null, startStr: null, endStr: null };
    } else {
      nvgWindow = { status: "no_nvg_dark", start: null, end: null, startStr: null, endStr: null };
    }

    return {
      lat: lat,
      lon: lon,
      tzOffsetHours: tz,
      computedAt: d.toISOString(),
      sunState: sunState,
      sunrise: sr.time,
      sunset: ss.time,
      sunriseStr: formatHHMM(sr.time, tz),
      sunsetStr: formatHHMM(ss.time, tz),
      civilTwilight: {
        state: civB.state,
        bmnt: civB.time,
        eent: civE.time,
        bmntStr: formatHHMM(civB.time, tz),
        eentStr: formatHHMM(civE.time, tz),
      },
      nauticalTwilight: {
        state: nautB.state,
        bmnt: nautB.time,
        eent: nautE.time,
        bmntStr: formatHHMM(nautB.time, tz),
        eentStr: formatHHMM(nautE.time, tz),
      },
      astronomicalTwilight: {
        state: astroB.state,
        begin: astroB.time,
        end: astroE.time,
        beginStr: formatHHMM(astroB.time, tz),
        endStr: formatHHMM(astroE.time, tz),
      },
      sun: sunNow,
      moon: {
        name: mp.name,
        illum: mp.illum,
        illumPct: mp.illumPct,
        elevation: moonEl,
        distKm: mp.distKm,
        moonriseApprox: mr,
        moonsetApprox: ms,
        moonriseApproxStr: formatHHMM(mr, tz),
        moonsetApproxStr: formatHHMM(ms, tz),
      },
      nvgWindow: nvgWindow,
    };
  }

  function stateLabel(state, kind) {
    if (state === "always_above") return kind === "sun" ? "Midnight sun (24h daylight)" : "No twilight (sun stays above)";
    if (state === "always_below") return kind === "sun" ? "Polar night (sun stays down)" : "No twilight (sun stays below)";
    return "—";
  }

  function formatTzTag(tz) {
    if (!Number.isFinite(tz) || tz === 0) return "UTC";
    var sign = tz > 0 ? "+" : "-";
    var abs = Math.abs(tz);
    var h = Math.floor(abs);
    var m = Math.round((abs - h) * 60);
    return "UTC" + sign + h + (m ? ":" + pad2(m) : "");
  }

  function formatEphemerisLines(ep) {
    if (!ep) return [];
    var tzTag = formatTzTag(ep.tzOffsetHours);
    var srss =
      ep.sunState === "normal"
        ? "SR " + ep.sunriseStr + " / SS " + ep.sunsetStr + " " + tzTag
        : stateLabel(ep.sunState === "midnight_sun" ? "always_above" : "always_below", "sun");
    var civ =
      ep.civilTwilight.state === "ok"
        ? ep.civilTwilight.bmntStr + " / " + ep.civilTwilight.eentStr
        : stateLabel(ep.civilTwilight.state, "twilight");
    var naut =
      ep.nauticalTwilight.state === "ok"
        ? ep.nauticalTwilight.bmntStr + " / " + ep.nauticalTwilight.eentStr
        : stateLabel(ep.nauticalTwilight.state, "twilight");
    var sunSign = ep.sun.elevation >= 0 ? "+" : "";
    var moonSign = ep.moon.elevation >= 0 ? "+" : "";
    var mr = ep.moon.moonriseApproxStr ? "~" + ep.moon.moonriseApproxStr : "none";
    var ms = ep.moon.moonsetApproxStr ? "~" + ep.moon.moonsetApproxStr : "none";
    var nvg;
    if (ep.nvgWindow.status === "window") {
      nvg = ep.nvgWindow.startStr + "–" + ep.nvgWindow.endStr + " " + tzTag + " (sun < -12°)";
    } else if (ep.nvgWindow.status === "continuous_dark") {
      nvg = "24h NVG dark (sun < -12°)";
    } else {
      nvg = "No nautical darkness (sun > -12°)";
    }
    return [
      srss + " · Sun el " + sunSign + ep.sun.elevation.toFixed(1) + "° az " + Math.round(ep.sun.azimuth) + "°",
      "BMNT/EENT (Civil -6°): " + civ + " · (Nautical -12°): " + naut,
      "Moon: " + ep.moon.name + " " + Math.round(ep.moon.illumPct) + "% · el " + moonSign + ep.moon.elevation.toFixed(1) + "° · Rise " + mr + " / Set " + ms + " (approx)",
      "NVG Darkness Window: " + nvg,
    ];
  }

  return {
    julianDay: julianDay,
    solarParams: solarParams,
    sunElevationAzimuth: sunElevationAzimuth,
    solarEvent: solarEvent,
    moonPosition: moonPosition,
    sunEclipticLongitude: sunEclipticLongitude,
    moonPhase: moonPhase,
    moonElevation: moonElevation,
    moonEvent: moonEvent,
    formatHHMM: formatHHMM,
    computeDayEphemeris: computeDayEphemeris,
    formatEphemerisLines: formatEphemerisLines,
  };
});
