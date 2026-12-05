/* FEMA flood, USGS PAD-US public land, NIFC fire perimeters, USFS MVUM route counts, OSM leaf type, and OSM amateur radio for the current view. */
(function (root) {
  var timer = null;
  var job = 0;

  function empty() {
    return { type: "FeatureCollection", features: [] };
  }

  function spanTooWide(bounds, limit) {
    return bounds.getNorth() - bounds.getSouth() > limit || bounds.getEast() - bounds.getWest() > limit;
  }

  function publicSite() {
    return location.hostname === "exopace.net" || location.hostname === "www.exopace.net";
  }

  async function loadProxy(kind, bounds) {
    var q = "kind=" + encodeURIComponent(kind)
      + "&s=" + bounds.getSouth().toFixed(5)
      + "&w=" + bounds.getWest().toFixed(5)
      + "&n=" + bounds.getNorth().toFixed(5)
      + "&e=" + bounds.getEast().toFixed(5);
    var res = await fetch("/api/overlay?" + q);
    var data = await res.json();
    return { ok: res.ok, data: data };
  }

  async function loadFlood(bounds) {
    if (!publicSite()) return loadProxy("flood", bounds);
    var geometry = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].join(",");
    var url = "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query?where=1%3D1&geometry="
      + encodeURIComponent(geometry)
      + "&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects"
      + "&outFields=FLD_ZONE,ZONE_SUBTY&returnGeometry=true&outSR=4326&f=geojson"
      + "&resultRecordCount=300&geometryPrecision=5";
    var res = await fetch(url);
    if (!res.ok) return { ok: false, data: { error: "unavailable" } };
    var raw = await res.json();
    if (raw.exceededTransferLimit) return { ok: true, data: { error: "zoom", features: [] } };
    var features = [];
    (raw.features || []).slice(0, 300).forEach(function (row) {
      var zone = row.properties && row.properties.FLD_ZONE;
      if (!zone || !row.geometry) return;
      features.push({
        type: "Feature",
        properties: {
          zone: String(zone).slice(0, 12),
          subtype: String((row.properties && row.properties.ZONE_SUBTY) || "").slice(0, 40),
          source: "FEMA NFHL",
        },
        geometry: row.geometry,
      });
    });
    return { ok: true, data: { features: features, source: "FEMA NFHL", truncated: (raw.features || []).length > 300 } };
  }

  var PAD = "https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Manager_Type_PADUS/FeatureServer/0";
  var padMeta = null;

  /* PAD-US version and date come from the USGS layer itself, so the label never goes stale. */
  function padInfo() {
    if (padMeta) return padMeta;
    padMeta = fetch(PAD + "?f=json").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d) return null;
      var v = /PADUS(\d+)_(\d+)/.exec(d.name || "");
      var t = d.editingInfo && (d.editingInfo.dataLastEditDate || d.editingInfo.lastEditDate);
      return {
        version: v ? v[1] + "." + v[2] : "",
        date: t ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "",
      };
    }).catch(function () { padMeta = null; return null; });
    return padMeta;
  }

  async function loadPad(bounds) {
    var w = bounds.getWest(), s = bounds.getSouth(), e = bounds.getEast(), n = bounds.getNorth();
    var offset = Math.max(0.00002, Math.min(0.002, (e - w) / 1200));
    var url = PAD + "/query?where=1%3D1&geometry=" + encodeURIComponent([w, s, e, n].join(","))
      + "&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects"
      + "&outFields=Mang_Type,Mang_Name,Unit_Nm,Pub_Access,Des_Tp&orderByFields=GIS_Acres%20DESC"
      + "&returnGeometry=true&outSR=4326&f=geojson&resultRecordCount=600&geometryPrecision=5"
      + "&maxAllowableOffset=" + offset.toFixed(6);
    var res = await fetch(url);
    if (!res.ok) return { ok: false, data: { error: "unavailable" } };
    var raw = await res.json();
    if (raw.error) return { ok: false, data: { error: "unavailable" } };
    var features = [];
    (raw.features || []).forEach(function (row) {
      var p = row.properties || {};
      if (!row.geometry) return;
      features.push({
        type: "Feature",
        properties: {
          mtype: String(p.Mang_Type || "UNK").slice(0, 6),
          manager: String(p.Mang_Name || "").slice(0, 12),
          unit: String(p.Unit_Nm || "").slice(0, 120),
          access: String(p.Pub_Access || "UK").slice(0, 3),
        },
        geometry: row.geometry,
      });
    });
    var meta = await padInfo();
    return { ok: true, data: { features: features, truncated: !!(raw.exceededTransferLimit || (raw.properties && raw.properties.exceededTransferLimit)), meta: meta } };
  }

  var NIFC = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/";
  var FIRE_YTD = NIFC + "WFIGS_Interagency_Perimeters_YearToDate/FeatureServer/0";
  var FIRE_WFIGS = NIFC + "WFIGS_Interagency_Perimeters/FeatureServer/0";
  var FIRE_HIST = NIFC + "InterAgencyFirePerimeterHistory_All_Years_View/FeatureServer/0";
  var fireMeta = {};

  /* When NIFC last changed a layer, read from the layer itself. */
  function editedAt(url) {
    if (fireMeta[url]) return fireMeta[url];
    fireMeta[url] = fetch(url + "?f=json").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      var t = d && d.editingInfo && (d.editingInfo.dataLastEditDate || d.editingInfo.lastEditDate);
      return t ? new Date(t) : null;
    }).catch(function () { fireMeta[url] = null; return null; });
    return fireMeta[url];
  }

  function shortDate(d, withTime) {
    if (!d) return "";
    var o = { month: "short", day: "numeric", year: "numeric" };
    if (withTime) { o.hour = "numeric"; o.minute = "2-digit"; }
    return d.toLocaleString("en-US", o);
  }

  /* How long ago, in whole plain units: "40 min ago", "3 h ago", "12 days ago", "5 months ago". */
  function ago(d, now) {
    if (!d || !isFinite(d.getTime())) return "";
    var mins = Math.max(0, Math.round(((now || Date.now()) - d.getTime()) / 60000));
    if (mins < 60) return mins <= 1 ? "just now" : mins + " min ago";
    var h = Math.round(mins / 60);
    if (h < 48) return h + " h ago";
    var days = Math.round(h / 24);
    if (days < 60) return days + " days ago";
    return Math.round(days / 30.4) + " months ago";
  }

  /* The fire key keeps the data age on screen after the status line moves on. */
  var fireAge = { ytd: "", hist: "" };
  function paintFireAge() {
    var el = typeof document !== "undefined" && document.getElementById("fm-fire-age");
    if (!el) return;
    var parts = [];
    if (fireAge.ytd) parts.push("This year's perimeters: NIFC last updated " + fireAge.ytd + ".");
    if (fireAge.hist) parts.push("Fire history: last updated " + fireAge.hist + ".");
    el.textContent = parts.join(" ");
    el.hidden = !parts.length;
  }

  function envelope(bounds) {
    return "&geometry=" + encodeURIComponent([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].join(","))
      + "&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=true&outSR=4326&f=geojson&geometryPrecision=5"
      + "&maxAllowableOffset=" + Math.max(0.00002, Math.min(0.003, (bounds.getEast() - bounds.getWest()) / 1200)).toFixed(6);
  }

  async function arcgis(url) {
    var res = await fetch(url);
    if (!res.ok) throw new Error("unavailable");
    var raw = await res.json();
    if (raw.error) throw new Error("unavailable");
    return { features: (raw.features || []).filter(function (f) { return f && f.geometry; }), truncated: !!(raw.exceededTransferLimit || (raw.properties && raw.properties.exceededTransferLimit)) };
  }

  function acres(v) { var n = Number(v); return isFinite(n) && n > 0 ? Math.round(n) : 0; }

  /* This year's wildfire perimeters from NIFC WFIGS. Fires with no out date are drawn as active. */
  async function loadFireYtd(bounds) {
    try {
      var got = await arcgis(FIRE_YTD + "/query?where=1%3D1&outFields=poly_IncidentName,poly_GISAcres,attr_FireDiscoveryDateTime,attr_FireOutDateTime,attr_PercentContained,poly_DateCurrent&orderByFields=poly_GISAcres%20DESC&resultRecordCount=800" + envelope(bounds));
      var features = got.features.map(function (f) {
        var p = f.properties || {};
        return { type: "Feature", geometry: f.geometry, properties: {
          name: String(p.poly_IncidentName || "Unnamed fire").slice(0, 80),
          year: p.attr_FireDiscoveryDateTime ? new Date(p.attr_FireDiscoveryDateTime).getFullYear() : new Date().getFullYear(),
          acres: acres(p.poly_GISAcres),
          out: p.attr_FireOutDateTime ? 1 : 0,
          active: !p.attr_FireOutDateTime && !(Number(p.attr_PercentContained) >= 100) ? 1 : 0,
          contained: p.attr_PercentContained == null ? -1 : Number(p.attr_PercentContained),
          mapped: p.poly_DateCurrent ? shortDate(new Date(p.poly_DateCurrent)) + " (" + ago(new Date(p.poly_DateCurrent)) + ")" : "",
        } };
      });
      var at = await editedAt(FIRE_YTD);
      if (at) { fireAge.ytd = shortDate(at, true) + " (" + ago(at) + ")"; paintFireAge(); }
      return { ok: true, data: { features: features, truncated: got.truncated, source: "NIFC WFIGS" + (at ? ", updated " + shortDate(at, true) + " (" + ago(at) + ")" : ", update time unknown") + " · perimeters, not closures" } };
    } catch (err) {
      return { ok: false, data: { error: "unavailable" } };
    }
  }

  /* Past fires: the NIFC Interagency Fire Perimeter History up to 2019, then WFIGS perimeters from 2020 through last year. */
  async function loadFireHistory(bounds) {
    var thisYear = new Date().getFullYear();
    try {
      var both = await Promise.all([
        arcgis(FIRE_HIST + "/query?where=FIRE_YEAR_INT%20%3C%3D%202019&outFields=INCIDENT,FIRE_YEAR_INT,GIS_ACRES&orderByFields=GIS_ACRES%20DESC&resultRecordCount=500" + envelope(bounds)),
        arcgis(FIRE_WFIGS + "/query?where=" + encodeURIComponent("attr_IncidentTypeCategory = 'WF' AND attr_FireDiscoveryDateTime >= TIMESTAMP '2020-01-01 00:00:00' AND attr_FireDiscoveryDateTime < TIMESTAMP '" + thisYear + "-01-01 00:00:00'")
          + "&outFields=poly_IncidentName,poly_GISAcres,attr_FireDiscoveryDateTime&orderByFields=poly_GISAcres%20DESC&resultRecordCount=500" + envelope(bounds)),
      ]);
      var features = [];
      both[0].features.forEach(function (f) {
        var p = f.properties || {};
        features.push({ type: "Feature", geometry: f.geometry, properties: { name: String(p.INCIDENT || "Unnamed fire").slice(0, 80), year: Number(p.FIRE_YEAR_INT) || 0, acres: acres(p.GIS_ACRES) } });
      });
      both[1].features.forEach(function (f) {
        var p = f.properties || {};
        features.push({ type: "Feature", geometry: f.geometry, properties: { name: String(p.poly_IncidentName || "Unnamed fire").slice(0, 80), year: p.attr_FireDiscoveryDateTime ? new Date(p.attr_FireDiscoveryDateTime).getFullYear() : 0, acres: acres(p.poly_GISAcres) } });
      });
      features.forEach(function (f) { f.properties.age = f.properties.year ? thisYear - f.properties.year : 99; });
      var at = await editedAt(FIRE_HIST);
      if (at) { fireAge.hist = shortDate(at) + " (" + ago(at) + "), plus WFIGS 2020–" + (thisYear - 1); paintFireAge(); }
      return { ok: true, data: { features: features, truncated: both[0].truncated || both[1].truncated, source: "NIFC fire history" + (at ? " " + shortDate(at) + " (" + ago(at) + ")" : "") + " + WFIGS 2020–" + (thisYear - 1) + " · perimeters, not closures" } };
    } catch (err) {
      return { ok: false, data: { error: "unavailable" } };
    }
  }

  var MVUM = "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_01/MapServer";
  var MVUM_FIELDS = [["passengervehicle", "cars"], ["highclearancevehicle", "high-clearance"], ["fourwd_gt50inches", "4WD over 50 in"], ["atv", "ATV"], ["motorcycle", "motorcycle"], ["other_ohv_lt50inches", "OHV under 50 in"]];

  function envelopeOnly(bounds) {
    return "&geometry=" + encodeURIComponent([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].join(","))
      + "&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects";
  }

  /* The map draws the USFS MVUM images itself; this only counts routes so the status can say ZOOM IN, NONE IN VIEW or UNAVAILABLE. */
  async function loadMvumCount(bounds) {
    try {
      var counts = await Promise.all([1, 2].map(function (layer) {
        return fetch(MVUM + "/" + layer + "/query?where=1%3D1&returnCountOnly=true&f=json" + envelopeOnly(bounds)).then(function (r) {
          if (!r.ok) throw new Error("unavailable");
          return r.json();
        }).then(function (d) {
          if (d.error || typeof d.count !== "number") throw new Error("unavailable");
          return d.count;
        });
      }));
      return { ok: true, data: { count: counts[0] + counts[1], roads: counts[0], trails: counts[1] } };
    } catch (err) {
      return { ok: false, data: { error: "unavailable" } };
    }
  }

  /* What the MVUM says about the route under a tap: designation, season, and open dates by vehicle class. */
  async function mvumAt(map, lngLat) {
    var a = map.unproject([map.project(lngLat).x - 8, map.project(lngLat).y + 8]);
    var b = map.unproject([map.project(lngLat).x + 8, map.project(lngLat).y - 8]);
    var geom = encodeURIComponent([a.lng, a.lat, b.lng, b.lat].join(","));
    for (var layer = 1; layer <= 2; layer++) {
      var r = await fetch(MVUM + "/" + layer + "/query?where=1%3D1&geometry=" + geom + "&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=false&resultRecordCount=1&f=json&outFields=*");
      if (!r.ok) throw new Error("unavailable");
      var d = await r.json();
      if (d.error) throw new Error("unavailable");
      var row = d.features && d.features[0] && d.features[0].attributes;
      if (!row) continue;
      var parts = [(layer === 1 ? "Road " : "Trail ") + [row.id, row.name].filter(Boolean).join(" ")];
      if (row.mvum_symbol_name) parts.push(row.mvum_symbol_name);
      if (String(row.seasonal || "").toLowerCase() === "seasonal") {
        var dates = [];
        MVUM_FIELDS.forEach(function (f) {
          var open = String(row[f[0]] || "").toLowerCase() === "open";
          var when = row[f[0].replace("inches", "") + "_datesopen"] || row[f[0] + "_datesopen"];
          if (open && when) dates.push(f[1] + " " + when);
        });
        if (dates.length) parts.push("open " + dates.slice(0, 3).join(", "));
      }
      if (row.forestname) parts.push(row.forestname + (row.districtname ? ", " + row.districtname : ""));
      return parts.join(" · ") + " (USFS MVUM)";
    }
    return "";
  }

  function put(map, source, data) {
    var src = source && map.getSource(source);
    if (src) src.setData(data || empty());
  }

  async function pull(map, state, setStatus, token) {
    var bounds = map.getBounds();
    var notes = [];
    var tasks = [];
    if (state.layers.flood) tasks.push(["flood", "flood", "FLOOD", 0.75]);
    if (state.layers.pad) tasks.push(["pad", "pad", "PUBLIC LAND", 0.4]);
    if (state.layers.fire) tasks.push(["fire", "fire", "FIRES THIS YEAR", 6]);
    if (state.layers.firehist) tasks.push(["firehist", "firehist", "FIRE HISTORY", 1.2]);
    if (state.layers.mvum) tasks.push(["mvum", "", "MVUM", 2]);
    if (state.layers.ham) tasks.push(["ham", "ham", "HAM", 0.45]);
    if (state.layers.leaf) tasks.push(["leaf", "leaf", "LEAF", 0.45]);
    for (var i = 0; i < tasks.length; i++) {
      var task = tasks[i];
      if (task[0] === "mvum" ? map.getZoom() < 10 : spanTooWide(bounds, task[3])) {
        put(map, task[1], empty());
        notes.push(task[2] + " — ZOOM IN");
        continue;
      }
      try {
        var result = task[0] === "flood" ? await loadFlood(bounds) : task[0] === "pad" ? await loadPad(bounds)
          : task[0] === "mvum" ? await loadMvumCount(bounds)
          : task[0] === "fire" ? await loadFireYtd(bounds) : task[0] === "firehist" ? await loadFireHistory(bounds) : await loadProxy(task[0], bounds);
        if (token !== job) return;
        var data = result.data || {};
        if (!result.ok || data.error === "unavailable" || data.error === "origin") {
          put(map, task[1], empty());
          notes.push(task[2] + " UNAVAILABLE");
        } else if (task[0] === "mvum") {
          notes.push(data.count ? "MVUM " + data.roads + " roads, " + data.trails + " trails · USFS, designated for motor vehicles" : "MVUM — NONE IN VIEW · only National Forest routes designated for motor vehicles are listed");
        } else if (data.error === "zoom") {
          put(map, task[1], empty());
          notes.push(task[2] + " — ZOOM IN");
        } else {
          put(map, task[1], { type: "FeatureCollection", features: data.features || [] });
          if (data.truncated) notes.push(task[2] + " PARTIAL — ZOOM IN");
          else if (!(data.features || []).length) notes.push(task[2] + " — NONE IN VIEW");
          else notes.push(task[2] + " " + data.features.length);
          if (data.source) notes.push(data.source);
          if (task[0] === "pad") notes.push((data.meta ? "USGS PAD-US " + data.meta.version + (data.meta.date ? ", updated " + data.meta.date : "") : "USGS PAD-US") + " · reference only, not a legal boundary");
        }
      } catch (err) {
        if (token !== job) return;
        put(map, task[1], empty());
        notes.push(task[2] + " UNAVAILABLE");
      }
    }
    if (token === job && notes.length && setStatus) setStatus(notes.join("  ·  "));
  }

  function sync(map, state, setStatus) {
    /* isStyleLoaded() is false while any tile is still loading, which used to drop overlay loads after a move. */
    if (!map || !state || !map.getLayer || !map.getLayer("flood-fill")) return;
    clearTimeout(timer);
    job += 1;
    var token = job;
    if (!state.layers.flood && !state.layers.ham && !state.layers.leaf && !state.layers.pad && !state.layers.fire && !state.layers.firehist && !state.layers.mvum) return;
    timer = setTimeout(function () {
      pull(map, state, setStatus, token);
    }, 650);
  }

  root.EXO = root.EXO || {};
  root.EXO.overlays = { sync: sync, padInfo: padInfo, mvumAt: mvumAt, ago: ago };
})(typeof globalThis !== "undefined" ? globalThis : this);
