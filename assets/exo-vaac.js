/* NOAA OSPO Washington VAAC Volcanic Ash Advisories (+6/+12/+18 h forecasts).
   Regional coverage: Americas (Washington VAAC); global ash clouds are served by VA SIGMETs.
   Pure functions, no DOM. Works in browser (window.EXO_VAAC), Pages Functions, and Node tests. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_VAAC = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var SOURCE = "NOAA OSPO Washington VAAC";
  var COVERAGE = "Americas (Washington VAAC)";
  var BASE_URL = "https://www.ospo.noaa.gov";
  var INDEX_URL = BASE_URL + "/products/atmosphere/vaac/messages.html";
  var STALE_MS = 60 * 60 * 1000;
  var EARTH_R_KM = 6371.0088;

  function cleanStr(v, maxLen) {
    if (v == null) return "";
    var s = String(v).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
    return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
  }

  function round3(n) {
    return Math.round(n * 1000) / 1000;
  }

  function firstTag(xml, tagName) {
    if (!xml || typeof xml !== "string") return "";
    var re = new RegExp("<(?:[a-zA-Z0-9_-]+:)?" + tagName + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?" + tagName + ">", "i");
    var m = xml.match(re);
    return m ? m[1] : "";
  }

  function allTags(xml, tagName) {
    if (!xml || typeof xml !== "string") return [];
    var re = new RegExp("<(?:[a-zA-Z0-9_-]+:)?" + tagName + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?" + tagName + ">", "gi");
    var out = [];
    var m;
    while ((m = re.exec(xml)) !== null) out.push({ full: m[0], inner: m[1] });
    return out;
  }

  function attr(tagText, name) {
    if (!tagText) return "";
    var re = new RegExp(name + '="([^"]*)"', "i");
    var m = tagText.match(re);
    return m ? m[1] : "";
  }

  function parsePosList(text) {
    var nums = cleanStr(text).split(/\s+/).map(Number).filter(Number.isFinite);
    if (nums.length < 6 || nums.length % 2 !== 0) return null;
    var ring = [];
    for (var i = 0; i < nums.length; i += 2) {
      var lat = nums[i];
      var lon = nums[i + 1];
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
      ring.push([round3(lat), round3(lon)]);
    }
    return ring.length >= 3 ? ring : null;
  }

  function parseClouds(sectionXml) {
    var clouds = [];
    var blocks = allTags(sectionXml, "ashCloud");
    for (var i = 0; i < blocks.length; i++) {
      var inner = blocks[i].inner;
      var upperRaw = cleanStr(firstTag(inner, "upperLimit"), 24);
      var lowerRaw = cleanStr(firstTag(inner, "lowerLimit"), 24);
      var upperFl = upperRaw ? ( /^FL/i.test(upperRaw) ? upperRaw.toUpperCase() : "FL" + upperRaw ) : null;
      var lowerFl = lowerRaw ? ( /^GND|SFC$/i.test(lowerRaw) ? "SFC" : (/^FL/i.test(lowerRaw) ? lowerRaw.toUpperCase() : "FL" + lowerRaw) ) : null;
      var dirNum = Number(cleanStr(firstTag(inner, "directionOfMotion"), 16));
      var spdNum = Number(cleanStr(firstTag(inner, "speedOfMotion"), 16));
      var posLists = allTags(inner, "posList");
      var polygons = [];
      for (var j = 0; j < posLists.length; j++) {
        var ring = parsePosList(posLists[j].inner);
        if (ring) polygons.push(ring);
      }
      clouds.push({
        upperFl: upperFl,
        lowerFl: lowerFl,
        directionDeg: Number.isFinite(dirNum) ? Math.round(dirNum) : null,
        speedKt: Number.isFinite(spdNum) ? Math.round(spdNum) : null,
        polygons: polygons,
      });
    }
    return clouds;
  }

  function absUrl(href) {
    if (!href) return "";
    if (/^https?:\/\//i.test(href)) return href;
    if (href.charAt(0) === "/") return BASE_URL + href;
    return BASE_URL + "/products/atmosphere/vaac/" + href;
  }

  function xmlTimestampMs(xmlUrl) {
    var m = String(xmlUrl || "").match(/_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})\.xml$/i);
    if (!m) return 0;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  }

  /* Extract newest advisory entry per volcano strictly from the "Advisories from the past 24 hours" block. */
  function parseIndex(html) {
    if (!html || typeof html !== "string") return [];
    var start = html.search(/Advisories from the past 24 hours/i);
    if (start === -1) return [];
    var tail = html.slice(start);
    /* End of the past-24h block: next <dt> heading or <hr or archive section */
    var endMatch = tail.slice(35).search(/<dt\b|<h[1-4]\b|<hr\b|Archive of|Volcanoes in Washington/i);
    var block = endMatch !== -1 ? tail.slice(0, 35 + endMatch) : tail.slice(0, 25000);

    var volNames = [];
    var vRe = /<a\s+href="volcanoes\/[^"]+"[^>]*>([^<]+)<\/a>/gi;
    var vm;
    while ((vm = vRe.exec(block)) !== null) {
      volNames.push(cleanStr(vm[1], 80));
    }

    var xmlEntries = [];
    var xRe = /<a\s+href="([^"]*\/xml_files\/[^"]+\.xml)"[^>]*>/gi;
    var xm;
    while ((xm = xRe.exec(block)) !== null) {
      var xmlUrl = absUrl(xm[1]);
      /* Grab nearby text/KML links on the same advisory line */
      var lineSlice = block.slice(Math.max(0, xm.index - 220), Math.min(block.length, xm.index + 320));
      var htmlMatch = lineSlice.match(/<a\s+href="([^"]*\/VAAC\/ARCH[^"]+\.html)"/i);
      var kmlMatch = lineSlice.match(/<a\s+href="([^"]*\/kml_files\/[^"]+\.kml)"/i);
      xmlEntries.push({
        xmlUrl: xmlUrl,
        textUrl: htmlMatch ? absUrl(htmlMatch[1]) : null,
        kmlUrl: kmlMatch ? absUrl(kmlMatch[1]) : null,
        tsMs: xmlTimestampMs(xmlUrl),
      });
    }

    var byKey = {};
    for (var i = 0; i < xmlEntries.length; i++) {
      var entry = xmlEntries[i];
      var volLabel = volNames[i] || "";
      /* Fallback key from product header FVXX21 etc. if column lengths differ */
      var key = volLabel
        ? volLabel.toUpperCase()
        : (entry.xmlUrl.match(/([A-Z]{4}\d{2})_\d{8}_\d{4}\.xml$/i) || ["", entry.xmlUrl])[1].toUpperCase();
      var prev = byKey[key];
      if (!prev || entry.tsMs > prev.tsMs) {
        byKey[key] = {
          key: key,
          volcanoLabel: volLabel,
          xmlUrl: entry.xmlUrl,
          textUrl: entry.textUrl,
          kmlUrl: entry.kmlUrl,
          tsMs: entry.tsMs,
        };
      }
    }

    return Object.keys(byKey)
      .map(function (k) { return byKey[k]; })
      .sort(function (a, b) { return b.tsMs - a.tsMs; });
  }

  function parseIwxxm(xml, meta) {
    if (!xml || typeof xml !== "string" || xml.indexOf("VolcanicAshAdvisory") === -1) return null;

    var issueTime = cleanStr(firstTag(firstTag(xml, "issueTime"), "timePosition"), 40) || null;
    var centreBlock = firstTag(xml, "issuingVolcanicAshAdvisoryCentre");
    var issuingCentre = cleanStr(firstTag(centreBlock, "name"), 40) || "WASHINGTON";

    var volcBlock = firstTag(xml, "EruptingVolcano") || firstTag(xml, "volcano");
    var rawVolcName = cleanStr(firstTag(volcBlock, "name"), 100);
    if (!rawVolcName) return null;
    var numMatch = rawVolcName.match(/^(.*?)\s+(\d{6})$/);
    var volcanoName = numMatch ? cleanStr(numMatch[1], 80) : rawVolcName;
    var volcanoNumber = numMatch ? numMatch[2] : null;

    var posRaw = cleanStr(firstTag(volcBlock, "pos"), 60).split(/\s+/).map(Number);
    var lat = posRaw.length >= 2 && Number.isFinite(posRaw[0]) ? round3(posRaw[0]) : null;
    var lon = posRaw.length >= 2 && Number.isFinite(posRaw[1]) ? round3(posRaw[1]) : null;

    var region = cleanStr(firstTag(xml, "stateOrRegion"), 60);
    var summitNum = Number(cleanStr(firstTag(xml, "summitElevation"), 20));
    var summitFt = Number.isFinite(summitNum) ? Math.round(summitNum) : null;
    var advisoryNumber = cleanStr(firstTag(xml, "advisoryNumber"), 40);
    var infoSource = cleanStr(firstTag(xml, "informationSource"), 160);
    var eruptionDetails = cleanStr(firstTag(xml, "eruptionDetails"), 160);
    var remarks = cleanStr(firstTag(xml, "remarks"), 360);
    var nextAdvisoryTime = cleanStr(firstTag(firstTag(xml, "nextAdvisoryTime"), "timePosition"), 40) || null;

    var obsBlock = firstTag(xml, "observation");
    var obsCondOpen = (obsBlock.match(/<VolcanicAshObservedOrEstimatedConditions[^>]*>/i) || [""])[0];
    var obsStatus = attr(obsCondOpen, "status") || (obsBlock ? "IDENTIFIABLE" : "NOT_PROVIDED");
    var obsTime = cleanStr(firstTag(firstTag(obsBlock, "phenomenonTime"), "timePosition"), 40) || null;
    var obsClouds = parseClouds(obsBlock);
    var obsPolyCount = obsClouds.reduce(function (acc, c) { return acc + c.polygons.length; }, 0);

    var obsMs = Date.parse(obsTime || issueTime || "");
    var fcstTags = allTags(xml, "forecast");
    var forecasts = [];
    for (var i = 0; i < fcstTags.length; i++) {
      var fInner = fcstTags[i].inner;
      var fOpen = (fInner.match(/<VolcanicAshForecastConditions[^>]*>/i) || [""])[0];
      var fStatus = attr(fOpen, "status") || "PROVIDED";
      var fTime = cleanStr(firstTag(firstTag(fInner, "phenomenonTime"), "timePosition"), 40) || null;
      var fClouds = parseClouds(fInner);
      var fMs = Date.parse(fTime || "");
      var leadHours = (i + 1) * 6;
      if (Number.isFinite(obsMs) && Number.isFinite(fMs) && fMs > obsMs) {
        var rawH = (fMs - obsMs) / 3600000;
        var snapped = Math.round(rawH / 6) * 6;
        if (snapped === 6 || snapped === 12 || snapped === 18) leadHours = snapped;
      }
      forecasts.push({
        leadHours: leadHours,
        status: fStatus,
        time: fTime,
        clouds: fClouds,
      });
    }

    var fcstPolyCount = forecasts.reduce(function (acc, f) {
      return acc + f.clouds.reduce(function (a, c) { return a + c.polygons.length; }, 0);
    }, 0);

    var ended = /\b(VA\s+EMS\s+ENDED|EMISSIONS?\s+ENDED|NO\s+VA\s+EXP|ERUPTION\s+ENDED)\b/i.test(eruptionDetails)
      && obsPolyCount === 0 && fcstPolyCount === 0;

    var maxFl = null;
    var allClouds = obsClouds.concat(
      forecasts.reduce(function (acc, f) { return acc.concat(f.clouds); }, [])
    );
    for (var c = 0; c < allClouds.length; c++) {
      var flStr = allClouds[c].upperFl;
      if (!flStr) continue;
      var flVal = Number(flStr.replace(/^FL/i, ""));
      if (Number.isFinite(flVal) && (maxFl == null || flVal > maxFl)) maxFl = flVal;
    }

    return {
      id: (volcanoNumber || volcanoName.replace(/\s+/g, "_")) + ":" + (advisoryNumber || issueTime || "vaa"),
      volcanoName: volcanoName,
      volcanoNumber: volcanoNumber,
      region: region,
      lat: lat,
      lon: lon,
      summitFt: summitFt,
      issuingCentre: issuingCentre,
      advisoryNumber: advisoryNumber,
      issueTime: issueTime,
      nextAdvisoryTime: nextAdvisoryTime,
      infoSource: infoSource,
      eruptionDetails: eruptionDetails,
      remarks: remarks,
      maxFl: maxFl != null ? "FL" + maxFl : null,
      ended: ended,
      observed: {
        status: obsStatus,
        time: obsTime,
        clouds: obsClouds,
      },
      forecasts: forecasts,
      polygonCount: obsPolyCount + fcstPolyCount,
      xmlUrl: meta && meta.xmlUrl ? meta.xmlUrl : null,
      textUrl: meta && meta.textUrl ? meta.textUrl : null,
      kmlUrl: meta && meta.kmlUrl ? meta.kmlUrl : null,
    };
  }

  function distKm(lat1, lon1, lat2, lon2) {
    var dLat = ((lat2 - lat1) * Math.PI) / 180;
    var dLon = ((lon2 - lon1) * Math.PI) / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180)
      * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return EARTH_R_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function matchSigmet(advisory, sigmets) {
    if (!advisory || !Array.isArray(sigmets) || !sigmets.length) return false;
    var name = (advisory.volcanoName || "").toUpperCase();
    for (var i = 0; i < sigmets.length; i++) {
      var s = sigmets[i];
      if (!s) continue;
      var txt = String(s.rawSigmet || s.rawText || s.hazard || s.label || "").toUpperCase();
      if (name && name.length >= 4 && txt.indexOf(name) !== -1) return true;
      if (advisory.lat != null && advisory.lon != null && Number.isFinite(s.lat) && Number.isFinite(s.lon)) {
        if (distKm(advisory.lat, advisory.lon, s.lat, s.lon) <= 150) return true;
      }
    }
    return false;
  }

  function describe(payload, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!payload || payload.ok === false || !Array.isArray(payload.advisories)) {
      return {
        level: "unavailable",
        stale: false,
        coverage: COVERAGE,
        count: 0,
        polygonCount: 0,
        advisories: [],
        summary: "Washington VAAC advisories unavailable right now (Americas coverage; global ash via VA SIGMETs).",
        freshness: "Unavailable",
      };
    }
    var advs = payload.advisories;
    var fetchedMs = Date.parse(payload.fetchedAt || "");
    var ageMs = Number.isFinite(fetchedMs) ? Math.max(0, now - fetchedMs) : 0;
    var stale = Boolean(payload.stale) || (Number.isFinite(fetchedMs) && ageMs > STALE_MS);
    var ageMin = Number.isFinite(fetchedMs) ? Math.max(0, Math.round(ageMs / 60000)) : null;
    var freshness = stale
      ? ("Stale" + (ageMin != null ? " (" + ageMin + "m ago)" : ""))
      : (ageMin != null ? ("Live · " + (ageMin < 1 ? "just now" : ageMin + "m ago")) : "Live");
    var polyTotal = advs.reduce(function (acc, a) { return acc + (a.polygonCount || 0); }, 0);
    var level = advs.length > 0 ? "active" : "quiet";
    var summary = advs.length === 0
      ? ("Quiet — no active Washington VAAC ash advisories (Americas only; global ash via VA SIGMETs). " + freshness + ".")
      : (advs.length + " active Americas ash advisor" + (advs.length === 1 ? "y" : "ies")
        + " (" + polyTotal + " obs/+6/+12/+18h polygons · Washington VAAC; global ash via VA SIGMETs) · " + freshness + ".");

    return {
      level: level,
      stale: stale,
      coverage: payload.coverage || COVERAGE,
      count: advs.length,
      polygonCount: polyTotal,
      advisories: advs,
      summary: summary,
      freshness: freshness,
    };
  }

  return {
    SOURCE: SOURCE,
    COVERAGE: COVERAGE,
    INDEX_URL: INDEX_URL,
    STALE_MS: STALE_MS,
    parseIndex: parseIndex,
    parseIwxxm: parseIwxxm,
    matchSigmet: matchSigmet,
    describe: describe,
  };
});
