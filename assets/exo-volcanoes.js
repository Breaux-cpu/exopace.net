/* USGS Elevated Volcanoes with Aviation Color Codes: normalizer, severity sort, and status summary.
   Pure functions, no DOM. Works in browser (window.EXO_VOLCANOES), Pages Functions, and Node tests. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_VOLCANOES = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var SOURCE = "USGS Volcano Hazards Program";
  var STALE_MS = 60 * 60 * 1000;

  var SEVERITY_RANK = {
    RED: 0,
    ORANGE: 1,
    YELLOW: 2,
    GREEN: 3,
    UNASSIGNED: 4,
  };

  var OBS_REGION = {
    AVO: "Alaska (AVO)",
    HVO: "Hawaii (HVO)",
    CVO: "Cascades (CVO)",
    CALVO: "California (CalVO)",
    YVO: "Yellowstone (YVO)",
    NMI: "Northern Marianas (NMI)",
  };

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

  function normCode(v) {
    var c = cleanStr(v, 20).toUpperCase();
    if (c === "RED" || c === "ORANGE" || c === "YELLOW" || c === "GREEN") return c;
    return "UNASSIGNED";
  }

  function normAlert(v) {
    var a = cleanStr(v, 20).toUpperCase();
    if (a === "WARNING" || a === "WATCH" || a === "ADVISORY" || a === "NORMAL") return a;
    return "UNASSIGNED";
  }

  function normUtc(v) {
    var s = cleanStr(v, 40);
    if (!s) return null;
    var isoCandidate = s.indexOf("T") === -1 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)
      ? s.replace(" ", "T") + "Z"
      : s;
    var ms = Date.parse(isoCandidate);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : s;
  }

  function volcanoFrom(r) {
    if (!r || typeof r !== "object") return null;
    var vnum = cleanStr(r.vnum || r.volcanoCd, 40);
    var name = cleanStr(r.vName || r.name, 100);
    if (!vnum || !name) return null;

    var lat = num(r.lat);
    var lon = num(r.long != null ? r.long : r.lon);
    if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

    var obs = cleanStr(r.obs, 16).toUpperCase();
    var region = OBS_REGION[obs] || (obs || "US Observatory");
    var colorCode = normCode(r.colorCode || r.color_code);
    var alertLevel = normAlert(r.alertLevel || r.alert_level);
    var prevColorCode = normCode(r.colorCodePrev || r.prevColorCode);
    var url = cleanStr(r.noticeUrl || r.url, 240);
    if (url && !/^https?:\/\//i.test(url)) url = "";

    return {
      vnum: vnum,
      name: name,
      region: region,
      obs: obs,
      colorCode: colorCode,
      alertLevel: alertLevel,
      prevColorCode: prevColorCode,
      lat: round(lat, 4),
      lon: round(lon, 4),
      synopsis: cleanStr(r.noticeSynopsis || r.synopsis, 320),
      sentUtc: normUtc(r.sentUtc || r.alertDate),
      url: url || ("https://volcanoes.usgs.gov/vsc/api/volcanoApi/volcano/" + encodeURIComponent(vnum)),
    };
  }

  function severityRank(code) {
    var c = normCode(code);
    return SEVERITY_RANK[c] != null ? SEVERITY_RANK[c] : 4;
  }

  function colorHex(code) {
    var c = normCode(code);
    if (c === "RED") return "#EF4444";
    if (c === "ORANGE") return "#F97316";
    if (c === "YELLOW") return "#F59E0B";
    if (c === "GREEN") return "#22C55E";
    return "#94A3B8";
  }

  function unavailable(now, error) {
    return {
      status: "unavailable",
      stale: false,
      source: SOURCE,
      fetchedAt: iso(now),
      count: 0,
      counts: { RED: 0, ORANGE: 0, YELLOW: 0, GREEN: 0 },
      volcanoes: [],
      error: error || "USGS Volcano API did not answer",
    };
  }

  function normalize(feed, now) {
    if (!Array.isArray(feed)) {
      return unavailable(now, "USGS Volcano API returned an unexpected response");
    }
    var byId = {};
    for (var i = 0; i < feed.length; i++) {
      var item = volcanoFrom(feed[i]);
      if (item && !byId[item.vnum]) byId[item.vnum] = item;
    }
    var list = Object.keys(byId).map(function (k) { return byId[k]; });
    list.sort(function (a, b) {
      return (severityRank(a.colorCode) - severityRank(b.colorCode)) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });
    var counts = { RED: 0, ORANGE: 0, YELLOW: 0, GREEN: 0 };
    for (var j = 0; j < list.length; j++) {
      if (counts[list[j].colorCode] != null) counts[list[j].colorCode]++;
    }
    return {
      status: "live",
      stale: false,
      source: SOURCE,
      fetchedAt: iso(now),
      count: list.length,
      counts: counts,
      volcanoes: list,
    };
  }

  function describe(payload, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!payload || payload.status === "unavailable" || !Array.isArray(payload.volcanoes)) {
      return {
        level: "unavailable",
        pill: "VOLC —",
        short: "VOLC",
        line: "USGS volcano status unavailable",
        summary: "USGS Volcano Hazards API did not answer. Retrying automatically.",
        volcanoes: [],
        count: 0,
        stale: false,
      };
    }
    var fetchedMs = Date.parse(payload.fetchedAt);
    var isStale = Boolean(payload.stale || payload.status === "stale" || (Number.isFinite(fetchedMs) && now - fetchedMs > STALE_MS));
    var list = payload.volcanoes;
    var count = list.length;
    var top = list[0] || null;
    var level = isStale ? "stale" : "quiet";
    if (!isStale && top) {
      if (top.colorCode === "RED") level = "red";
      else if (top.colorCode === "ORANGE") level = "orange";
      else if (top.colorCode === "YELLOW") level = "yellow";
    }
    var line = count
      ? count + " elevated US · Top: " + top.name + " (" + top.colorCode + "/" + top.alertLevel + ")"
      : "No elevated US volcanoes reported";
    var summary = (isStale ? "Cached USGS snapshot · " : "USGS Aviation Color Codes · ") + line;
    return {
      level: level,
      pill: "VOLC " + count,
      short: count ? "VOLC " + count : "VOLC",
      line: line,
      summary: summary,
      volcanoes: list,
      count: count,
      stale: isStale,
    };
  }

  return {
    SOURCE: SOURCE,
    severityRank: severityRank,
    colorHex: colorHex,
    volcanoFrom: volcanoFrom,
    normalize: normalize,
    unavailable: unavailable,
    describe: describe,
  };
});
