/* FEMA flood, USGS PAD-US public land, OSM leaf type, and OSM amateur radio for the current view. */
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

  function put(map, source, data) {
    var src = map.getSource(source);
    if (src) src.setData(data || empty());
  }

  async function pull(map, state, setStatus, token) {
    var bounds = map.getBounds();
    var notes = [];
    var tasks = [];
    if (state.layers.flood) tasks.push(["flood", "flood", "FLOOD", 0.75]);
    if (state.layers.pad) tasks.push(["pad", "pad", "PUBLIC LAND", 0.4]);
    if (state.layers.ham) tasks.push(["ham", "ham", "HAM", 0.45]);
    if (state.layers.leaf) tasks.push(["leaf", "leaf", "LEAF", 0.45]);
    for (var i = 0; i < tasks.length; i++) {
      var task = tasks[i];
      if (spanTooWide(bounds, task[3])) {
        put(map, task[1], empty());
        notes.push(task[2] + " — ZOOM IN");
        continue;
      }
      try {
        var result = task[0] === "flood" ? await loadFlood(bounds) : task[0] === "pad" ? await loadPad(bounds) : await loadProxy(task[0], bounds);
        if (token !== job) return;
        var data = result.data || {};
        if (!result.ok || data.error === "unavailable" || data.error === "origin") {
          put(map, task[1], empty());
          notes.push(task[2] + " UNAVAILABLE");
        } else if (data.error === "zoom") {
          put(map, task[1], empty());
          notes.push(task[2] + " — ZOOM IN");
        } else {
          put(map, task[1], { type: "FeatureCollection", features: data.features || [] });
          if (data.truncated) notes.push(task[2] + " PARTIAL — ZOOM IN");
          else if (!(data.features || []).length) notes.push(task[2] + " — NONE IN VIEW");
          else notes.push(task[2] + " " + data.features.length);
          if (task[0] === "pad" && data.meta) notes.push("USGS PAD-US " + data.meta.version + (data.meta.date ? ", updated " + data.meta.date : ""));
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
    if (!state.layers.flood && !state.layers.ham && !state.layers.leaf && !state.layers.pad) return;
    timer = setTimeout(function () {
      pull(map, state, setStatus, token);
    }, 650);
  }

  root.EXO = root.EXO || {};
  root.EXO.overlays = { sync: sync, padInfo: padInfo };
})(typeof globalThis !== "undefined" ? globalThis : this);
