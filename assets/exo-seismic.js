/* EXOpace seismic: USGS real-time M4.5+ earthquakes (past day) for /mission/ and /system/.
   Pure functions, no DOM. Works in the browser (window.EXO_SEISMIC), in the Pages Function, and in node tests.
   Source: https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson (USGS, public domain). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_SEISMIC = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var MAX_EVENTS = 50;
  var STALE_AFTER_S = 30 * 60; /* USGS regenerates the summary feed about once a minute */
  var USGS_URL = /^https:\/\/earthquake\.usgs\.gov\//;

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function round(n, d) {
    var f = Math.pow(10, d);
    return Math.round(n * f) / f;
  }
  function iso(ms) {
    var n = num(ms);
    if (n == null || n <= 0) return null;
    var d = new Date(n);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }

  function unavailable(now) {
    return { status: "unavailable", source: "USGS", updatedAt: iso(now) || null, count: 0, maxMag: null, events: [] };
  }

  function eventFrom(f) {
    if (!f || typeof f !== "object") return null;
    var p = f.properties || {};
    var c = f.geometry && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : null;
    if (!c) return null;
    var lon = num(c[0]), lat = num(c[1]), depth = num(c[2]);
    var mag = num(p.mag);
    var time = iso(p.time);
    if (lon == null || lat == null || mag == null || !time) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    var id = f.id != null ? String(f.id) : (p.code ? String(p.net || "") + String(p.code) : "");
    if (!id) return null;
    var url = typeof p.url === "string" && USGS_URL.test(p.url) ? p.url : "https://earthquake.usgs.gov/earthquakes/eventpage/" + encodeURIComponent(id);
    return {
      id: id,
      mag: round(mag, 1),
      place: p.place ? String(p.place).slice(0, 160) : (p.title ? String(p.title).slice(0, 160) : "Unknown location"),
      time: time,
      lat: round(lat, 4),
      lon: round(lon, 4),
      depthKm: depth == null ? null : round(depth, 1),
      tsunami: p.tsunami === 1 || p.tsunami === true,
      url: url,
    };
  }

  /* Newest first (ties: larger magnitude first). count is every valid event in the feed; events is capped. */
  function normalize(feed, now, sort) {
    if (!feed || typeof feed !== "object" || !Array.isArray(feed.features)) return unavailable(now);
    var events = [];
    for (var i = 0; i < feed.features.length; i++) {
      var ev = eventFrom(feed.features[i]);
      if (ev) events.push(ev);
    }
    sortEvents(events, sort || "time");
    var maxMag = null;
    for (var j = 0; j < events.length; j++) if (maxMag == null || events[j].mag > maxMag) maxMag = events[j].mag;
    var generated = feed.metadata ? iso(feed.metadata.generated) : null;
    return {
      status: "live",
      source: "USGS",
      updatedAt: generated || iso(now),
      count: events.length,
      maxMag: maxMag,
      events: events.slice(0, MAX_EVENTS),
    };
  }

  function sortEvents(events, sort) {
    var t = function (e) { return Date.parse(e.time) || 0; };
    if (sort === "mag") events.sort(function (a, b) { return (b.mag - a.mag) || (t(b) - t(a)); });
    else events.sort(function (a, b) { return (t(b) - t(a)) || (b.mag - a.mag); });
    return events;
  }

  function fmtMag(m) {
    return m == null ? "—" : "M" + Number(m).toFixed(1);
  }

  /* Marker colour band: amber below M5.5, red at M5.5 and above, bright red for tsunami-flagged events. */
  function band(ev) {
    if (ev && ev.tsunami) return "tsunami";
    return ev && ev.mag >= 5.5 ? "major" : "moderate";
  }

  function ageWords(s) {
    if (s == null) return "";
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " d ago";
  }

  function agoWords(timeIso, now) {
    var t = Date.parse(timeIso);
    if (!Number.isFinite(t)) return "";
    return ageWords(Math.max(0, Math.round((now - t) / 1000)));
  }

  function localTime(timeIso) {
    var t = Date.parse(timeIso);
    if (!Number.isFinite(t)) return "";
    var d = new Date(t);
    try { return d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { return d.toISOString().slice(0, 16).replace("T", " ") + " UTC"; }
  }

  function depthWords(km) {
    return km == null ? "depth unknown" : (Math.round(km * 10) / 10) + " km deep";
  }

  function plural(n) { return n === 1 ? "quake" : "quakes"; }

  /* View model for the Mission toggle/panel and the System row. */
  function describe(data, now) {
    now = now || Date.now();
    if (!data || data.status !== "live" || !Array.isArray(data.events)) {
      return {
        level: "unavailable",
        pill: "SEISMIC —",
        short: "EQ —",
        line: "UNAVAILABLE · USGS earthquake feed did not answer · try Check again",
        summary: "USGS earthquake feed is unavailable right now.",
        events: [],
      };
    }
    var n = Number(data.count) || 0;
    var max = data.maxMag;
    var fetched = Date.parse(data.updatedAt);
    var ageS = Number.isFinite(fetched) ? Math.max(0, Math.round((now - fetched) / 1000)) : null;
    var stale = ageS != null && ageS > STALE_AFTER_S;
    var age = ageS == null ? "" : "updated " + ageWords(ageS);
    var level = stale ? "stale" : n === 0 ? "quiet" : max >= 6 ? "major" : "active";
    var core = n === 0 ? "0 M4.5+ quakes" : n + " M4.5+ " + plural(n) + " (max " + fmtMag(max) + ")";
    return {
      level: level,
      pill: n === 0 ? "SEISMIC 0" : "SEISMIC " + n + " · " + fmtMag(max),
      short: n === 0 ? "EQ 0" : "EQ " + n,
      line: (stale ? "STALE · " : "LIVE · ") + core + " · past 24 h" + (age ? " · " + age : "") + " · USGS",
      summary: n === 0 ? "No M4.5+ earthquakes in the past 24 hours." : core + " in the past 24 hours" + (age ? " · " + age : ""),
      events: data.events,
      stale: stale,
    };
  }

  return {
    MAX_EVENTS: MAX_EVENTS, STALE_AFTER_S: STALE_AFTER_S,
    normalize: normalize, sortEvents: sortEvents, unavailable: unavailable, describe: describe,
    fmtMag: fmtMag, band: band, ageWords: ageWords, agoWords: agoWords, localTime: localTime, depthWords: depthWords,
  };
});
