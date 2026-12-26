/* EXOpace conjunctions: CelesTrak SOCRATES close approaches for /mission/, /system/ and exopace-android.
   Pure functions, no DOM. Works in the browser (window.EXO_CONJ), in the Pages Function, and in node tests.
   Source: https://celestrak.org/SOCRATES/sort-minRange.csv (CelesTrak SOCRATES, public data).
   CSV columns: NORAD_CAT_ID_1,OBJECT_NAME_1,DSE_1,NORAD_CAT_ID_2,OBJECT_NAME_2,DSE_2,TCA,TCA_RANGE,TCA_RELATIVE_SPEED,MAX_PROB,DILUTION
   Field names match exopace-android ConjunctionClient.kt / Conjunction.kt. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_CONJ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var MAX_EVENTS = 30;
  var STALE_AFTER_S = 24 * 3600; /* SOCRATES is recomputed a few times a day */
  var SOURCE = "CelesTrak SOCRATES";

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(String(v).trim());
    return Number.isFinite(n) ? n : null;
  }
  function round(n, d) {
    if (n == null) return null;
    var f = Math.pow(10, d);
    return Math.round(n * f) / f;
  }

  /* RFC-4180 split of one line: quoted fields, "" escapes, commas inside quotes. */
  function splitCsvLine(line) {
    var out = [], cur = "", inQ = false;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (inQ) {
        if (c === '"') {
          if (line.charAt(i + 1) === '"') { cur += '"'; i++; }
          else inQ = false;
        } else cur += c;
      } else if (c === '"') inQ = true;
      else if (c === ",") { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }

  /* SOCRATES TCA "2026-12-28 18:43:58.916" is UTC. Also accepts ISO with T/Z. */
  function parseTcaMs(s) {
    if (!s) return null;
    var t = String(s).trim();
    if (!t) return null;
    var m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z)?$/.exec(t);
    var ms = m ? Date.parse(m[1] + "T" + m[2] + "Z") : Date.parse(t);
    return Number.isFinite(ms) ? ms : null;
  }

  function norad(v) {
    var s = String(v == null ? "" : v).trim();
    return /^\d{1,9}$/.test(s) ? s : "";
  }

  function parseCsv(csv) {
    if (typeof csv !== "string" || !csv) return null;
    var lines = csv.split(/\r?\n/);
    var h = 0;
    while (h < lines.length && !lines[h].trim()) h++;
    if (h >= lines.length) return null;
    var header = splitCsvLine(lines[h]).map(function (x) { return x.trim().toUpperCase(); });
    var ix = {
      n1: header.indexOf("NORAD_CAT_ID_1"), name1: header.indexOf("OBJECT_NAME_1"), dse1: header.indexOf("DSE_1"),
      n2: header.indexOf("NORAD_CAT_ID_2"), name2: header.indexOf("OBJECT_NAME_2"), dse2: header.indexOf("DSE_2"),
      tca: header.indexOf("TCA"), range: header.indexOf("TCA_RANGE"), speed: header.indexOf("TCA_RELATIVE_SPEED"), prob: header.indexOf("MAX_PROB"),
    };
    if (ix.n1 < 0 || ix.n2 < 0 || ix.tca < 0 || ix.range < 0) return null;
    var events = [], seen = {};
    for (var i = h + 1; i < lines.length; i++) {
      var line = lines[i];
      if (!line.trim()) continue;
      var c = splitCsvLine(line);
      var n1 = norad(c[ix.n1]), n2 = norad(c[ix.n2]);
      if (!n1 || !n2) continue;
      var tcaMs = parseTcaMs(c[ix.tca]);
      var range = num(c[ix.range]);
      if (tcaMs == null || range == null || range < 0) continue;
      var id = n1 + "-" + n2 + "-" + tcaMs;
      if (seen[id]) continue;
      seen[id] = true;
      var name1 = ix.name1 >= 0 ? String(c[ix.name1] || "").trim() : "";
      var name2 = ix.name2 >= 0 ? String(c[ix.name2] || "").trim() : "";
      events.push({
        id: id,
        norad1: n1,
        name1: name1 || "NORAD " + n1,
        norad2: n2,
        name2: name2 || "NORAD " + n2,
        tca: new Date(tcaMs).toISOString(),
        tcaMs: tcaMs,
        minRangeKm: round(range, 3),
        relVelKmS: round(num(c[ix.speed]) || 0, 3),
        maxProb: num(c[ix.prob]) || 0,
        daysSinceEpoch1: round(num(c[ix.dse1]) || 0, 3),
        daysSinceEpoch2: round(num(c[ix.dse2]) || 0, 3),
      });
    }
    return events;
  }

  function sortEvents(events, sort) {
    if (sort === "prob") events.sort(function (a, b) { return (b.maxProb - a.maxProb) || (a.minRangeKm - b.minRangeKm) || (a.tcaMs - b.tcaMs); });
    else events.sort(function (a, b) { return (a.minRangeKm - b.minRangeKm) || (b.maxProb - a.maxProb) || (a.tcaMs - b.tcaMs); });
    return events;
  }

  function unavailable(now) {
    return { status: "unavailable", source: SOURCE, updatedAt: new Date(now).toISOString(), updatedAtMs: now, count: 0, minRangeKm: null, events: [] };
  }

  /* csv -> normalized payload. updatedMs is when the SOCRATES file was generated (Last-Modified) or fetched. */
  function normalize(csv, updatedMs, sort) {
    var events = parseCsv(csv);
    if (!events || !events.length) return unavailable(updatedMs);
    sortEvents(events, sort || "range");
    var min = null;
    for (var i = 0; i < events.length; i++) if (min == null || events[i].minRangeKm < min) min = events[i].minRangeKm;
    return {
      status: "live",
      source: SOURCE,
      updatedAt: new Date(updatedMs).toISOString(),
      updatedAtMs: updatedMs,
      count: events.length,
      minRangeKm: min,
      sort: sort === "prob" ? "prob" : "range",
      events: events.slice(0, MAX_EVENTS),
    };
  }

  function severity(km) {
    if (km == null) return "NOMINAL";
    if (km < 1.0) return "CRITICAL";
    if (km < 5.0) return "WATCH";
    return "NOMINAL";
  }

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  /* Same wording as exopace-android formatTcaCountdown. */
  function countdown(tcaMs, nowMs) {
    var d = tcaMs - nowMs;
    if (!(d > 0)) return "PASSED";
    var s = Math.floor(d / 1000);
    var days = Math.floor(s / 86400), hours = Math.floor((s % 86400) / 3600), mins = Math.floor((s % 3600) / 60), secs = s % 60;
    if (days > 0) return "T-" + days + "d " + pad(hours) + "h";
    if (hours > 0) return "T-" + pad(hours) + "h " + pad(mins) + "m";
    return "T-" + pad(mins) + "m " + pad(secs) + "s";
  }

  function fmtKm(km) { return km == null ? "—" : Number(km).toFixed(km < 1 ? 3 : 2) + " km"; }

  function fmtProb(p) {
    if (p == null || !Number.isFinite(p)) return "—";
    if (p === 0) return "0";
    if (p >= 0.001) return String(Math.round(p * 10000) / 10000);
    return p.toExponential(2).replace("e-", "e-");
  }

  function ageWords(s) {
    if (s == null) return "";
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " d ago";
  }

  function upcoming(events, now) {
    return (events || []).filter(function (e) { return e.tcaMs > now; });
  }

  /* View model for the Mission CONJ button/panel and the System row. */
  function describe(data, now) {
    now = now || Date.now();
    if (!data || (data.status !== "live" && data.status !== "cached") || !Array.isArray(data.events) || !data.events.length) {
      return { level: "unavailable", pill: "CONJ —", short: "CONJ —", line: "UNAVAILABLE · CelesTrak SOCRATES did not answer · try Check again", summary: "CelesTrak SOCRATES conjunction data is unavailable right now.", events: [] };
    }
    var evs = data.events;
    var min = data.minRangeKm;
    if (min == null) for (var i = 0; i < evs.length; i++) if (min == null || evs[i].minRangeKm < min) min = evs[i].minRangeKm;
    var crit = evs.filter(function (e) { return severity(e.minRangeKm) === "CRITICAL"; }).length;
    var watch = evs.filter(function (e) { return severity(e.minRangeKm) === "WATCH"; }).length;
    var ageS = data.updatedAtMs ? Math.max(0, Math.round((now - data.updatedAtMs) / 1000)) : null;
    var cached = data.status === "cached";
    var stale = cached || (ageS != null && ageS > STALE_AFTER_S);
    var age = ageS == null ? "" : "updated " + ageWords(ageS);
    var n = evs.length;
    var km = min == null ? "—" : Number(min).toFixed(2) + " km";
    return {
      level: stale ? "stale" : crit ? "critical" : watch ? "watch" : "nominal",
      pill: "CONJ " + n + " · " + km,
      short: "CONJ " + n,
      line: (cached ? "CACHED · " : stale ? "STALE · " : "LIVE · ") + n + " close approaches (min " + km + ") · " + crit + " critical · " + watch + " watch" + (age ? " · " + age : "") + " · " + SOURCE + (cached ? " snapshot (live feed unreachable)" : ""),
      summary: "Top " + n + " closest approaches · " + crit + " critical (< 1 km) · " + watch + " watch (< 5 km)" + (age ? " · " + age : ""),
      events: evs,
      critical: crit,
      watch: watch,
      stale: stale,
    };
  }

  return {
    MAX_EVENTS: MAX_EVENTS, SOURCE: SOURCE, splitCsvLine: splitCsvLine, parseTcaMs: parseTcaMs, parseCsv: parseCsv,
    sortEvents: sortEvents, normalize: normalize, unavailable: unavailable, severity: severity, countdown: countdown,
    fmtKm: fmtKm, fmtProb: fmtProb, ageWords: ageWords, describe: describe, upcoming: upcoming,
  };
});
