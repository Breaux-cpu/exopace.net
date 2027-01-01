/* EXOpace hazards: NASA EONET v3 open natural events (wildfires, severe storms, volcanoes, sea/lake ice) for /mission/ and /system/.
   Pure functions, no DOM. Works in the browser (window.EXO_HAZARDS), in the Pages Function, and in node tests.
   Source: https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100 (NASA EONET, no key). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_HAZARDS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var MAX_EVENTS = 100;
  var STALE_AFTER_S = 60 * 60;
  var SOURCE = "NASA EONET v3";
  var EONET_LINK = "https://eonet.gsfc.nasa.gov/api/v3/events/";
  var CATS = {
    wildfires: { key: "wildfires", one: "wildfire", many: "wildfires", short: "FIRE", color: "#FF5A36" },
    severeStorms: { key: "severeStorms", one: "severe storm", many: "severe storms", short: "STORM", color: "#38BDF8" },
    volcanoes: { key: "volcanoes", one: "volcano", many: "volcanoes", short: "VOLC", color: "#F59E0B" },
    seaLakeIce: { key: "seaLakeIce", one: "sea/lake ice", many: "sea/lake ice", short: "ICE", color: "#93C5FD" },
    other: { key: "other", one: "other", many: "other", short: "HAZ", color: "#93C5FD" },
  };
  var ORDER = ["wildfires", "severeStorms", "volcanoes", "seaLakeIce", "other"];

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function round(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }
  function iso(ms) {
    var n = num(ms);
    if (n == null) return null;
    var d = new Date(n);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  function validLatLon(lat, lon) {
    return lat != null && lon != null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  /* Outer-ring centroid of a Polygon (average of vertices, closing vertex dropped). Longitudes are
     unwrapped around the first vertex so rings crossing the antimeridian average correctly. */
  function ringCentroid(ring) {
    if (!Array.isArray(ring) || !ring.length) return null;
    var pts = [];
    for (var i = 0; i < ring.length; i++) {
      var p = ring[i];
      if (!Array.isArray(p)) continue;
      var lon = num(p[0]), lat = num(p[1]);
      if (lon == null || lat == null) continue;
      pts.push([lon, lat]);
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (!pts.length) return null;
    var ref = pts[0][0], sx = 0, sy = 0;
    for (var j = 0; j < pts.length; j++) {
      var x = pts[j][0];
      while (x - ref > 180) x -= 360;
      while (ref - x > 180) x += 360;
      sx += x; sy += pts[j][1];
    }
    var lon2 = sx / pts.length, lat2 = sy / pts.length;
    while (lon2 > 180) lon2 -= 360;
    while (lon2 < -180) lon2 += 360;
    return validLatLon(lat2, lon2) ? { lat: lat2, lon: lon2 } : null;
  }

  function geomPoint(g) {
    if (!g || typeof g !== "object" || !Array.isArray(g.coordinates)) return null;
    if (g.type === "Point") {
      var lon = num(g.coordinates[0]), lat = num(g.coordinates[1]);
      return validLatLon(lat, lon) ? { lat: lat, lon: lon } : null;
    }
    if (g.type === "Polygon") return ringCentroid(g.coordinates[0]);
    if (g.type === "MultiPolygon") return Array.isArray(g.coordinates[0]) ? ringCentroid(g.coordinates[0][0]) : null;
    return null;
  }

  /* Latest geometry (by date) that has a usable position. */
  function latestGeometry(geoms) {
    if (!Array.isArray(geoms)) return null;
    var best = null, bestT = -Infinity;
    for (var i = 0; i < geoms.length; i++) {
      var pt = geomPoint(geoms[i]);
      if (!pt) continue;
      var t = Date.parse(geoms[i].date);
      if (!Number.isFinite(t)) t = -Infinity;
      if (!best || t >= bestT) { best = { g: geoms[i], pt: pt, t: t }; bestT = t; }
    }
    return best;
  }

  function categoryOf(e) {
    var c = Array.isArray(e.categories) && e.categories[0] && typeof e.categories[0] === "object" ? e.categories[0] : {};
    var id = c.id != null ? String(c.id) : "other";
    var key = CATS[id] && id !== "other" ? id : "other";
    return { id: id, key: key, title: c.title ? String(c.title).slice(0, 60) : (CATS[key].many.charAt(0).toUpperCase() + CATS[key].many.slice(1)) };
  }

  function eventFrom(e) {
    if (!e || typeof e !== "object") return null;
    var id = e.id != null ? String(e.id).trim() : "";
    if (!id) return null;
    var lg = latestGeometry(e.geometry);
    if (!lg) return null;
    var cat = categoryOf(e);
    var mag = num(lg.g.magnitudeValue);
    return {
      id: id,
      title: e.title ? String(e.title).slice(0, 160) : id,
      categoryId: cat.id,
      categoryTitle: cat.title,
      lat: round(lg.pt.lat, 4),
      lon: round(lg.pt.lon, 4),
      updated: Number.isFinite(lg.t) && lg.t !== -Infinity ? iso(lg.t) : null,
      magnitudeValue: mag == null ? null : round(mag, 2),
      magnitudeUnit: lg.g.magnitudeUnit ? String(lg.g.magnitudeUnit).slice(0, 20) : null,
      sourceUrl: EONET_LINK + encodeURIComponent(id),
    };
  }

  function timeOf(ev) { var t = Date.parse(ev.updated); return Number.isFinite(t) ? t : -Infinity; }

  function unavailable(now, error) {
    return { status: "unavailable", source: SOURCE, fetchedAt: iso(now), count: 0, categories: {}, events: [], error: error || "NASA EONET did not answer" };
  }

  function normalize(feed, now) {
    if (!feed || typeof feed !== "object" || !Array.isArray(feed.events)) return unavailable(now, "NASA EONET returned an unexpected response");
    var byId = {};
    for (var i = 0; i < feed.events.length; i++) {
      var ev = eventFrom(feed.events[i]);
      if (!ev) continue;
      var prev = byId[ev.id];
      if (!prev || timeOf(ev) >= timeOf(prev)) byId[ev.id] = ev;
    }
    var all = Object.keys(byId).map(function (k) { return byId[k]; });
    all.sort(function (a, b) { return (timeOf(b) - timeOf(a)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
    var events = all.slice(0, MAX_EVENTS);
    var categories = { wildfires: 0, severeStorms: 0, volcanoes: 0, seaLakeIce: 0, other: 0 };
    for (var j = 0; j < events.length; j++) categories[keyFor(events[j].categoryId)]++;
    return { status: "live", source: SOURCE, fetchedAt: iso(now), count: events.length, categories: categories, events: events };
  }

  function keyFor(categoryId) { return CATS[categoryId] && categoryId !== "other" ? categoryId : "other"; }
  function colorFor(categoryId) { return CATS[keyFor(categoryId)].color; }
  function shortFor(categoryId) { return CATS[keyFor(categoryId)].short; }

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
  function magWords(ev) {
    if (!ev || ev.magnitudeValue == null) return "";
    var u = ev.magnitudeUnit || "";
    if (u === "NM^2") u = "NM²";
    var v = ev.magnitudeValue >= 1000 ? Math.round(ev.magnitudeValue).toLocaleString("en-US") : String(ev.magnitudeValue);
    return v + (u ? " " + u : "");
  }
  function categoryWords(categories) {
    var parts = [];
    var c = categories || {};
    for (var i = 0; i < ORDER.length; i++) {
      var k = ORDER[i], n = Number(c[k]) || 0;
      if (n > 0) parts.push(n + " " + (n === 1 ? CATS[k].one : CATS[k].many));
    }
    return parts.join(", ");
  }

  /* View model for the Mission HAZ button/panel and the System row. */
  function describe(data, now) {
    now = now || Date.now();
    if (!data || (data.status !== "live" && data.status !== "stale") || !Array.isArray(data.events)) {
      return {
        level: "unavailable", pill: "HAZ —", short: "HAZ —",
        line: "UNAVAILABLE · NASA EONET natural hazards feed did not answer · try Check again",
        summary: "NASA EONET natural hazards feed is unavailable right now.",
        categories: {}, events: [],
      };
    }
    var n = Number(data.count) || 0;
    var fetched = Date.parse(data.fetchedAt);
    var ageS = Number.isFinite(fetched) ? Math.max(0, Math.round((now - fetched) / 1000)) : null;
    var stale = data.status === "stale" || (ageS != null && ageS > STALE_AFTER_S);
    var age = ageS == null ? "" : "updated " + ageWords(ageS);
    var cats = categoryWords(data.categories);
    var core = n + " open" + (cats ? " (" + cats + ")" : "");
    return {
      level: stale ? "stale" : n === 0 ? "quiet" : "active",
      pill: "HAZ " + n, short: "HAZ " + n,
      line: (stale ? "STALE · " : "LIVE · ") + core + (age ? " · " + age : "") + " · NASA EONET v3",
      summary: (stale ? "STALE · " : "LIVE · ") + core + (age ? " · " + age : "") + " · NASA EONET v3",
      categories: data.categories || {}, events: data.events, stale: stale,
    };
  }

  return {
    MAX_EVENTS: MAX_EVENTS, STALE_AFTER_S: STALE_AFTER_S, SOURCE: SOURCE, ORDER: ORDER,
    normalize: normalize, unavailable: unavailable, describe: describe, ringCentroid: ringCentroid, latestGeometry: latestGeometry,
    keyFor: keyFor, colorFor: colorFor, shortFor: shortFor, categoryWords: categoryWords, magWords: magWords,
    ageWords: ageWords, agoWords: agoWords, localTime: localTime,
  };
});
