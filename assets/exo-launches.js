/* Upcoming orbital launches (The Space Devs Launch Library 2 v2.3.0): normalizer, precision-aware countdown,
   and status summary. Pure functions, no DOM. Works in browser (window.EXO_LAUNCHES), Pages Functions, and Node tests. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_LAUNCHES = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var SOURCE = "The Space Devs (Launch Library 2)";
  var MAX_LAUNCHES = 10;
  var STALE_MS = 3 * 60 * 60 * 1000;
  var MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function round(n, digits) {
    var f = Math.pow(10, digits);
    return Math.round(n * f) / f;
  }

  function iso(ms) {
    return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
  }

  function cleanStr(v, maxLen) {
    if (v == null) return "";
    var s = String(v).replace(/\s+/g, " ").trim();
    return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
  }

  function normalizePrecision(raw) {
    var token = "";
    if (raw && typeof raw === "object") {
      token = cleanStr(raw.abbrev || raw.name, 20).toUpperCase();
    } else if (raw != null) {
      token = cleanStr(raw, 20).toUpperCase();
    }
    if (token === "SEC" || token === "SECOND") return "SEC";
    if (token === "MIN" || token === "MINUTE") return "MIN";
    if (token === "HR" || token === "H" || token === "HOUR") return "HR";
    if (token === "DAY" || token === "D") return "DAY";
    if (token === "M" || token === "MON" || token === "MONTH") return "MONTH";
    return "TBD";
  }

  function isPreciseCountdown(precision) {
    var p = normalizePrecision(precision);
    return p === "SEC" || p === "MIN" || p === "HR";
  }

  function launchFrom(r) {
    if (!r || typeof r !== "object") return null;
    var id = cleanStr(r.id, 80);
    var name = cleanStr(r.name, 160);
    if (!id || !name) return null;

    var pad = r.pad && typeof r.pad === "object" ? r.pad : {};
    var lat = num(pad.latitude != null ? pad.latitude : r.lat);
    var lon = num(pad.longitude != null ? pad.longitude : r.lon);
    if (lat != null && (lat < -90 || lat > 90)) lat = null;
    if (lon != null && (lon < -180 || lon > 180)) lon = null;

    var lsp = r.launch_service_provider && typeof r.launch_service_provider === "object"
      ? cleanStr(r.launch_service_provider.name, 100)
      : cleanStr(r.provider, 100);
    var rocketCfg = r.rocket && r.rocket.configuration && typeof r.rocket.configuration === "object"
      ? cleanStr(r.rocket.configuration.name, 100)
      : cleanStr(r.rocket, 100);
    var missionObj = r.mission && typeof r.mission === "object" ? r.mission : null;
    var mission = missionObj ? cleanStr(missionObj.name, 120) : cleanStr(r.mission, 120);
    var orbit = missionObj && missionObj.orbit && typeof missionObj.orbit === "object"
      ? cleanStr(missionObj.orbit.abbrev || missionObj.orbit.name, 32)
      : cleanStr(r.orbit, 32);
    if (orbit === "N/A") orbit = "";

    var statusObj = r.status && typeof r.status === "object" ? r.status : null;
    var statusAbbrev = statusObj ? cleanStr(statusObj.abbrev, 20) : cleanStr(r.statusAbbrev, 20);
    var statusName = statusObj ? cleanStr(statusObj.name, 60) : cleanStr(r.statusName, 60);

    var padName = cleanStr(pad.name || r.padName, 100);
    var locObj = pad.location && typeof pad.location === "object" ? pad.location : null;
    var location = locObj ? cleanStr(locObj.name, 120) : cleanStr(r.location, 120);

    var netRaw = cleanStr(r.net, 40);
    var netMs = Date.parse(netRaw);
    var net = Number.isFinite(netMs) ? new Date(netMs).toISOString() : null;
    var netPrecision = normalizePrecision(r.net_precision != null ? r.net_precision : r.netPrecision);

    return {
      id: id,
      name: name,
      provider: lsp || "Unknown Provider",
      rocket: rocketCfg || name.split("|")[0].trim(),
      mission: mission || (name.indexOf("|") !== -1 ? name.split("|").slice(1).join("|").trim() : ""),
      orbit: orbit,
      padName: padName || "Launch Pad",
      location: location || "",
      lat: lat == null ? null : round(lat, 5),
      lon: lon == null ? null : round(lon, 5),
      net: net,
      netPrecision: netPrecision,
      statusAbbrev: statusAbbrev || "TBD",
      statusName: statusName || statusAbbrev || "To Be Determined",
      webcastLive: Boolean(r.webcast_live != null ? r.webcast_live : r.webcastLive),
    };
  }

  function unavailable(now, error) {
    return {
      status: "unavailable",
      stale: false,
      source: SOURCE,
      fetchedAt: iso(now),
      count: 0,
      launches: [],
      error: error || "Launch Library 2 did not answer",
    };
  }

  function normalize(feed, now) {
    if (!feed || typeof feed !== "object" || !Array.isArray(feed.results)) {
      return unavailable(now, "Launch Library 2 returned an unexpected response");
    }
    var byId = {};
    for (var i = 0; i < feed.results.length; i++) {
      var item = launchFrom(feed.results[i]);
      if (item && !byId[item.id]) byId[item.id] = item;
    }
    var list = Object.keys(byId).map(function (k) { return byId[k]; });
    list.sort(function (a, b) {
      var ta = a.net ? Date.parse(a.net) : Infinity;
      var tb = b.net ? Date.parse(b.net) : Infinity;
      return (ta - tb) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    var launches = list.slice(0, MAX_LAUNCHES);
    return {
      status: "live",
      stale: false,
      source: SOURCE,
      fetchedAt: iso(now),
      count: launches.length,
      launches: launches,
    };
  }

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  /* Precision-aware countdown formatter:
     - SEC / MIN / HR: real T-Xd Xh Xm (or T-Xh Xm / T-Xm / T+Xm)
     - DAY:            NET DEC 28 · DAY (never a fake HH:MM countdown)
     - MONTH:          NET DEC 2026 · MONTH
     - TBD / other:    NET DEC 31 · TBD (or TBD if no date) */
  function formatCountdown(launch, nowMs) {
    if (!launch || typeof launch !== "object") return "TBD";
    var precision = normalizePrecision(launch.netPrecision != null ? launch.netPrecision : launch.net_precision);
    var netMs = launch.net ? Date.parse(launch.net) : NaN;
    var statusAbbrev = cleanStr(launch.statusAbbrev, 16).toUpperCase();

    if (!Number.isFinite(netMs)) {
      return statusAbbrev === "TBD" || !statusAbbrev ? "TBD" : statusAbbrev;
    }

    var d = new Date(netMs);
    var mon = MONTHS[d.getUTCMonth()];
    var day = d.getUTCDate();
    var yr = d.getUTCFullYear();

    if (!isPreciseCountdown(precision)) {
      if (precision === "DAY") return "NET " + mon + " " + day + " · DAY";
      if (precision === "MONTH") return "NET " + mon + " " + yr + " · MONTH";
      return "NET " + mon + " " + day + " · TBD";
    }

    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    var diffSec = Math.round((netMs - now) / 1000);
    var sign = diffSec >= 0 ? "-" : "+";
    var abs = Math.abs(diffSec);
    var days = Math.floor(abs / 86400);
    var hrs = Math.floor((abs % 86400) / 3600);
    var mins = Math.floor((abs % 3600) / 60);

    if (days > 0) return "T" + sign + days + "d " + pad2(hrs) + "h " + pad2(mins) + "m";
    if (hrs > 0) return "T" + sign + hrs + "h " + pad2(mins) + "m";
    return "T" + sign + mins + "m";
  }

  function colorForStatus(statusAbbrev) {
    var s = cleanStr(statusAbbrev, 16).toUpperCase();
    if (s === "GO") return "#38BDF8";
    if (s === "TBC") return "#E5A23C";
    return "#94A3B8";
  }

  function describe(payload, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!payload || payload.status === "unavailable" || !Array.isArray(payload.launches)) {
      return {
        level: "unavailable",
        pill: "LNCH —",
        short: "LNCH",
        line: "Upcoming launches unavailable",
        summary: "Launch Library 2 did not answer. Retrying automatically.",
        launches: [],
        count: 0,
        stale: false,
      };
    }
    var fetchedMs = Date.parse(payload.fetchedAt);
    var isStale = Boolean(payload.stale || payload.status === "stale" || (Number.isFinite(fetchedMs) && now - fetchedMs > STALE_MS));
    var list = payload.launches;
    var count = list.length;
    var next = list[0] || null;
    var nextCd = next ? formatCountdown(next, now) : "";
    var line = count
      ? count + " upcoming · Next: " + next.rocket + " (" + nextCd + ")"
      : "No upcoming orbital launches listed";
    var summary = (isStale ? "Cached snapshot (rate-limit/upstream fallback) · " : "Live from The Space Devs LL2 · ") + line;
    return {
      level: isStale ? "stale" : (count ? "live" : "quiet"),
      pill: count ? "LNCH " + count : "LNCH 0",
      short: count ? "LNCH " + count : "LNCH",
      line: line,
      summary: summary,
      launches: list,
      count: count,
      stale: isStale,
    };
  }

  return {
    SOURCE: SOURCE,
    MAX_LAUNCHES: MAX_LAUNCHES,
    normalizePrecision: normalizePrecision,
    isPreciseCountdown: isPreciseCountdown,
    launchFrom: launchFrom,
    normalize: normalize,
    unavailable: unavailable,
    formatCountdown: formatCountdown,
    colorForStatus: colorForStatus,
    describe: describe,
  };
});
