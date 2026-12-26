/* Orbit feed status for the System page.
   Reads the x-tle-* headers that /api/tle/<group> puts on every answer and turns them into plain words:
   is the copy fresh, where it came from, how old the copy is, and how old the newest orbit data in it is.
   Pure functions only (no DOM, no fetch), so the System page and the Node tests share one classifier.
   Works as a classic script (window.EXO_ORBIT_STATUS) and under Node (module.exports). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.EXO_ORBIT_STATUS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var GROUPS = [
    { id: "stations", label: "Stations" },
    { id: "visual", label: "Visual" },
    { id: "weather", label: "Weather" },
  ];
  var STALE_AFTER_S = 24 * 3600; // the edge function stops trusting the scheduled copy after 24 h

  var SOURCES = {
    "kv-cron": "Scheduled cache",
    "kv-cron-stale": "Scheduled cache",
    "edge-cache": "Edge cache",
    "edge-cache-stale": "Edge cache",
    "celestrak": "Live CelesTrak",
    "static-snapshot": "Bundled snapshot",
    "static-fallback": "Bundled snapshot",
  };

  function sourceWords(source) {
    if (!source) return "Unknown source";
    return SOURCES[source] || String(source);
  }

  function plural(n, word) {
    return n + " " + word + (n === 1 ? "" : "s");
  }

  /* "just now", "42 min", "5 h 12 min", "2 days 3 h" */
  function duration(seconds) {
    if (!Number.isFinite(seconds)) return "";
    var s = Math.max(0, Math.round(seconds));
    if (s < 60) return "under a minute";
    var m = Math.floor(s / 60);
    if (m < 60) return plural(m, "min");
    var h = Math.floor(m / 60);
    if (h < 48) return m % 60 ? h + " h " + (m % 60) + " min" : h + " h";
    var d = Math.floor(h / 24);
    return h % 24 ? plural(d, "day") + " " + (h % 24) + " h" : plural(d, "day");
  }

  function header(headers, name) {
    if (!headers) return null;
    var v = typeof headers.get === "function" ? headers.get(name) : headers[name] != null ? headers[name] : headers[name.toLowerCase()];
    return v == null || v === "" ? null : String(v);
  }

  /* One group's answer -> a status record.
     input: { group, ok, status, headers, networkError } ; now in ms. */
  function classify(input, now) {
    now = Number.isFinite(now) ? now : Date.now();
    var group = input && input.group;
    var meta = GROUPS.filter(function (g) { return g.id === group; })[0];
    var label = meta ? meta.label : String(group || "");
    var base = { group: group, label: label, source: null, sourceWords: "", copyAgeS: null, epochAgeS: null, fetchedAt: null, newestEpoch: null, error: null, count: null, format: null };

    if (!input || input.networkError) {
      return Object.assign(base, { level: "down", state: "NOT REACHABLE", detail: "orbit feed did not answer" });
    }
    if (!input.ok) {
      return Object.assign(base, { level: "down", state: "NOT REACHABLE", detail: "orbit feed answered HTTP " + input.status });
    }
    var h = input.headers;
    var source = header(h, "x-tle-source");
    var cache = header(h, "x-tle-cache");
    if (!source && !cache) {
      return Object.assign(base, { level: "unknown", state: "UNKNOWN", detail: "answer carried no orbit status headers" });
    }
    var fetchedAt = header(h, "x-tle-fetched-at");
    var newestEpoch = header(h, "x-tle-newest-epoch");
    var error = header(h, "x-tle-error");
    var countRaw = header(h, "x-tle-count");
    var count = countRaw != null && /^\d+$/.test(countRaw.trim()) ? parseInt(countRaw.trim(), 10) : null;
    var format = header(h, "x-tle-format");
    var ageRaw = header(h, "x-tle-age-seconds");
    var copyAgeS = ageRaw != null && Number.isFinite(Number(ageRaw)) ? Number(ageRaw) : null;
    var fetchedMs = fetchedAt ? Date.parse(fetchedAt) : NaN;
    if (copyAgeS == null && Number.isFinite(fetchedMs)) copyAgeS = Math.max(0, Math.round((now - fetchedMs) / 1000));
    var epochMs = newestEpoch ? Date.parse(newestEpoch) : NaN;
    var epochAgeS = Number.isFinite(epochMs) ? Math.max(0, Math.round((now - epochMs) / 1000)) : null;

    var rec = Object.assign(base, {
      source: source,
      sourceWords: sourceWords(source),
      cache: cache,
      copyAgeS: copyAgeS,
      epochAgeS: epochAgeS,
      fetchedAt: Number.isFinite(fetchedMs) ? new Date(fetchedMs).toISOString() : null,
      newestEpoch: Number.isFinite(epochMs) ? new Date(epochMs).toISOString() : null,
      error: error,
      count: count,
      format: format,
    });

    var bundled = source === "static-snapshot" || source === "static-fallback" || cache === "FALLBACK";
    var stale = cache === "STALE" || !!error || bundled || (copyAgeS != null && copyAgeS > STALE_AFTER_S);
    if (stale) {
      var why = bundled ? "bundled snapshot, not a fresh download"
        : error ? "refresh failing"
        : cache === "STALE" ? "refresh failing"
        : "copy older than 24 h";
      return Object.assign(rec, { level: "stale", state: "STALE", detail: why });
    }
    return Object.assign(rec, { level: "fresh", state: "FRESH", detail: "" });
  }

  /* "Stations · FRESH · Scheduled cache · copy 1 h 50 min old · newest orbit 16 h old" */
  function groupLine(rec) {
    var parts = [rec.label, rec.state];
    if (rec.level === "down" || rec.level === "unknown") {
      parts.push(rec.detail);
      return parts.join(" · ");
    }
    parts.push(rec.sourceWords);
    if (rec.count != null) parts.push(plural(rec.count, "object"));
    if (rec.level === "stale" && rec.detail) parts.push(rec.detail);
    if (rec.copyAgeS != null) parts.push("copy " + duration(rec.copyAgeS) + " old");
    else if (rec.source === "static-snapshot" || rec.source === "static-fallback") parts.push("copy date not recorded");
    if (rec.epochAgeS != null) parts.push("newest orbit " + duration(rec.epochAgeS) + " old");
    return parts.join(" · ");
  }

  function listWords(names) {
    if (names.length <= 1) return names.join("");
    return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
  }

  function copyPhrase(rec) {
    if (rec.source === "static-snapshot" || rec.source === "static-fallback") return "the bundled snapshot";
    var from = rec.sourceWords.toLowerCase();
    return rec.copyAgeS != null ? "the " + from + " copy from " + duration(rec.copyAgeS) + " ago" : "the " + from + " copy";
  }

  /* Summary across the three groups: { level, summary, alert, lines } */
  function summarize(records) {
    var lines = records.map(groupLine);
    var bad = records.filter(function (r) { return r.level !== "fresh"; });
    if (!bad.length) {
      var totalCount = records.every(function (r) { return r.count != null; }) ? records.reduce(function (sum, r) { return sum + r.count; }, 0) : null;
      var isGpJson = records.some(function (r) { return r.format === "omm-json"; });
      var countBit = totalCount != null ? " · " + plural(totalCount, "object") + (isGpJson ? " (GP JSON)" : "") : "";
      return { level: "fresh", summary: "FRESH" + countBit + " · all " + records.length + " orbit feeds are current", alert: "", lines: lines };
    }
    var down = records.filter(function (r) { return r.level === "down"; });
    var stale = records.filter(function (r) { return r.level === "stale"; });
    var unknown = records.filter(function (r) { return r.level === "unknown"; });
    var level = down.length === records.length ? "down" : stale.length || down.length ? "stale" : "unknown";
    var bits = [];
    if (stale.length) bits.push(stale.length + " stale");
    if (down.length) bits.push(down.length + " not reachable");
    if (unknown.length) bits.push(unknown.length + " unknown");
    var fresh = records.length - bad.length;
    var summary = (level === "down" ? "NOT REACHABLE" : level === "stale" ? "STALE" : "UNKNOWN") + " · " + bits.join(", ") + (fresh ? ", " + fresh + " fresh" : "");

    var alerts = [];
    if (stale.length) {
      var failing = stale.some(function (r) { return r.error || r.cache === "STALE" || r.source === "static-snapshot" || r.source === "static-fallback"; });
      var phrases = stale.map(function (r) { return stale.length > 1 || bad.length > 1 ? r.label + ": " + copyPhrase(r) : copyPhrase(r); });
      alerts.push((failing ? "Orbit refresh failing" : "Orbit copy is old") + " — showing " + phrases.join("; ") + ". Mission keeps working from this copy; the scheduled refresh runs every 3 h.");
    }
    if (down.length) {
      alerts.push("Orbit status not reachable for " + listWords(down.map(function (r) { return r.label; })) + " — check the connection, then use Check again.");
    }
    if (unknown.length) {
      alerts.push("Orbit status unknown for " + listWords(unknown.map(function (r) { return r.label; })) + " — the answer carried no status headers.");
    }
    return { level: level, summary: summary, alert: alerts.join(" "), lines: lines };
  }

  return { GROUPS: GROUPS, STALE_AFTER_S: STALE_AFTER_S, sourceWords: sourceWords, duration: duration, classify: classify, groupLine: groupLine, summarize: summarize };
});
