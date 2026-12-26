(function () {
  var EXO = globalThis.EXO;
  var state = {
    series: "letter",
    scale: 50000,
    orient: "portrait",
    units: "metric",
    labels: "sparse",
    ink: "color",
    hill: "soft",
    contours: "full",
    base: "paper",
    offline: false,
    secondary: "off",
    measure: "off",
    layers: {
      woods: true, water: true, roads: true, trails: true, rail: true,
      air: true, buildings: true, land: true, peaks: true, grid: true,
      power: false, pipeline: false, flood: false, dep: false, slope: false, pad: false, fire: false, firehist: false, mvum: false, naip: false, ham: false, leaf: false,
    },
    sheets: [],
    active: null,
  };
  var past = [];
  var future = [];
  var magCache = {};
  var magTimer = null;
  var quadNames = Object.create(null);
  var quadPending = Object.create(null);
  var quadQueue = [];
  var quadBusy = 0;
  var measurePoints = [];
  var measureToken = 0;
  var topoToken = 0;
  var topoFor = "";

  var map;
  var startView = { center: [-98.5, 39.5], zoom: 4 };
  var drag = null;
  var box = null;
  var moved = false;

  function $(id) { return document.getElementById(id); }

  function setStatus(text) {
    var el = $("fm-status");
    if (el) el.textContent = text;
  }

  function screenScale() {
    var lat = map.getCenter().lat * Math.PI / 180;
    var mpp = 156543.03392 * Math.cos(lat) / Math.pow(2, map.getZoom());
    return Math.round((mpp * 1000) / 0.264583);
  }

  var nf = typeof Intl !== "undefined" ? new Intl.NumberFormat("en-US") : null;
  function num(n) { return nf ? nf.format(n) : Number(n).toLocaleString("en-US"); }

  function readout() {
    var c = map.getCenter();
    var mgrs = "—";
    try { mgrs = EXO.mgrs.format(c.lng, c.lat); } catch (err) { mgrs = "POLAR"; }
    $("fm-mgrs").textContent = mgrs;
    var sheetText = state.series === "letter"
      ? "SHEET 1:" + num(state.scale)
      : EXO.sheets.seriesTitle(state.series);
    $("fm-scale").textContent = "SCREEN 1:" + num(screenScale()) + "  ·  " + sheetText;
    var quads = state.sheets.filter(function (s) { return s.kind === "quad"; }).length;
    var countText = quads && quads === state.sheets.length
      ? quads + " QUAD" + (quads === 1 ? "" : "S")
      : state.sheets.length + " PAGE" + (state.sheets.length === 1 ? "" : "S");
    var activeNow = activeSheet();
    if (activeNow && activeNow.mapName) countText += " · " + activeNow.mapName;
    $("fm-count").textContent = countText;
    var adj = $("fm-adjoins");
    if (adj) {
      var beside = activeNow && activeNow.kind === "quad" ? EXO.sheets.adjoinLines(activeNow) : [];
      adj.hidden = !beside.length;
      adj.textContent = beside.length ? "ADJOINS  " + beside.join("  ·  ") : "";
    }
    var north = $("fm-north");
    if (north) north.textContent = northText(c);
    if (globalThis.EXO.field) EXO.field.sync(c.lat, c.lng);
    var key = c.lat.toFixed(1) + "," + c.lng.toFixed(1);
    if (magCache[key] === undefined) {
      clearTimeout(magTimer);
      magTimer = setTimeout(fetchMag, 700);
    }
  }

  function northText(c) {
    try {
      var g = EXO.mgrs.convergence(c.lat, c.lng);
      var key = c.lat.toFixed(1) + "," + c.lng.toFixed(1);
      var mag = Object.prototype.hasOwnProperty.call(magCache, key) ? magCache[key] : undefined;
      var magText = mag === undefined ? "magnetic …" : mag == null ? "magnetic (use a current chart)" : "magnetic north " + Math.abs(mag).toFixed(1) + "° " + (mag >= 0 ? "E" : "W");
      return "Grid north " + Math.abs(g).toFixed(1) + "° " + (g >= 0 ? "E" : "W") + "  ·  " + magText;
    } catch (err) {
      return "Grid north — · magnetic —";
    }
  }

  async function fetchMag() {
    if (!map) return;
    var c = map.getCenter();
    var key = c.lat.toFixed(1) + "," + c.lng.toFixed(1);
    if (magCache[key] === undefined) magCache[key] = await (await need("print")).magDecl(c.lat, c.lng);
    var north = $("fm-north");
    if (north) north.textContent = northText(map.getCenter());
  }

  function snap() {
    return {
      series: state.series,
      scale: state.scale,
      orient: state.orient,
      active: state.active,
      sheets: state.sheets.map(function (s) { return EXO.sheets.encodeSheet(s); }),
    };
  }

  function restore(item) {
    state.series = item.series || "letter";
    state.scale = item.scale;
    state.orient = item.orient;
    state.sheets = item.sheets.map(function (b) {
      if (Array.isArray(b)) return EXO.sheets.make(b[0], b[1], b[2], b[3], b[4], b[5]);
      return EXO.sheets.decodeSheet(b, state.scale, state.orient);
    });
    state.active = item.active;
    paintChips();
    syncSheets();
  }

  function remember() {
    past.push(snap());
    if (past.length > 40) past.shift();
    future = [];
  }

  function undo() {
    if (!past.length) return;
    future.push(snap());
    restore(past.pop());
    setStatus("Undo");
  }

  function redo() {
    if (!future.length) return;
    past.push(snap());
    restore(future.pop());
    setStatus("Redo");
  }

  function sheetFC() {
    return {
      type: "FeatureCollection",
      features: state.sheets.map(function (s) {
        return {
          type: "Feature",
          properties: { id: s.id, active: s.id === state.active ? 1 : 0, name: s.kind === "quad" ? (s.mapName || s.name) : "" },
          geometry: { type: "Polygon", coordinates: [EXO.sheets.ring(s)] },
        };
      }),
    };
  }

  function syncSheets() {
    state.sheets.forEach(rememberQuadName);
    var src = map.getSource("sheets");
    if (src) src.setData(sheetFC());
    readout();
    writeHash();
    state.sheets.forEach(enqueueQuadName);
    dropStaleTopo();
  }

  function rememberQuadName(sheet) {
    if (!sheet || sheet.kind !== "quad") return;
    var cached = quadNames[sheet.id];
    if (cached) sheet.mapName = cached;
  }

  function enqueueQuadName(sheet) {
    if (!sheet || sheet.kind !== "quad") return;
    if (!EXO.sheets.quadIndexLayer(sheet.series)) return;
    if (sheet.mapName || Object.prototype.hasOwnProperty.call(quadNames, sheet.id) || quadPending[sheet.id]) return;
    quadPending[sheet.id] = {
      id: sheet.id,
      series: sheet.series,
      south: sheet.south,
      west: sheet.west,
      north: sheet.north,
      east: sheet.east,
    };
    quadQueue.push(sheet.id);
    pumpQuadNames();
  }

  function startQuadJob(id, job) {
    quadBusy += 1;
    fetchQuadName(job).then(function (name) {
      finishQuadName(id, name, false);
    }, function () {
      finishQuadName(id, "", true);
    });
  }

  function pumpQuadNames() {
    while (quadBusy < 3 && quadQueue.length) {
      var id = quadQueue.shift();
      var job = quadPending[id];
      if (!job) continue;
      startQuadJob(id, job);
    }
  }

  function finishQuadName(id, name, failed) {
    delete quadPending[id];
    quadBusy -= 1;
    if (!failed && !Object.prototype.hasOwnProperty.call(quadNames, id)) {
      quadNames[id] = name || "";
      if (name) {
        state.sheets.forEach(function (sheet) {
          if (sheet.id === id) sheet.mapName = name;
        });
        if (map) syncSheets();
      }
    }
    pumpQuadNames();
  }

  function cleanQuadName(value) {
    var text = String(value || "").replace(/[\u0000-\u001f]/g, "").trim();
    if (!text || text.toLowerCase() === "null") return "";
    return text.slice(0, 64);
  }

  async function fetchQuadName(job) {
    var lat = (job.south + job.north) / 2;
    var lon = (job.west + job.east) / 2;
    var layer = EXO.sheets.quadIndexLayer(job.series);
    if (!layer) return "";
    var url = "https://carto.nationalmap.gov/arcgis/rest/services/map_indices/MapServer/"
      + layer + "/query?geometry=" + encodeURIComponent(lon.toFixed(5) + "," + lat.toFixed(5))
      + "&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects"
      + "&outFields=CELL_NAME&returnGeometry=true&outSR=4326&geometryPrecision=4&f=json&resultRecordCount=1";
    var res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error("quad name");
    var data = await res.json();
    var feat = data.features && data.features[0];
    var ring = feat && feat.geometry && feat.geometry.rings && feat.geometry.rings[0];
    if (!ring || !ring.length) return "";
    var west = Infinity;
    var south = Infinity;
    var east = -Infinity;
    var north = -Infinity;
    ring.forEach(function (point) {
      if (!point || point.length < 2) return;
      var x = Number(point[0]);
      var y = Number(point[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      west = Math.min(west, x);
      east = Math.max(east, x);
      south = Math.min(south, y);
      north = Math.max(north, y);
    });
    var probe = { kind: "quad", west: job.west, south: job.south, east: job.east, north: job.north };
    if (!EXO.sheets.quadExtentFits(probe, west, south, east, north)) return "";
    var attrs = feat.attributes || {};
    return cleanQuadName(attrs.CELL_NAME || attrs.cell_name);
  }

  function measureFC() {
    var features = [];
    if (measurePoints.length >= 2) {
      var line = EXO.measure.routeLine(measurePoints);
      if (line.length >= 2) {
        features.push({
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: line },
        });
      }
    }
    measurePoints.forEach(function (point) {
      features.push({
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [point.lon, point.lat] },
      });
    });
    return { type: "FeatureCollection", features: features };
  }

  function elevText(fromElev, toElev) {
    var imperial = state.units === "imperial";
    var scale = imperial ? 3.280839895 : 1;
    var unit = imperial ? "FT" : "M";
    var from = Math.round(fromElev * scale);
    var to = Math.round(toElev * scale);
    var delta = to - from;
    return "ELEV " + from.toLocaleString("en-US") + " " + unit
      + " TO " + to.toLocaleString("en-US") + " " + unit
      + "  ·  Δ " + (delta > 0 ? "+" : "") + delta.toLocaleString("en-US") + " " + unit;
  }

  function mgrsText(point) {
    try { return EXO.mgrs.format(point.lon, point.lat); }
    catch (err) { return ""; }
  }

  function measureLegs() {
    var legs = [];
    for (var i = 1; i < measurePoints.length; i++) {
      var from = measurePoints[i - 1];
      var to = measurePoints[i];
      var conv = EXO.mgrs.convergence(from.lat, from.lon);
      var decl = from.declKnown ? from.decl : null;
      legs.push(EXO.measure.solve(from.lat, from.lon, to.lat, to.lon, conv, decl));
    }
    return legs;
  }

  function paintMeasure() {
    var el = $("fm-leg");
    if (!el) return;
    if (state.measure !== "on") {
      el.textContent = "Measure is off. Turn it on, then click the map to start a route.";
      return;
    }
    if (measurePoints.length === 0) {
      el.textContent = "Click the map to start the route.";
      return;
    }
    if (measurePoints.length === 1) {
      el.textContent = "Click the next point on the map.";
      return;
    }
    var a = measurePoints[measurePoints.length - 2];
    var b = measurePoints[measurePoints.length - 1];
    var legs;
    try {
      legs = measureLegs();
    } catch (err) {
      el.textContent = "That click is outside the measure grid.";
      return;
    }
    var result = legs[legs.length - 1];
    if (!result && measurePoints.length === 2) {
      el.textContent = "Could not compute that distance.";
      return;
    }
    if (result && result.distanceM === 0 && measurePoints.length === 2) {
      el.textContent = "Same point.";
      return;
    }
    var lines = [];
    for (var i = 0; i < legs.length; i++) {
      var leg = legs[i];
      var from = measurePoints[i];
      var head = legs.length > 1 ? "LEG " + (i + 1) + "  ·  " : "";
      if (!leg) {
        lines.push(head + "NO GEODETIC SOLUTION");
        continue;
      }
      if (leg.distanceM === 0) {
        lines.push(head + "SAME POINT");
        continue;
      }
      var zone;
      try { zone = EXO.mgrs.zoneFor(from.lat, from.lon); }
      catch (err) { zone = ""; }
      lines.push(head + EXO.measure.formatDistance(leg.distanceM, state.units));
      if (leg.trueAz != null) {
        lines.push("TRUE " + EXO.measure.azText(leg.trueAz) + "  ·  GRID " + EXO.measure.azText(leg.gridAz) + (zone === "" ? "" : " Z" + zone));
        lines.push(leg.magAz == null ? "magnetic (use a current chart)" : "magnetic " + EXO.measure.azText(leg.magAz));
        lines.push("BACK " + EXO.measure.azText(leg.backTrue));
      }
    }
    if (legs.length > 1) {
      var total = EXO.measure.totalDistance(legs);
      if (total != null) lines.push("TOTAL " + EXO.measure.formatDistance(total, state.units));
    }
    var startGrid = mgrsText(a);
    var endGrid = mgrsText(b);
    if (startGrid) lines.push("START " + startGrid);
    if (endGrid) lines.push("END " + endGrid);
    if (result && Number.isFinite(a.elev) && Number.isFinite(b.elev)) {
      lines.push(elevText(a.elev, b.elev));
      var grade = EXO.measure.slope(result.distanceM, b.elev - a.elev);
      if (grade) {
        lines.push("SLOPE " + (grade.degrees > 0 ? "+" : "") + grade.degrees.toFixed(1) + "°  ·  "
          + (grade.percent > 0 ? "+" : "") + grade.percent.toFixed(1) + "%  ·  PATH "
          + EXO.measure.formatDistance(grade.pathM, state.units));
      }
    }
    el.textContent = lines.join("\n");
  }

  function loadMeasureExtra() {
    var token = ++measureToken;
    var jobs = [];
    measurePoints.forEach(function (point, index) {
      if (!point.elevKnown) {
        jobs.push(EXO.terrain.sample(point.lat, point.lon).then(function (elev) {
          return { index: index, elev: elev };
        }, function () {
          return { index: index, elev: null };
        }));
      }
      if (index < measurePoints.length - 1 && !point.declKnown) {
        jobs.push(need("print").then(function () { return EXO.print.magDecl(point.lat, point.lon); }).then(function (decl) {
          return { index: index, decl: decl };
        }, function () {
          return { index: index, decl: null };
        }));
      }
    });
    if (!jobs.length) return;
    Promise.all(jobs).then(function (rows) {
      if (token !== measureToken) return;
      rows.forEach(function (row) {
        var point = measurePoints[row.index];
        if (!point) return;
        if (Object.prototype.hasOwnProperty.call(row, "elev")) {
          point.elev = row.elev;
          point.elevKnown = true;
        }
        if (Object.prototype.hasOwnProperty.call(row, "decl")) {
          point.decl = row.decl;
          point.declKnown = true;
        }
      });
      paintMeasure();
    });
  }

  function syncMeasure() {
    if (profile && profile.label === "Route" && profile.sig !== EXO.measure.encodeRoute(measurePoints)) hideProfile("The route changed. Press PROFILE ROUTE to draw it again.");
    if (rcSig && rcSig !== "file" && rcSig !== EXO.measure.encodeRoute(measurePoints)) rcClear("The route changed. Press FIND CAMERAS to look again.");
    var src = map && map.getSource("measure");
    if (src) src.setData(measureFC());
    paintMeasure();
    if (map) writeHash();
    if (state.measure === "on" && measurePoints.length >= 2) loadMeasureExtra();
  }

  function placeMeasure(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -80 || lat > 84) {
      setStatus("Outside the measure grid");
      return;
    }
    if (measurePoints.length >= 24) {
      setStatus("24 point limit");
      return;
    }
    measurePoints.push({ lat: lat, lon: lon, elev: null, elevKnown: false, decl: null, declKnown: false });
    measureToken += 1;
    syncMeasure();
  }

  function clearRoute() {
    wxClear("Draw a route or open a file with a line, then get the NWS forecast along it. United States only.");
    rcClear("Draw a route or open a file with a line, then find the cameras along it.");
    measurePoints = [];
    measureToken += 1;
    syncMeasure();
    setStatus(state.measure === "on" ? "Route cleared" : "Measure off");
  }

  function downloadGpx() {
    if (measurePoints.length < 2) {
      setStatus("Click two points on the map");
      return;
    }
    var body = EXO.measure.gpx(measurePoints.map(function (point) {
      return {
        lat: point.lat,
        lon: point.lon,
        elev: point.elevKnown ? point.elev : null,
        name: mgrsText(point),
      };
    }));
    saveBytes(new TextEncoder().encode(body), "exopace-route.gpx", "application/gpx+xml");
    setStatus("Route GPX downloaded");
  }

  var trackLoad = null;
  var imported = null;

  /* Code that is not needed for the first paint loads on first use. Order matters where one chunk calls another. */
  var CHUNKS = {
    overlays: { file: "overlays.js?v=6", deps: [] },
    topo: { file: "topo.js?v=5", deps: [] },
    print: { file: "print.js?v=8", deps: ["topo"] },
    atak: { file: "atak.js?v=3", deps: [] },
    garmin: { file: "garmin.js?v=2", deps: ["atak"] },
    mbtiles: { file: "mbtiles.js?v=1", deps: ["print"] },
    areas: { file: "areas.js?v=1", deps: [] },
  };
  var chunkLoads = {};

  function need(name) {
    var chunk = CHUNKS[name];
    if (!chunk || EXO[name]) return Promise.resolve(EXO[name]);
    if (chunkLoads[name]) return chunkLoads[name];
    chunkLoads[name] = Promise.all(chunk.deps.map(need)).then(function () {
      return new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = chunk.file;
        s.onload = function () { if (EXO[name]) resolve(EXO[name]); else { delete chunkLoads[name]; reject(new Error("load " + name)); } };
        s.onerror = function () { delete chunkLoads[name]; reject(new Error("load " + name)); };
        document.head.appendChild(s);
      });
    });
    return chunkLoads[name];
  }

  var OVERLAY_KEYS = ["flood", "pad", "fire", "firehist", "mvum", "ham", "leaf"];

  /* Overlays are fetched only while one of their layers is on. */
  function syncOverlays() {
    if (EXO.overlays) { EXO.overlays.sync(map, state, setStatus); return; }
    if (!OVERLAY_KEYS.some(function (k) { return state.layers[k]; })) return;
    need("overlays").then(function () { EXO.overlays.sync(map, state, setStatus); }).catch(function () {
      setStatus("Layer code did not load. Check the connection and try again.");
    });
  }

  function scanYearOf(text) {
    if (!/^\d{4}$/.test(String(text == null ? "" : text))) return 0;
    var year = Number(text);
    return year < 1800 || year > 2099 ? 0 : year;
  }

  function needTracks() {
    if (EXO.tracks) return Promise.resolve(EXO.tracks);
    if (trackLoad) return trackLoad;
    trackLoad = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "tracks.js?v=1";
      s.onload = function () { if (EXO.tracks) resolve(EXO.tracks); else reject(new Error("load")); };
      s.onerror = function () { trackLoad = null; reject(new Error("load")); };
      document.head.appendChild(s);
    });
    return trackLoad;
  }

  async function downloadKml() {
    if (measurePoints.length < 2) {
      setStatus("Click two points on the map");
      return;
    }
    var tracks;
    try { tracks = await needTracks(); }
    catch (err) { setStatus("KML writer did not load · check the connection and try again"); return; }
    var body = tracks.routeKml(measurePoints.map(function (point) {
      return { lat: point.lat, lon: point.lon, elev: point.elevKnown ? point.elev : null, name: mgrsText(point) };
    }), "EXOpace route");
    saveBytes(new TextEncoder().encode(body), "exopace-route.kml", "application/vnd.google-earth.kml+xml");
    setStatus("Route KML downloaded");
  }

  function importNote(text) {
    var el = $("fm-import-note");
    if (el) el.textContent = text;
  }

  function paintImportButtons() {
    if ($("fm-import-zoom")) $("fm-import-zoom").hidden = !imported;
    if ($("fm-import-clear")) $("fm-import-clear").hidden = !imported;
    if ($("fm-profile-file")) $("fm-profile-file").hidden = !(imported && imported.summary && imported.summary.lines);
    if ($("fm-mark-file")) $("fm-mark-file").hidden = !imported;
    if (profile && profile.label !== "Route") hideProfile("Click two or more points, or open a file with a line, then draw its profile.");
  }

  function importSummaryText() {
    if (!imported) return "No file open. GPX, KML, KMZ, or GeoJSON from this device.";
    var s = imported.summary;
    var parts = [];
    if (s.lines) parts.push(s.lines + (s.lines === 1 ? " line" : " lines") + " (" + EXO.measure.formatDistance(s.lengthM, state.units) + ")");
    if (s.areas) parts.push(s.areas + (s.areas === 1 ? " area" : " areas"));
    if (s.points) parts.push(s.points + (s.points === 1 ? " point" : " points"));
    var when = imported.at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return imported.name + " · " + imported.type.toUpperCase() + " · " + parts.join(", ") + " · opened " + when + "."
      + (imported.truncated ? " Only the first part of this file is drawn." : "")
      + " It stays on this device until you close it or reload.";
  }

  function zoomToImport() {
    if (!imported || !imported.bounds || !map) return;
    var b = imported.bounds;
    if (b[0] === b[2] && b[1] === b[3]) {
      map.easeTo({ center: [b[0], b[1]], zoom: Math.max(map.getZoom(), 14), duration: 400 });
      return;
    }
    map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { duration: 400, padding: cameraPadding(), maxZoom: 16 });
  }

  function clearImport() {
    imported = null;
    var src = map && map.getSource("imported");
    if (src) src.setData(EXO.mapStyle.empty());
    importNote(importSummaryText());
    paintImportButtons();
    setStatus("File closed");
  }

  async function openFile(file) {
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      importNote(file.name + " is over 25 MB. Split it or simplify it, then open it again.");
      setStatus("File too large");
      return;
    }
    importNote("Reading " + file.name + "…");
    var tracks;
    try { tracks = await needTracks(); }
    catch (err) {
      importNote("The file reader did not load. Check the connection and try again.");
      setStatus("File reader did not load");
      return;
    }
    var result;
    try {
      var bytes = new Uint8Array(await file.arrayBuffer());
      result = await tracks.fromBytes(file.name, bytes);
    } catch (err) {
      importNote(file.name + ": " + (err && err.message ? err.message : "could not be read."));
      setStatus("File not opened");
      return;
    }
    imported = {
      name: String(file.name).slice(0, 80),
      type: /\.kmz$/i.test(file.name) ? "kmz" : result.type,
      fc: result.fc,
      summary: tracks.summary(result.fc),
      bounds: tracks.bounds(result.fc),
      truncated: result.truncated,
      at: new Date(),
    };
    var src = map && map.getSource("imported");
    if (src) src.setData(imported.fc);
    importNote(importSummaryText());
    paintImportButtons();
    setStatus("Opened " + imported.name);
    zoomToImport();
  }

  var profile = null;
  var profileToken = 0;

  function profileNote(text) {
    var el = $("fm-profile-note");
    if (el) el.textContent = text;
  }

  function hideProfile(text) {
    profile = null;
    profileToken += 1;
    if ($("fm-profile")) $("fm-profile").hidden = true;
    setProfileCursor(null);
    if (text) profileNote(text);
  }

  function setProfileCursor(sample) {
    var src = map && map.getSource && map.getSource("profile-cursor");
    if (!src) return;
    src.setData(sample ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [sample.lon, sample.lat] } }] } : EXO.mapStyle.empty());
  }

  function elevUnit(m) {
    var imperial = state.units === "imperial";
    return Math.round(imperial ? m * 3.280839895 : m).toLocaleString("en-US") + (imperial ? " FT" : " M");
  }

  function longestFileLine() {
    if (!imported) return null;
    var best = null;
    var bestLen = 0;
    imported.fc.features.forEach(function (f) {
      var g = f.geometry;
      var parts = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
      parts.forEach(function (c) {
        var len = EXO.measure.profileSamples(c, 2).length ? EXO.measure.profileSamples(c, 2)[1].d : 0;
        if (len > bestLen) { bestLen = len; best = { coords: c, name: f.properties.name || imported.name }; }
      });
    });
    return best;
  }

  function sampleZoom(samples) {
    if (samples.length < 2) return 14;
    var spacing = samples[1].d;
    var lat = samples[0].lat * Math.PI / 180;
    var z = Math.round(Math.log2(156543.03392 * Math.cos(lat) / Math.max(1, spacing)));
    return Math.max(8, Math.min(14, z));
  }

  /* 120 USGS 3DEP heights along a line; stats is null when the elevation tiles did not load. */
  async function readProfile(line) {
    var samples = EXO.measure.profileSamples(line, 120);
    if (samples.length < 2) return { samples: samples, stats: null };
    var z = sampleZoom(samples);
    var heights = await Promise.all(samples.map(function (p) {
      return EXO.terrain.sample(p.lat, p.lon, z).catch(function () { return null; });
    }));
    samples.forEach(function (p, i) { p.elev = heights[i]; });
    return { samples: samples, stats: EXO.measure.profileStats(samples, 3) };
  }

  async function drawProfile(line, label) {
    if (EXO.measure.profileSamples(line, 2).length < 2) {
      hideProfile("That line has no length to profile.");
      return;
    }
    var token = ++profileToken;
    profileNote("Reading 120 heights along " + label + "…");
    setStatus("Profile · reading USGS 3DEP 10 m heights…");
    var read = await readProfile(line);
    if (token !== profileToken) return;
    var samples = read.samples;
    var stats = read.stats;
    if (!stats) {
      hideProfile("Elevation tiles did not load, so there is no profile. Check the connection and try again.");
      setStatus("Profile unavailable · elevation tiles did not load");
      return;
    }
    profile = { samples: samples, stats: stats, label: label, sig: label === "Route" ? EXO.measure.encodeRoute(measurePoints) : "" };
    paintProfile();
    setStatus("Profile · " + label);
  }

  function paintProfile() {
    var fig = $("fm-profile");
    var svg = $("fm-profile-svg");
    if (!profile || !fig || !svg) return;
    var st = profile.stats;
    var W = 320, H = 132, L = 46, R = 8, T = 8, B = 22;
    var span = Math.max(10, st.max - st.min);
    var lo = st.min - span * 0.08;
    var hi = st.max + span * 0.08;
    var total = st.distanceM;
    function px(d) { return L + (W - L - R) * d / total; }
    function py(e) { return T + (H - T - B) * (1 - (e - lo) / (hi - lo)); }
    var known = profile.samples.filter(function (p) { return Number.isFinite(p.elev); });
    var line = known.map(function (p, i) { return (i ? "L" : "M") + px(p.d).toFixed(1) + " " + py(p.elev).toFixed(1); }).join(" ");
    var area = line + " L" + px(known[known.length - 1].d).toFixed(1) + " " + (H - B) + " L" + px(known[0].d).toFixed(1) + " " + (H - B) + " Z";
    var parts = [];
    [st.max, (st.max + st.min) / 2, st.min].forEach(function (e) {
      var y = py(e).toFixed(1);
      parts.push('<line class="pf-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/>');
      parts.push('<text class="pf-axis" x="' + (L - 4) + '" y="' + (Number(y) + 3) + '" text-anchor="end">' + elevUnit(e) + "</text>");
    });
    parts.push('<path class="pf-area" d="' + area + '"/>');
    parts.push('<path class="pf-line" d="' + line + '"/>');
    parts.push('<text class="pf-axis" x="' + L + '" y="' + (H - 6) + '">0</text>');
    parts.push('<text class="pf-axis" x="' + (W - R) + '" y="' + (H - 6) + '" text-anchor="end">' + EXO.measure.formatDistance(total, state.units) + "</text>");
    parts.push('<g id="fm-profile-hover" visibility="hidden"><line class="pf-hair" y1="' + T + '" y2="' + (H - B) + '"/><circle class="pf-dot" r="4"/><text class="pf-read" y="' + (T + 9) + '"></text></g>');
    svg.innerHTML = parts.join("");
    var missing = st.total - st.known;
    $("fm-profile-sum").textContent = profile.label + " · " + EXO.measure.formatDistance(total, state.units)
      + " · climb +" + elevUnit(st.gain) + " · descent −" + elevUnit(st.loss)
      + " · low " + elevUnit(st.min) + " · high " + elevUnit(st.max)
      + " · steepest " + Math.round(st.steepestPct) + "% over " + EXO.measure.formatDistance(st.steepWindowM, state.units)
      + (st.steepestPct >= 100 ? " (as steep as a cliff on that stretch; a trail would switchback)" : "")
      + (missing ? " · heights missing at " + missing + " of " + st.total + " samples" : "")
      + ". Heights: USGS 3DEP 10 m (AWS Terrain Tiles).";
    fig.hidden = false;
    profileNote("Move along the chart to see that spot on the map.");
  }

  function profileHover(ev) {
    if (!profile) return;
    var svg = $("fm-profile-svg");
    var g = $("fm-profile-hover");
    if (!svg || !g) return;
    var r = svg.getBoundingClientRect();
    var W = 320, L = 46, R = 8;
    var x = (ev.clientX - r.left) / r.width * W;
    var t = Math.max(0, Math.min(1, (x - L) / (W - L - R)));
    var want = t * profile.stats.distanceM;
    var best = null;
    profile.samples.forEach(function (p) {
      if (!Number.isFinite(p.elev)) return;
      if (!best || Math.abs(p.d - want) < Math.abs(best.d - want)) best = p;
    });
    if (!best) return;
    var st = profile.stats;
    var span = Math.max(10, st.max - st.min);
    var lo = st.min - span * 0.08;
    var hi = st.max + span * 0.08;
    var gx = L + (W - L - R) * best.d / st.distanceM;
    var gy = 8 + (132 - 8 - 22) * (1 - (best.elev - lo) / (hi - lo));
    var hair = g.querySelector("line");
    hair.setAttribute("x1", gx.toFixed(1));
    hair.setAttribute("x2", gx.toFixed(1));
    g.querySelector("circle").setAttribute("cx", gx.toFixed(1));
    g.querySelector("circle").setAttribute("cy", gy.toFixed(1));
    var label = g.querySelector("text");
    label.textContent = EXO.measure.formatDistance(best.d, state.units) + " · " + elevUnit(best.elev);
    label.setAttribute("x", (gx > W / 2 ? gx - 6 : gx + 6).toFixed(1));
    label.setAttribute("text-anchor", gx > W / 2 ? "end" : "start");
    g.setAttribute("visibility", "visible");
    setProfileCursor(best);
  }

  function profileRoute() {
    if (measurePoints.length < 2) {
      profileNote("Turn MEASURE on and click two or more points first.");
      setStatus("Click two points on the map");
      return;
    }
    drawProfile(EXO.measure.routeLine(measurePoints), "Route");
  }

  /* WEATHER ALONG ROUTE: NWS hourly forecast at the start, middle and end (maps/routewx.js, loaded on first use). */
  var wxLoad = null;
  var wxToken = 0;
  function needWx() {
    if (EXO.routewx) return Promise.resolve(EXO.routewx);
    if (wxLoad) return wxLoad;
    wxLoad = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "routewx.js?v=2";
      s.onload = function () { if (EXO.routewx) resolve(EXO.routewx); else reject(new Error("load")); };
      s.onerror = function () { wxLoad = null; reject(new Error("load")); };
      document.head.appendChild(s);
    });
    return wxLoad;
  }
  function wxNote(text) {
    var el = $("fm-wx-note");
    if (el) el.textContent = text;
  }
  function wxClear(text) {
    wxToken += 1;
    var list = $("fm-wx-list");
    if (list) { list.hidden = true; list.textContent = ""; }
    if (text) wxNote(text);
  }
  function wxTime(iso) {
    var t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    return new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  }
  async function routeForecast() {
    var line = null, label = "route";
    if (measurePoints.length >= 2) line = EXO.measure.routeLine(measurePoints);
    else {
      var best = typeof longestFileLine === "function" ? longestFileLine() : null;
      if (best) { line = best.coords || best; label = "file line"; }
    }
    var spots = line ? EXO.measure.profileSamples(line, 3) : [];
    if (spots.length < 3) {
      wxClear("Turn MEASURE on and click two or more points, or open a file with a line, then try ROUTE FORECAST.");
      return;
    }
    var token = ++wxToken;
    var list = $("fm-wx-list");
    if (list) { list.hidden = true; list.textContent = ""; }
    wxNote("Asking the National Weather Service for the " + label + " forecast…");
    var wx;
    try { wx = await needWx(); } catch (e) { if (token === wxToken) wxNote("The forecast code did not load. Check the connection and try again."); return; }
    var names = ["Start", "Middle", "End"];
    var results = await Promise.all(spots.map(function (p) {
      return wx.forecastAt(p.lat, p.lon).catch(function () { return { kind: "down", status: 0 }; });
    }));
    if (token !== wxToken || !list) return;
    var good = 0, outside = 0;
    results.forEach(function (r, i) {
      var li = document.createElement("li");
      var head = document.createElement("strong");
      head.textContent = names[i] + (r.place ? " · near " + r.place : "");
      li.appendChild(head);
      var body = document.createElement("span");
      if (r.kind === "ok") {
        good += 1;
        body.textContent = "Next " + r.sum.hours + " h: " + wx.format(r.sum, state.units) + ".";
        li.appendChild(body);
        var meta = document.createElement("span");
        meta.className = "fm-wx__meta";
        meta.textContent = r.updated ? "NWS updated " + wxTime(r.updated) + ". " : "";
        var a = document.createElement("a");
        a.href = r.link; a.target = "_blank"; a.rel = "noopener";
        a.textContent = "Full forecast for this spot";
        meta.appendChild(a);
        li.appendChild(meta);
      } else if (r.kind === "outside") {
        outside += 1;
        body.textContent = "No NWS forecast here. The National Weather Service covers the United States only.";
        li.appendChild(body);
      } else {
        body.textContent = "NWS did not answer" + (r.status ? " (" + r.status + ")" : "") + ". Try ROUTE FORECAST again in a minute.";
        li.appendChild(body);
      }
      list.appendChild(li);
    });
    list.hidden = false;
    if (good === 3) wxNote("NWS hourly forecast, next 12 hours, at three spots on the " + label + ".");
    else if (outside === 3) wxNote("This " + label + " is outside the United States, so NWS has no forecast for it.");
    else if (!good) wxNote("No forecast came back. The list says why for each spot.");
    else wxNote("Forecast for " + good + " of 3 spots. The list says why for the others.");
    setStatus("Route forecast · National Weather Service");
  }

  /* CAMERAS ALONG ROUTE: catalogue cameras near the route or file line (maps/routecams.js, loaded on first use). */
  var rcLoad = null;
  var rcToken = 0;
  var rcSig = null;
  function needRc() {
    if (EXO.routecams) return Promise.resolve(EXO.routecams);
    if (rcLoad) return rcLoad;
    rcLoad = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "routecams.js?v=1";
      s.onload = function () { if (EXO.routecams) resolve(EXO.routecams); else reject(new Error("load")); };
      s.onerror = function () { rcLoad = null; reject(new Error("load")); };
      document.head.appendChild(s);
    });
    return rcLoad;
  }
  function rcNote(text) {
    var el = $("fm-rc-note");
    if (el) el.textContent = text;
  }
  function rcDots(cams) {
    var src = map && map.getSource("routecams");
    if (!src) return;
    src.setData({ type: "FeatureCollection", features: (cams || []).map(function (c) {
      return { type: "Feature", geometry: { type: "Point", coordinates: [c.lon, c.lat] }, properties: { id: c.id, name: c.name } };
    }) });
  }
  function rcClear(text) {
    rcToken += 1;
    rcSig = null;
    var list = $("fm-rc-list");
    if (list) { list.hidden = true; list.textContent = ""; }
    rcDots([]);
    if (text) rcNote(text);
  }
  function rcDist(km) {
    function n(v) { return v >= 10 || Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1); }
    if (state.units === "imperial") return n(km * 0.621371) + " mi";
    return n(km) + " km";
  }
  async function routeCams() {
    var line = null, label = "route";
    if (measurePoints.length >= 2) line = EXO.measure.routeLine(measurePoints);
    else {
      var best = longestFileLine();
      if (best) { line = best.coords || best; label = "file line"; }
    }
    if (!line || line.length < 2) {
      rcClear("Turn MEASURE on and click two or more points, or open a file with a line, then press FIND CAMERAS.");
      return;
    }
    var buf = Number(($("fm-rc-buf") || {}).value) || 3;
    var token = ++rcToken;
    var list = $("fm-rc-list");
    if (list) { list.hidden = true; list.textContent = ""; }
    rcDots([]);
    rcNote("Looking for cameras within " + rcDist(buf) + " of the " + label + "…");
    var rc;
    try { rc = await needRc(); } catch (e) { if (token === rcToken) rcNote("The camera search did not load. Check the connection and try again."); return; }
    var res;
    try { res = await rc.find(line, buf, function (url) { return fetch(url, { credentials: "omit" }); }); }
    catch (e) { if (token === rcToken) rcNote("The camera list did not answer. Try FIND CAMERAS again in a minute."); return; }
    if (token !== rcToken || !list) return;
    rcSig = label === "route" ? EXO.measure.encodeRoute(measurePoints) : "file";
    var when = new Date(res.fetched).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
    if (res.failed === res.asked) { rcNote("The camera list did not answer. Try FIND CAMERAS again in a minute."); return; }
    var shown = res.cams.slice(0, 60);
    shown.forEach(function (c) {
      var li = document.createElement("li");
      var box = document.createElement("div");
      var head = document.createElement("strong");
      head.textContent = c.name;
      box.appendChild(head);
      var body = document.createElement("span");
      body.textContent = rcDist(c.alongKm) + " along · " + rcDist(c.offKm) + " off the " + label + (c.place ? " · " + c.place : "");
      box.appendChild(body);
      var meta = document.createElement("span");
      meta.className = "fm-wx__meta";
      meta.textContent = (c.feed === "live" ? "Live video" : "Still picture" + (c.refresh ? ", new about every " + (c.refresh >= 120 ? Math.round(c.refresh / 60) + " min" : c.refresh + " s") : "")) + (c.source ? " · " + c.source : "") + " · " + rc.healthText(c.health) + ". ";
      var a = document.createElement("a");
      a.href = "/cameras/#cam=" + encodeURIComponent(c.id) + "&at=" + c.lat.toFixed(4) + "," + c.lon.toFixed(4);
      a.target = "_blank"; a.rel = "noopener";
      a.textContent = "Open on Cameras";
      meta.appendChild(a);
      box.appendChild(meta);
      li.appendChild(box);
      var show = document.createElement("button");
      show.type = "button";
      show.className = "fm-btn";
      show.textContent = "SHOW";
      show.setAttribute("aria-label", "Show " + c.name + " on the map");
      show.onclick = function () { if (map) map.flyTo({ center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 14) }); setStatus(c.name); };
      li.appendChild(show);
      list.appendChild(li);
    });
    list.hidden = !shown.length;
    rcDots(shown);
    var parts = [];
    if (!res.cams.length) parts.push("No cameras in the catalogue within " + rcDist(buf) + " of the " + label + "." + (buf < 10 ? " Try a wider distance." : ""));
    else parts.push(res.cams.length + (res.cams.length === 1 ? " camera" : " cameras") + " within " + rcDist(buf) + " of the " + label + (res.cams.length > shown.length ? "; the first " + shown.length + " from the start are listed. Pick a smaller distance to narrow it." : ", from the start."));
    if (res.cut) parts.push("Checked the first " + rcDist(res.coveredKm) + " of " + rcDist(res.totalKm) + ".");
    if (res.failed) parts.push(res.failed + " of " + res.asked + " parts of the " + label + " did not answer, so some cameras may be missing.");
    parts.push("Catalogue list fetched " + when + ".");
    rcNote(parts.join(" "));
    setStatus("Cameras along " + label + " · EXOpace Cams");
  }

  function profileFile() {
    var best = longestFileLine();
    if (!best) {
      profileNote("The open file has no line to profile.");
      return;
    }
    drawProfile(best.coords, String(best.name).slice(0, 60));
  }

  var marksLoad = null;
  var savedItems = [];
  var markPick = false;
  var clearArmed = null;

  function needMarks() {
    if (EXO.marks) return Promise.resolve(EXO.marks);
    if (marksLoad) return marksLoad;
    marksLoad = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "marks.js?v=1";
      s.onload = function () { if (EXO.marks) resolve(EXO.marks); else reject(new Error("load")); };
      s.onerror = function () { marksLoad = null; reject(new Error("load")); };
      document.head.appendChild(s);
    });
    return marksLoad;
  }

  function markNote(text) {
    var el = $("fm-mark-note");
    if (el) el.textContent = text;
  }

  function markName(fallback) {
    var input = $("fm-mark-name");
    var name = input ? input.value.trim() : "";
    if (input) input.value = "";
    return name || fallback;
  }

  function lineLengthM(coords) {
    var s = EXO.measure.profileSamples(coords, 2);
    return s.length ? s[1].d : 0;
  }

  function areaText(m2) {
    if (state.units === "imperial") {
      var acres = m2 / 4046.8564224;
      return acres >= 640 ? (acres / 640).toFixed(2) + " SQ MI" : acres.toFixed(acres >= 10 ? 0 : 1) + " ACRES";
    }
    return m2 >= 1e6 ? (m2 / 1e6).toFixed(2) + " KM²" : (m2 / 10000).toFixed(m2 >= 1e5 ? 0 : 1) + " HA";
  }

  function itemSize(item) {
    var g = item.geometry;
    if (item.kind === "area") {
      var polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
      return areaText(polys.reduce(function (a, p) { return a + EXO.marks.polygonArea(p); }, 0));
    }
    if (item.kind === "line") {
      var parts = g.type === "LineString" ? [g.coordinates] : g.coordinates;
      return EXO.measure.formatDistance(parts.reduce(function (a, c) { return a + lineLengthM(c); }, 0), state.units);
    }
    var c = g.type === "Point" ? g.coordinates : g.coordinates[0];
    return mgrsText({ lat: c[1], lon: c[0] }) || (c[1].toFixed(5) + ", " + c[0].toFixed(5));
  }

  function paintMarks() {
    var src = map && map.getSource && map.getSource("saved");
    if (src && EXO.marks) src.setData(EXO.marks.collection(savedItems));
    var list = $("fm-mark-list");
    var exp = $("fm-mark-export");
    if (exp) exp.hidden = !savedItems.length;
    if (!list) return;
    list.hidden = !savedItems.length;
    list.textContent = "";
    savedItems.slice(-50).reverse().forEach(function (item) {
      var li = document.createElement("li");
      var dot = document.createElement("i");
      dot.setAttribute("aria-hidden", "true");
      var text = document.createElement("span");
      text.textContent = item.name + " · " + item.kind.toUpperCase() + " · " + itemSize(item);
      var zoom = document.createElement("button");
      zoom.type = "button";
      zoom.className = "fm-btn";
      zoom.textContent = "ZOOM";
      zoom.setAttribute("aria-label", "Zoom to " + item.name);
      zoom.onclick = function () { zoomToGeometry(item.geometry); };
      var del = document.createElement("button");
      del.type = "button";
      del.className = "fm-btn";
      del.textContent = "DELETE";
      del.setAttribute("aria-label", "Delete " + item.name);
      del.onclick = function () { deleteMark(item); };
      li.appendChild(dot);
      li.appendChild(text);
      li.appendChild(zoom);
      li.appendChild(del);
      list.appendChild(li);
    });
    var count = savedItems.length;
    var where = EXO.marks && EXO.marks.persistent === false
      ? " This browser blocked storage, so they last only until you reload."
      : " They stay in this browser after a reload.";
    markNote(count
      ? count + (count === 1 ? " item" : " items") + " saved on this device." + (count > 50 ? " The newest 50 are listed." : "") + where
      : "Nothing saved on this device yet." + (EXO.marks && EXO.marks.persistent === false ? " This browser blocked storage, so saves last only until you reload." : ""));
  }

  function zoomToGeometry(g) {
    if (!map || !g) return;
    if (g.type === "Point") {
      map.easeTo({ center: g.coordinates.slice(0, 2), zoom: Math.max(map.getZoom(), 14), duration: 400 });
      return;
    }
    var b = EXO.tracks ? EXO.tracks.bounds({ features: [{ geometry: g }] }) : null;
    if (!b) {
      var lons = [], lats = [];
      (function walk(c) { if (typeof c[0] === "number") { lons.push(c[0]); lats.push(c[1]); } else c.forEach(walk); })(g.coordinates);
      b = [Math.min.apply(null, lons), Math.min.apply(null, lats), Math.max.apply(null, lons), Math.max.apply(null, lats)];
    }
    map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { duration: 400, padding: cameraPadding(), maxZoom: 16 });
  }

  async function loadMarks() {
    try {
      var m = await needMarks();
      savedItems = await m.all();
      paintMarks();
    } catch (err) {
      markNote("Saved items did not load. Check the connection and reload.");
    }
  }

  async function saveItems(items, what) {
    var m;
    try { m = await needMarks(); }
    catch (err) { markNote("The save code did not load. Check the connection and try again."); return; }
    items = items.filter(Boolean);
    if (!items.length) { markNote("There was nothing to save."); return; }
    try {
      await m.add(items);
      savedItems = await m.all();
      paintMarks();
      setStatus("Saved " + what);
    } catch (err) {
      markNote(err && err.message === "limit" ? "That would pass the 500-item limit. Delete some saved items first." : "That save did not work. This browser may be out of storage.");
      setStatus("Not saved");
    }
  }

  function setMarkPick(on) {
    markPick = on;
    var btn = $("fm-mark-point");
    if (btn) {
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.textContent = on ? "TAP THE MAP…" : "ADD POINT";
    }
    if (map && map.getCanvas()) map.getCanvas().style.cursor = on || state.measure === "on" ? "crosshair" : "";
    if (on) {
      markNote("Tap the map where the point goes. Press the button again to cancel.");
      setStatus("Tap the map to place the point");
    } else {
      paintMarks();
    }
  }

  async function placeMark(lat, lon) {
    setMarkPick(false);
    var m;
    try { m = await needMarks(); } catch (err) { markNote("The save code did not load. Check the connection and try again."); return; }
    var name = markName("Point " + (savedItems.filter(function (i) { return i.kind === "point"; }).length + 1));
    var elev = null;
    try { elev = await EXO.terrain.sample(lat, lon); } catch (err) {}
    var coords = Number.isFinite(elev) ? [lon, lat, Math.round(elev * 10) / 10] : [lon, lat];
    await saveItems([m.make(name, { type: "Point", coordinates: coords })], name);
  }

  async function saveRouteAs(kind) {
    var need = kind === "area" ? 3 : 2;
    if (measurePoints.length < need) {
      markNote(kind === "area" ? "Turn MEASURE on and click three or more points, then save the area." : "Turn MEASURE on and click two or more points, then save the line.");
      setStatus(kind === "area" ? "Click three points on the map" : "Click two points on the map");
      return;
    }
    var m;
    try { m = await needMarks(); } catch (err) { markNote("The save code did not load. Check the connection and try again."); return; }
    var pts = measurePoints.map(function (p) { return p.elevKnown && Number.isFinite(p.elev) ? [p.lon, p.lat, p.elev] : [p.lon, p.lat]; });
    var item;
    if (kind === "area") {
      var ring = m.closeRing(pts);
      item = ring && m.make(markName("Area " + (savedItems.filter(function (i) { return i.kind === "area"; }).length + 1)), { type: "Polygon", coordinates: [ring] });
    } else {
      item = m.make(markName("Route " + (savedItems.filter(function (i) { return i.kind === "line"; }).length + 1)), { type: "LineString", coordinates: pts });
    }
    await saveItems([item], item ? item.name : "");
  }

  async function saveOpenFile() {
    if (!imported) return;
    var m;
    try { m = await needMarks(); } catch (err) { markNote("The save code did not load. Check the connection and try again."); return; }
    var items = imported.fc.features.map(function (f) { return m.make(f.properties.name || imported.name, f.geometry); });
    await saveItems(items, imported.name);
  }

  async function deleteMark(item) {
    try {
      var m = await needMarks();
      await m.remove(item.id);
      savedItems = await m.all();
      paintMarks();
      setStatus("Deleted " + item.name);
    } catch (err) {
      markNote("That delete did not work. Reload and try again.");
    }
  }

  async function clearMarks() {
    var btn = $("fm-mark-clear");
    if (!clearArmed) {
      btn.textContent = "CONFIRM DELETE ALL";
      markNote("Press CONFIRM DELETE ALL to remove every saved item from this device.");
      clearArmed = setTimeout(function () { clearArmed = null; btn.textContent = "DELETE ALL"; paintMarks(); }, 5000);
      return;
    }
    clearTimeout(clearArmed);
    clearArmed = null;
    btn.textContent = "DELETE ALL";
    try {
      var m = await needMarks();
      await m.clear();
      savedItems = [];
      paintMarks();
      setStatus("Saved items deleted");
    } catch (err) {
      markNote("That delete did not work. Reload and try again.");
    }
  }

  async function exportMarks(kind) {
    if (!savedItems.length) return;
    var tracks;
    try { tracks = await needTracks(); } catch (err) { markNote("The file writer did not load. Check the connection and try again."); return; }
    var fc = EXO.marks.collection(savedItems);
    if (kind === "gpx") saveBytes(new TextEncoder().encode(tracks.featuresGpx(fc)), "exopace-saved.gpx", "application/gpx+xml");
    else saveBytes(new TextEncoder().encode(tracks.featuresKml(fc, "EXOpace saved")), "exopace-saved.kml", "application/vnd.google-earth.kml+xml");
    setStatus("Saved items " + kind.toUpperCase() + " downloaded");
  }

  function addSheet(lat, lon, quiet) {
    if (state.sheets.length >= 24) {
      setStatus("24 page limit");
      return;
    }
    if (!quiet) remember();
    var sheet;
    try {
      sheet = state.series === "letter"
        ? EXO.sheets.at(lat, lon, state.scale, state.orient)
        : EXO.sheets.quadAt(lat, lon, state.series);
    }
    catch (err) { setStatus("Outside the sheet grid"); return; }
    if (state.sheets.some(function (s) { return s.id === sheet.id; })) {
      state.active = sheet.id;
    } else {
      state.sheets.push(sheet);
      state.active = sheet.id;
    }
    syncSheets();
  }

  function removeSheet(id) {
    remember();
    state.sheets = state.sheets.filter(function (s) { return s.id !== id; });
    if (state.active === id) state.active = state.sheets.length ? state.sheets[state.sheets.length - 1].id : null;
    syncSheets();
  }

  function activeSheet() {
    for (var i = 0; i < state.sheets.length; i++) {
      if (state.sheets[i].id === state.active) return state.sheets[i];
    }
    return null;
  }

  function replaceActive(next) {
    state.sheets = state.sheets.map(function (s) { return s.id === state.active ? next : s; });
    state.active = next.id;
    syncSheets();
  }

  function gridSpacing(zoom) {
    if (zoom < 6) return 100000;
    if (zoom < 9) return 10000;
    if (zoom < 12) return 5000;
    return 1000;
  }

  function syncGrid() {
    var src = map.getSource("grid");
    if (!src || !state.layers.grid) {
      if (src) src.setData(EXO.mapStyle.empty());
      return;
    }
    var b = map.getBounds();
    var z = map.getZoom();
    var step = gridSpacing(z);
    var features = [];
    var zones = {};
    try { zones[EXO.mgrs.utm(b.getCenter().lat, b.getCenter().lng).zone] = true; } catch (err) { return; }
    [b.getWest(), b.getEast()].forEach(function (lon) {
      try { zones[EXO.mgrs.utm(b.getCenter().lat, lon).zone] = true; } catch (err) {}
    });
    Object.keys(zones).forEach(function (zoneStr) {
      var zone = Number(zoneStr);
      var corners = [
        [b.getWest(), b.getSouth()], [b.getEast(), b.getSouth()],
        [b.getWest(), b.getNorth()], [b.getEast(), b.getNorth()],
      ];
      var es = [];
      var ns = [];
      corners.forEach(function (ll) {
        try {
          var u = EXO.mgrs.utm(ll[1], ll[0], zone);
          es.push(u.easting);
          ns.push(u.northing);
        } catch (err) {}
      });
      if (!es.length) return;
      var e0 = Math.floor(Math.min.apply(null, es) / step) * step;
      var e1 = Math.ceil(Math.max.apply(null, es) / step) * step;
      var n0 = Math.floor(Math.min.apply(null, ns) / step) * step;
      var n1 = Math.ceil(Math.max.apply(null, ns) / step) * step;
      var hemi = b.getCenter().lat < 0 ? "S" : "N";
      function line(coords, major) {
        features.push({ type: "Feature", properties: { major: major ? 1 : 0 }, geometry: { type: "LineString", coordinates: coords } });
      }
      for (var e = e0; e <= e1 && features.length < 400; e += step) {
        var coords = [];
        for (var n = n0; n <= n1; n += Math.max(step, (n1 - n0) / 8)) {
          var ll = EXO.mgrs.utmInverse(zone, hemi, e, n);
          coords.push([ll.lon, ll.lat]);
        }
        line(coords, e % (step * 10) === 0);
      }
      for (var n2 = n0; n2 <= n1 && features.length < 800; n2 += step) {
        var coords2 = [];
        for (var e2 = e0; e2 <= e1; e2 += Math.max(step, (e1 - e0) / 8)) {
          var ll2 = EXO.mgrs.utmInverse(zone, hemi, e2, n2);
          coords2.push([ll2.lon, ll2.lat]);
        }
        line(coords2, n2 % (step * 10) === 0);
      }
    });
    src.setData({ type: "FeatureCollection", features: features });
  }

  function graticuleStep(zoom) {
    if (zoom < 4) return 10;
    if (zoom < 6) return 5;
    if (zoom < 8) return 1;
    if (zoom < 10) return 0.5;
    if (zoom < 12) return 0.1;
    return 0.05;
  }

  function syncGraticule() {
    var src = map.getSource("graticule");
    if (!src) return;
    if (state.secondary !== "latlon") {
      src.setData(EXO.mapStyle.empty());
      return;
    }
    var b = map.getBounds();
    var step = graticuleStep(map.getZoom());
    var west = Math.max(-180, Math.floor(b.getWest() / step) * step);
    var east = Math.min(180, Math.ceil(b.getEast() / step) * step);
    var south = Math.max(-80, Math.floor(b.getSouth() / step) * step);
    var north = Math.min(84, Math.ceil(b.getNorth() / step) * step);
    var features = [];
    for (var lon = west; lon <= east && features.length < 400; lon += step) {
      features.push({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: [[lon, south], [lon, north]] },
      });
    }
    for (var lat = south; lat <= north && features.length < 800; lat += step) {
      features.push({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: [[west, lat], [east, lat]] },
      });
    }
    src.setData({ type: "FeatureCollection", features: features });
  }

  function writeHash() {
    if (!map) return;
    var c = map.getCenter();
    var q = new URLSearchParams();
    q.set("lat", c.lat.toFixed(5));
    q.set("lon", c.lng.toFixed(5));
    q.set("z", map.getZoom().toFixed(2));
    q.set("series", state.series);
    q.set("scale", String(state.scale));
    q.set("orient", state.orient);
    if (state.sheets.length) {
      q.set("sheets", state.sheets.map(function (s) { return EXO.sheets.encodeSheet(s); }).join(","));
    }
    var route = EXO.measure.encodeRoute(measurePoints);
    if (route) q.set("route", route);
    var scan = scanYearOf(scanFrame && scanFrame.year ? scanFrame.year : scanYear);
    scan = scan ? String(scan) : "";
    if (scan) q.set("scan", scan);
    history.replaceState(null, "", "#" + q.toString());
  }

  function readHash() {
    var q = new URLSearchParams(location.hash.replace(/^#/, ""));
    var series = q.get("series");
    if (series && EXO.sheets.seriesSpec(series)) state.series = series;
    var scale = Number(q.get("scale"));
    if (state.series === "letter" && EXO.sheets.scales.indexOf(scale) >= 0) state.scale = scale;
    if (state.series !== "letter") state.scale = EXO.sheets.seriesScale(state.series);
    if (q.get("orient") === "landscape" || q.get("orient") === "portrait") state.orient = q.get("orient");
    var raw = q.get("sheets");
    if (raw) {
      state.sheets = raw.split(",").map(function (part) {
        try { return EXO.sheets.decodeSheet(part, state.scale, state.orient); }
        catch (err) { return null; }
      }).filter(Boolean);
      if (state.sheets.length) state.active = state.sheets[state.sheets.length - 1].id;
    }
    scanYear = scanYearOf(q.get("scan"));
    var decoded = EXO.measure.decodeRoute(q.get("route"));
    if (decoded.length) {
      measurePoints = decoded.map(function (point) {
        return { lat: point.lat, lon: point.lon, elev: null, elevKnown: false, decl: null, declKnown: false };
      });
      state.measure = "on";
    }
    return EXO.sheets.viewFromHash(location.hash);
  }

  function paintChips() {
    document.querySelectorAll("[data-key]").forEach(function (group) {
      var key = group.getAttribute("data-key");
      var value = key.indexOf("layer-") === 0 ? String(state.layers[key.slice(6)]) : String(state[key]);
      if (key === "scale" && state.series !== "letter") value = "";
      var note = $("fm-series-note");
      if (note) note.textContent = EXO.sheets.seriesNote(state.series);
      group.querySelectorAll("button").forEach(function (btn) {
        btn.setAttribute("aria-pressed", btn.getAttribute("data-value") === value ? "true" : "false");
      });
    });
  }

  var slopeTiles = { ok: 0, miss: 0 };
  var slopeTimer = null;

  function noteSlopeTile(ok) {
    if (ok) slopeTiles.ok += 1;
    else slopeTiles.miss += 1;
    clearTimeout(slopeTimer);
    slopeTimer = setTimeout(paintSlopeStatus, 400);
  }

  function paintSlopeStatus() {
    var key = $("fm-slope-key");
    if (key) key.hidden = !state.layers.slope;
    if (!state.layers.slope || !map) return;
    if (map.getZoom() < 12) {
      setStatus("SLOPE — ZOOM IN · shows at zoom 12 and closer");
      return;
    }
    if (slopeTiles.miss && !slopeTiles.ok) setStatus("SLOPE UNAVAILABLE · elevation tiles did not load");
    else if (slopeTiles.miss) setStatus("SLOPE PARTIAL · some elevation tiles did not load");
    else setStatus("SLOPE · USGS 3DEP 10 m, drawn on this device");
  }

  var hillMode = null;
  function syncHillTiles() {
    var mode = state.hill === "multi" ? "multi" : state.hill === "sharp" ? "sharp" : "soft";
    if (mode === hillMode) return;
    hillMode = mode;
    var src = map && map.getSource && map.getSource("hill-local");
    if (src && typeof src.setTiles === "function") src.setTiles(["hill://{z}/{x}/{y}?" + mode]);
  }

  function applyStyle() {
    EXO.hill = state.hill;
    if (map && map.getSource && map.getSource("hill-local")) syncHillTiles();
    if (contoursFailed) state.contours = "off";
    EXO.contours = state.contours;
    EXO.mapStyle.apply(map, state);
    paintChips();
    checkUsgsBase();
  }

  /* USGS base health: the retired USGS imagery+topo service failed silently (blank map).
     When USGS is the base, probe one tile and say so in the status line if it does not answer with an image. */
  var usgsProbe = { state: "idle", at: 0 };
  function usgsTileUrl() {
    try {
      var src = map.getStyle().sources.usgs;
      var t = src && src.tiles && src.tiles[0];
      return t ? t.replace("{z}", "8").replace("{y}", "105").replace("{x}", "60") : null;
    } catch (e) { return null; }
  }
  function checkUsgsBase(force) {
    if (!map || state.base !== "usgs") return;
    var now = Date.now();
    if (!force && usgsProbe.state !== "idle" && now - usgsProbe.at < 60000) {
      if (usgsProbe.state === "down") setStatus("USGS BASE UNAVAILABLE · USGS Topo tiles did not load");
      else if (usgsProbe.state === "ok") setStatus("USGS TOPO · USGS The National Map");
      return;
    }
    var url = usgsTileUrl();
    if (!url || typeof fetch !== "function") return;
    usgsProbe.at = now;
    usgsProbe.state = "checking";
    fetch(url, { mode: "cors" }).then(function (r) {
      var ct = String(r.headers.get("content-type") || "");
      return r.ok && /^image\//i.test(ct);
    }).catch(function () { return false; }).then(function (ok) {
      usgsProbe.state = ok ? "ok" : "down";
      if (state.base !== "usgs") return;
      setStatus(ok ? "USGS TOPO · USGS The National Map" : "USGS BASE UNAVAILABLE · USGS Topo tiles did not load");
    });
  }

  function zoomToScale() {
    var lat = map.getCenter().lat * Math.PI / 180;
    var mpp = 0.264583 * state.scale / 1000;
    var z = Math.log2(156543.03392 * Math.cos(lat) / mpp);
    map.easeTo({ zoom: z, duration: 300 });
  }

  function hitSheet(point) {
    if (!map.getLayer("sheets-fill")) return null;
    var hits = map.queryRenderedFeatures(point, { layers: ["sheets-fill"] });
    return hits.length ? hits[0].properties.id : null;
  }

  function fillBounds(b) {
    remember();
    if (state.series !== "letter") {
      var spec = EXO.sheets.seriesSpec(state.series);
      var lat = b.getSouth();
      var guard = 0;
      while (lat < b.getNorth() && guard < 80) {
        var lon = b.getWest();
        var nextLat = null;
        var inner = 0;
        while (lon < b.getEast() && inner < 30 && guard < 80) {
          inner += 1;
          guard += 1;
          if (state.sheets.length >= 24) {
            setStatus("24 page limit");
            syncSheets();
            return;
          }
          var quad;
          try { quad = EXO.sheets.quadAt(lat, lon, state.series); }
          catch (err) { break; }
          addSheet(quad.mid.lat, quad.mid.lon, true);
          if (nextLat == null) nextLat = quad.north;
          lon = quad.east + 1e-8;
        }
        lat = nextLat == null ? lat + spec.dLat : nextLat + 1e-8;
      }
      setStatus("Quadrangles filled");
      return;
    }
    var ground = EXO.sheets.size(state.scale, state.orient);
    var mid = (b.getSouth() + b.getNorth()) / 2;
    var dLat = ground.hM / 111320 * 0.85;
    var dLon = ground.wM / (111320 * Math.cos(mid * Math.PI / 180)) * 0.85;
    if (!isFinite(dLat) || dLat <= 0) return;
    for (var lat = b.getSouth(); lat < b.getNorth(); lat += dLat) {
      for (var lon = b.getWest(); lon < b.getEast(); lon += dLon) {
        if (state.sheets.length >= 24) {
          setStatus("24 page limit");
          syncSheets();
          return;
        }
        addSheet(lat, lon, true);
      }
    }
    setStatus("Pages filled");
  }

  function fillView() {
    fillBounds(map.getBounds());
  }

  async function jpegOf(canvas) {
    var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.82); });
    return new Uint8Array(await blob.arrayBuffer());
  }

  function saveBytes(bytes, name, type) {
    var blob = new Blob([bytes], { type: type });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }

  async function shareOrSave(bytes, name, type) {
    var file = new File([bytes], name, { type: type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return "shared";
      } catch (err) {
        if (err && err.name === "AbortError") return "cancel";
      }
    }
    saveBytes(bytes, name, type);
    return "saved";
  }

  async function captureStyle(sheet) {
    var paper = EXO.sheets.paper(sheet.scale, sheet.orient);
    var div = document.createElement("div");
    div.className = "fm-print-map";
    div.style.width = paper.neatWpx + "px";
    div.style.height = paper.neatHpx + "px";
    document.body.appendChild(div);
    var shot = new maplibregl.Map({
      container: div,
      style: EXO.mapStyle.build(),
      interactive: false,
      fadeDuration: 0,
      attributionControl: false,
      preserveDrawingBuffer: true,
      pixelRatio: 1,
    });
    try {
      await new Promise(function (resolve, reject) {
        var timer = setTimeout(function () { reject(new Error("sheet timeout")); }, 12000);
        shot.on("load", function () { clearTimeout(timer); resolve(); });
        shot.on("error", function () {});
      });
      EXO.mapStyle.apply(shot, state);
      if (shot.getLayer("grid-line")) shot.setLayoutProperty("grid-line", "visibility", "none");
      if (shot.getLayer("sheets-fill")) shot.setLayoutProperty("sheets-fill", "visibility", "none");
      if (shot.getLayer("sheets-line")) shot.setLayoutProperty("sheets-line", "visibility", "none");
      var mpp = sheet.wM / paper.neatWpx;
      var z = Math.log2(156543.03392 * Math.cos(sheet.mid.lat * Math.PI / 180) / mpp);
      shot.jumpTo({ center: [sheet.mid.lon, sheet.mid.lat], zoom: z, bearing: 0, pitch: 0 });
      await new Promise(function (resolve) {
        var timer = setTimeout(resolve, 8000);
        shot.once("idle", function () { setTimeout(function () { clearTimeout(timer); resolve(); }, 400); });
      });
      var src = shot.getCanvas();
      var copy = document.createElement("canvas");
      copy.width = src.width;
      copy.height = src.height;
      copy.getContext("2d").drawImage(src, 0, 0);
      return copy;
    } finally {
      shot.remove();
      div.remove();
    }
  }

  function pagesForExport() {
    var sheets = state.sheets.slice();
    if (!sheets.length) {
      var c = map.getCenter();
      try {
        sheets = [state.series === "letter"
          ? EXO.sheets.at(c.lat, c.lng, state.scale, state.orient)
          : EXO.sheets.quadAt(c.lat, c.lng, state.series)];
      } catch (err) {
        setStatus("Outside the sheet grid");
        return null;
      }
      setStatus("No page picked — the sheet under the center");
    }
    var pages = [];
    for (var i = 0; i < sheets.length; i++) {
      var part = sheets[i].kind === "quad" ? EXO.sheets.letterTiles(sheets[i]) : [sheets[i]];
      if (!part.length || pages.length + part.length > 36) {
        setStatus("36 page limit — print one quadrangle at a time");
        return null;
      }
      pages = pages.concat(part);
    }
    return pages;
  }

  async function renderSheets(withStyle) {
    var sheets = pagesForExport();
    if (!sheets) return null;
    await need("print");
    var canvases = [];
    for (var i = 0; i < sheets.length; i++) {
      setStatus("SHEET " + (i + 1) + " / " + sheets.length);
      var shot = null;
      if (withStyle && !state.offline) {
        try { shot = await captureStyle(sheets[i]); } catch (err) { shot = null; }
      }
      canvases.push(await EXO.print.page(sheets[i], {
        shot: shot,
        units: state.units,
        contours: state.contours,
        hill: state.hill,
        scan: scanForSheet(sheets[i]),
        route: measurePoints.length >= 2 ? measurePoints.map(function (p) {
          return { lat: p.lat, lon: p.lon };
        }) : null,
      }));
    }
    return { sheets: sheets, canvases: canvases };
  }

  function routeNote(pack, base) {
    var marked = pack && pack.canvases && pack.canvases.some(function (canvas) { return canvas.exoRoute; });
    var scan = pack && pack.canvases && pack.canvases.some(function (canvas) { return canvas.exoScan; });
    if (scan && marked) return base + " — USGS SCAN AND ROUTE ON THE PAGE";
    if (scan) return base + " — USGS SCAN ON THE PAGE";
    if (marked) return base + " — ROUTE ON THE PAGE";
    return base;
  }

  async function downloadPdf() {
    try {
      var pack = await renderSheets(true);
      if (!pack) return;
      var pages = [];
      for (var i = 0; i < pack.canvases.length; i++) {
        pages.push({
          jpeg: await jpegOf(pack.canvases[i]),
          landscape: pack.sheets[i].orient === "landscape",
        });
      }
      var withProfile = false;
      if (measurePoints.length >= 2) {
        setStatus("PDF · adding the route profile page…");
        pages.push({ jpeg: await jpegOf(await routeProfileCanvas()), landscape: true });
        withProfile = true;
      }
      saveBytes(EXO.print.pdf(pages), "exopace-field-map.pdf", "application/pdf");
      setStatus(routeNote(pack, "PDF READY — PRINT AT ACTUAL SIZE") + (withProfile ? " — ROUTE PROFILE ON THE LAST PAGE" : ""));
    } catch (err) {
      setStatus("PDF FAILED · try again");
    }
  }

  /* The measured route's elevation profile, legs and totals as a landscape PDF page. Reuses the chart on screen when it is this route. */
  async function routeProfileCanvas() {
    var sig = EXO.measure.encodeRoute(measurePoints);
    var read = profile && profile.sig === sig ? { samples: profile.samples, stats: profile.stats } : await readProfile(EXO.measure.routeLine(measurePoints));
    var legs = [];
    try { legs = measureLegs(); } catch (err) { legs = []; }
    var rows = legs.map(function (leg, i) {
      var a = measurePoints[i], b = measurePoints[i + 1];
      if (!leg) return [String(i + 1), "—", mgrsText(a), mgrsText(b), "no solution", ""];
      return [String(i + 1), EXO.measure.formatDistance(leg.distanceM, state.units), mgrsText(a), mgrsText(b),
        leg.trueAz == null ? "—" : EXO.measure.azText(leg.trueAz) + " / " + EXO.measure.azText(leg.gridAz),
        leg.magAz == null ? "use a current chart" : EXO.measure.azText(leg.magAz)];
    });
    var st = read.stats;
    var total = EXO.measure.totalDistance(legs);
    var summary = [
      "ROUTE  ·  " + measurePoints.length + " POINTS  ·  " + (total == null ? "" : EXO.measure.formatDistance(total, state.units)) + "  ·  START " + mgrsText(measurePoints[0]) + "  ·  END " + mgrsText(measurePoints[measurePoints.length - 1]),
      st ? "CLIMB +" + elevUnit(st.gain) + "  ·  DESCENT −" + elevUnit(st.loss) + "  ·  LOW " + elevUnit(st.min) + "  ·  HIGH " + elevUnit(st.max) + "  ·  STEEPEST " + Math.round(st.steepestPct) + "% OVER " + EXO.measure.formatDistance(st.steepWindowM, state.units)
        + (st.total - st.known ? "  ·  HEIGHTS MISSING AT " + (st.total - st.known) + " OF " + st.total : "")
        + (st.steepestPct >= 100 ? "  ·  THAT STRETCH IS AS STEEP AS A CLIFF; A TRAIL WOULD SWITCHBACK" : "")
        : "ELEVATION TILES DID NOT LOAD · CLIMB AND DESCENT UNKNOWN",
    ];
    await need("print");
    return EXO.print.routePage({
      summary: summary, samples: read.samples, stats: st, units: state.units, legs: rows,
      source: "HEIGHTS: USGS 3DEP 10 M (AWS TERRAIN TILES), 120 SAMPLES · CLIMB AND DESCENT IGNORE CHANGES UNDER 3 M · MAGNETIC FROM WMM WHERE KNOWN",
    });
  }

  async function sendAtak() {
    try {
      var pack = await renderSheets(true);
      if (!pack) return;
      var jpegs = [];
      for (var i = 0; i < pack.canvases.length; i++) jpegs.push(await jpegOf(pack.canvases[i]));
      var route = measurePoints.length >= 2 ? measurePoints.map(function (point) {
        return { lat: point.lat, lon: point.lon };
      }) : null;
      await need("atak");
      var bytes = await EXO.atak.kmz(pack.sheets, jpegs, route);
      var how = await shareOrSave(bytes, "exopace-field-map.kmz", "application/vnd.google-earth.kmz");
      var note = route ? " — ROUTE LINE IN THE FILE" : "";
      if (how === "shared") setStatus(routeNote(pack, "SHARE SHEET — PICK ATAK") + note);
      else if (how === "saved") setStatus(routeNote(pack, "KMZ SAVED — OPEN IT IN ATAK") + note);
      else setStatus("Share cancelled");
    } catch (err) {
      setStatus("ATAK export failed");
    }
  }

  async function fitJpeg(canvas) {
    var max = 1024;
    var scale = Math.min(1, max / canvas.width, max / canvas.height);
    if (scale === 1) return jpegOf(canvas);
    var copy = document.createElement("canvas");
    copy.width = Math.max(1, Math.round(canvas.width * scale));
    copy.height = Math.max(1, Math.round(canvas.height * scale));
    copy.getContext("2d").drawImage(canvas, 0, 0, copy.width, copy.height);
    return jpegOf(copy);
  }

  async function sendGarmin() {
    try {
      var pack = await renderSheets(true);
      if (!pack) return;
      if (pack.sheets.length > 100) {
        setStatus("Garmin limit is 100 images");
        return;
      }
      var jpegs = [];
      for (var i = 0; i < pack.canvases.length; i++) jpegs.push(await fitJpeg(pack.canvases[i]));
      await need("garmin");
      var bytes = EXO.garmin.kmz(pack.sheets, jpegs);
      saveBytes(bytes, "exopace-garmin.kmz", "application/vnd.google-earth.kmz");
      var skipped = pack.sheets.filter(EXO.garmin.spansDateLine).length;
      setStatus(routeNote(pack, skipped
        ? "GARMIN KMZ — COPY TO Garmin/CustomMaps — " + skipped + " DATE-LINE PAGE LEFT OUT"
        : "GARMIN KMZ — COPY TO Garmin/CustomMaps"));
    } catch (err) {
      setStatus("Garmin export failed");
    }
  }

  async function sendMbtiles() {
    var sheets = state.sheets.slice();
    if (!sheets.length) {
      setStatus("Pick a page first");
      return;
    }
    try {
      await need("mbtiles");
      var pack = await EXO.mbtiles.build(sheets, setStatus);
      var how = await shareOrSave(pack.bytes, "exopace-atak.mbtiles", "application/octet-stream");
      var note = "MBTILES z" + pack.zoom + " — " + pack.count + " TILES";
      if (pack.missing) note += " — " + pack.missing + " MISSING";
      note += how === "shared" ? " — PICK ATAK" : " — IMPORT THE FILE IN ATAK";
      setStatus(note);
    } catch (err) {
      setStatus("MBTiles failed");
    }
  }

  function flyTo(hit) {
    map.flyTo({ center: [hit.lon, hit.lat], zoom: hit.zoom || 12, duration: 1400, essential: true });
    setStatus(hit.label || "FOUND");
  }

  function hideSuggest() {
    var list = $("fm-suggest");
    if (!list) return;
    list.hidden = true;
    list.innerHTML = "";
  }

  function showSuggest(rows) {
    var list = $("fm-suggest");
    list.innerHTML = "";
    if (!rows.length) { list.hidden = true; return; }
    rows.forEach(function (row) {
      var li = document.createElement("li");
      var btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = row.label;
      btn.onclick = function () {
        hideSuggest();
        $("fm-q").value = row.label;
        flyTo({ lon: row.lon, lat: row.lat, zoom: 13, label: row.label });
      };
      li.appendChild(btn);
      list.appendChild(li);
    });
    list.hidden = false;
  }

  var suggestTimer = null;
  function queueSuggest() {
    clearTimeout(suggestTimer);
    var q = $("fm-q").value.trim();
    if (EXO.search.parse(q) || q.length < 3) { hideSuggest(); return; }
    suggestTimer = setTimeout(async function () {
      try {
        var res = await fetch("/api/geocode?q=" + encodeURIComponent(q));
        if (!res.ok) return;
        var rows = await res.json();
        if ($("fm-q").value.trim() === q) showSuggest(rows);
      } catch (err) {}
    }, 350);
  }

  async function goSearch(ev) {
    ev.preventDefault();
    var q = $("fm-q").value.trim();
    var hit = null;
    try { hit = EXO.search.parse(q); } catch (err) { setStatus("That is not a valid MGRS grid"); return; }
    if (hit) { hideSuggest(); flyTo(hit); return; }
    setStatus("Searching…");
    try {
      var res = await fetch("/api/geocode?q=" + encodeURIComponent(q));
      var rows = res.ok ? await res.json() : [];
      if (!rows.length) { setStatus("No match"); hideSuggest(); return; }
      hideSuggest();
      flyTo({ lon: rows[0].lon, lat: rows[0].lat, zoom: 13, label: rows[0].label });
    } catch (err) {
      setStatus("Search failed · try again");
    }
  }

  function zoomToPages() {
    if (!state.sheets.length) { setStatus("NO PAGES · add a sheet first"); return; }
    var bounds = new maplibregl.LngLatBounds();
    state.sheets.forEach(function (s) {
      bounds.extend([s.sw.lon, s.sw.lat]);
      bounds.extend([s.ne.lon, s.ne.lat]);
      bounds.extend([s.se.lon, s.se.lat]);
      bounds.extend([s.nw.lon, s.nw.lat]);
    });
    map.fitBounds(bounds, { duration: 400, padding: cameraPadding() });
  }

  async function saveToCopy() {
    if (!state.offline) {
      setStatus("Sheet save runs on the vq copy");
      return;
    }
    var sheets = state.sheets.slice();
    if (!sheets.length) {
      var c = map.getCenter();
      sheets = [EXO.sheets.at(c.lat, c.lng, state.scale, state.orient)];
    }
    var tiles = [];
    var seen = {};
    await need("print");
    sheets.forEach(function (sheet) {
      var box = EXO.sheets.bbox(sheet);
      var z = EXO.print.zoomFor(sheet.scale);
      [z - 1, z, Math.min(15, z + 1)].forEach(function (zz) {
        if (zz < 8) return;
        EXO.terrain.tilesForBbox(zz, box[0], box[1], box[2], box[3]).forEach(function (t) {
          var k = t.join("/");
          if (!seen[k]) { seen[k] = true; tiles.push({ z: t[0], x: t[1], y: t[2] }); }
        });
      });
    });
    if (tiles.length > 800) tiles = tiles.slice(0, 800);
    setStatus("SAVING " + tiles.length + " TILES");
    var res = await fetch("/api/prefetch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tiles: tiles }),
    });
    if (!res.ok) { setStatus("Copy did not save"); return; }
    var data = await res.json();
    setStatus("SAVED " + data.saved + " TILES ON THIS COPY");
  }

  function paintTopoMessage(message) {
    var out = $("fm-topo-out");
    if (!out) return;
    out.replaceChildren();
    var p = document.createElement("p");
    p.className = "fm-note";
    p.textContent = message;
    out.appendChild(p);
  }

  var scanFrame = null;
  var scanYear = 0;

  function forgetScanYear(year) {
    if (!scanYear) return;
    if (year && scanYear !== year) return;
    scanYear = 0;
    writeHash();
  }

  function scanForSheet(sheet) {
    if (!scanFrame || !sheet) return null;
    if (sheet.id === scanFrame.sheetId || sheet.quadId === scanFrame.sheetId) return scanFrame;
    return null;
  }

  var scanOpacity = 0.9;
  var NAIP_BASE = "https://imagery.geoplatform.gov/iipp/rest/services/NAIP/";
  var NAIP_YEARS = [];
  for (var ny = 2023; ny >= 2004; ny--) NAIP_YEARS.push(ny);
  var naipHere = null, naipToken = 0, naipFade = 0.5;
  state.naipA = 2022;
  state.naipB = 0;

  function naipTiles(year) {
    return [NAIP_BASE + "NAIP" + year + "_CONUS/ImageServer/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpgpng&bandIds=0,1,2&f=image"];
  }

  function naipFlown(name) {
    /* NAIP names end in the flight date, sometimes followed by a processing date: m_4010562_se_13_060_20210726_20211115. */
    var m = /_(\d{4})(\d{2})(\d{2})(?:_\d{8})?(?:\.\w+)?$/.exec(String(name || ""));
    if (!m) return "";
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  function naipOptions() {
    var a = $("fm-naip-a"), b = $("fm-naip-b");
    if (!a || !b) return;
    function label(y) { return y + (naipHere && !naipHere[y] ? " — none here" : naipHere && naipHere[y] ? " · flown " + naipHere[y] : ""); }
    a.innerHTML = ""; b.innerHTML = "";
    var off = document.createElement("option"); off.value = "0"; off.textContent = "No comparison"; b.appendChild(off);
    NAIP_YEARS.forEach(function (y) {
      var o = document.createElement("option"); o.value = String(y); o.textContent = label(y); a.appendChild(o);
      var o2 = document.createElement("option"); o2.value = String(y); o2.textContent = label(y); b.appendChild(o2);
    });
    a.value = String(state.naipA);
    b.value = String(state.naipB || 0);
    if ($("fm-naip-fade-row")) $("fm-naip-fade-row").hidden = !state.naipB;
  }

  function naipStatus() {
    if (!state.layers.naip || !map) return;
    if (map.getZoom() < 11) { setStatus("AERIAL — ZOOM IN to see USDA NAIP photos"); return; }
    if (!naipHere) { setStatus("AERIAL NAIP " + state.naipA + " · USDA, via USFS GTAC / GeoPlatform"); return; }
    var c = map.getCenter();
    if (naipHere.at && (Math.abs(c.lng - naipHere.at[0]) > 0.15 || Math.abs(c.lat - naipHere.at[1]) > 0.15)) {
      setStatus("AERIAL NAIP " + state.naipA + " · you moved: press YEARS AT MAP CENTER to list the years here");
      return;
    }
    var have = NAIP_YEARS.filter(function (y) { return naipHere[y]; });
    if (naipHere.error) { setStatus("AERIAL NAIP " + state.naipA + " · could not list years here (GeoPlatform did not answer)"); return; }
    var a = naipHere[state.naipA] ? "flown " + naipHere[state.naipA] : "no " + state.naipA + " photo here";
    var b = state.naipB ? " · compare " + state.naipB + (naipHere[state.naipB] ? " flown " + naipHere[state.naipB] : ": none here") : "";
    setStatus("AERIAL NAIP " + state.naipA + " " + a + b + " · years here: " + (have.length ? have.join(", ") : "none") + " · USDA");
  }

  /* Which NAIP years have a full-resolution photo at the map center, and when each was flown. */
  function naipCheck(pickNewest) {
    if (!map) return Promise.resolve();
    var token = ++naipToken, c = map.getCenter();
    setStatus("AERIAL · checking which NAIP years cover the map center…");
    return Promise.all(NAIP_YEARS.map(function (y) {
      return fetch(NAIP_BASE + "NAIP" + y + "_CONUS/ImageServer/query?where=category%3D1&geometry=" + c.lng.toFixed(5) + "," + c.lat.toFixed(5)
        + "&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=name&returnGeometry=false&resultRecordCount=1&f=json")
        .then(function (r) { return r.ok ? r.json() : { error: 1 }; })
        .then(function (d) { return d.error ? null : (d.features && d.features[0] ? (naipFlown(d.features[0].attributes.name) || String(y)) : ""); })
        .catch(function () { return null; });
    })).then(function (rows) {
      if (token !== naipToken) return;
      var here = { at: [c.lng, c.lat] }, failed = 0;
      rows.forEach(function (v, i) { if (v === null) failed++; else if (v) here[NAIP_YEARS[i]] = v; });
      if (failed === rows.length) here.error = true;
      naipHere = here;
      if (pickNewest || !here[state.naipA]) {
        var newest = NAIP_YEARS.filter(function (y) { return here[y]; })[0];
        if (newest) setNaipYear("a", newest);
      }
      naipOptions();
      naipStatus();
    });
  }

  function setNaipYear(which, year) {
    if (which === "a") {
      state.naipA = year;
      var sa = map && map.getSource("naip-a"); if (sa && sa.setTiles) sa.setTiles(naipTiles(year));
    } else {
      state.naipB = year;
      if (year) { var sb = map && map.getSource("naip-b"); if (sb && sb.setTiles) sb.setTiles(naipTiles(year)); }
      if (map && map.getLayer("naip-b")) {
        map.setPaintProperty("naip-b", "raster-opacity", naipFade);
        map.setLayoutProperty("naip-b", "visibility", state.layers.naip && year ? "visible" : "none");
      }
    }
  }

  function scanOpacityUi(on) {
    var row = $("fm-scan-op-row");
    if (row) row.hidden = !on;
    var input = $("fm-scan-op"), out = $("fm-scan-op-val");
    if (input) input.value = String(Math.round(scanOpacity * 100));
    if (out) out.textContent = Math.round(scanOpacity * 100) + "%";
  }

  function clearScanLayer() {
    scanFrame = null;
    scanOpacityUi(false);
    if (!map) return;
    try {
      if (map.getLayer("usgs-scan")) map.removeLayer("usgs-scan");
      if (map.getSource("usgs-scan")) map.removeSource("usgs-scan");
    } catch (err) {}
  }

  function resetTopo(message) {
    topoToken += 1;
    topoFor = "";
    scanYear = 0;
    clearScanLayer();
    if (map) writeHash();
    paintTopoMessage(message || "Pick a USGS quadrangle, then find its scan.");
  }

  function dropStaleTopo() {
    if (!topoFor) return;
    var sheet = activeSheet();
    var id = sheet ? sheet.id : "";
    if (id !== topoFor) resetTopo("The selected page changed. Find the scan again.");
  }

  function paintTopo(sheet, rows) {
    var out = $("fm-topo-out");
    if (!out) return;
    out.replaceChildren();
    var name = rows[0].name || sheet.name;
    var head = document.createElement("p");
    head.className = "fm-note";
    head.textContent = name + " · 1:" + Number(sheet.scale).toLocaleString("en-US");
    out.appendChild(head);
    var links = document.createElement("div");
    links.className = "fm-row";
    rows.forEach(function (item) {
      var a = document.createElement("a");
      a.className = "fm-btn";
      a.href = item.pdf;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = item.year + " SCAN";
      links.appendChild(a);
      var show = document.createElement("button");
      show.type = "button";
      show.className = "fm-btn";
      show.textContent = "SHOW " + item.year;
      show.onclick = function () { showScan(item); };
      links.appendChild(show);
    });
    var hide = document.createElement("button");
    hide.type = "button";
    hide.className = "fm-btn";
    hide.textContent = "HIDE SCAN";
    hide.onclick = function () {
      scanYear = 0;
      clearScanLayer();
      writeHash();
      setStatus("Scan hidden");
    };
    links.appendChild(hide);
    out.appendChild(links);
    if (rows[0].preview) {
      var img = document.createElement("img");
      img.className = "fm-topo-scan";
      img.alt = "Thumbnail of the " + rows[0].year + " USGS scan of " + name;
      img.src = rows[0].preview;
      out.appendChild(img);
    }
    var note = document.createElement("p");
    note.className = "fm-note";
    note.textContent = "Each year opens the USGS GeoPDF, collar included. SHOW crops that year's scan to this quadrangle. The link keeps that year. The picture is the sharpest overview under about 1.2 MB, not the full sheet. Print draws it in the neatline of these letter pages. A WGS84 sheet uses transverse mercator. A CONUS NAD27 polyconic sheet is shifted with the published three-parameter datum. Any other projection stays off the map.";
    out.appendChild(note);
  }

  async function findTopo(preferYear) {
    try { await need("topo"); } catch (err) { resetTopo("The scan finder did not load. Check the connection and try again."); setStatus("Scan finder did not load"); return; }
    var wantYear = EXO.topo.scanYearOf(preferYear);
    var sheet = activeSheet();
    if (!sheet || sheet.kind !== "quad" || !EXO.topo) {
      resetTopo("Pick a USGS quadrangle. A letter page is not a paper scan.");
      setStatus("Not a USGS quadrangle");
      return;
    }
    var extent = EXO.topo.queryExtent(sheet.series);
    if (!extent) {
      resetTopo("This sheet has no USGS scan lookup.");
      setStatus("No USGS scan for this sheet");
      return;
    }
    var token = ++topoToken;
    topoFor = sheet.id;
    setStatus("Looking up the USGS catalogue…");
    var bbox = [sheet.west, sheet.south, sheet.east, sheet.north].map(function (n) {
      return Number(n).toFixed(6);
    }).join(",");
    var items = [];
    var total = Infinity;
    var truncated = false;
    try {
      for (var offset = 0; offset < total && offset < 200; offset += 50) {
        var url = "https://tnmaccess.nationalmap.gov/api/v1/products?datasets="
          + encodeURIComponent("Historical Topographic Maps")
          + "&bbox=" + encodeURIComponent(bbox)
          + "&q=" + encodeURIComponent(extent)
          + "&max=50&offset=" + offset;
        var res = await fetch(url);
        if (!res.ok) throw new Error("catalogue");
        var data = await res.json();
        if (token !== topoToken) return;
        total = Number(data.total);
        if (!Number.isFinite(total)) total = 0;
        var batch = data.items || [];
        items = items.concat(batch);
        if (!batch.length) break;
      }
      if (total > items.length) truncated = true;
    } catch (err) {
      if (token !== topoToken) return;
      setStatus("USGS catalogue unreachable · try again");
      paintTopoMessage("The USGS catalogue did not answer. Nothing was invented.");
      return;
    }
    if (token !== topoToken) return;
    var rows = EXO.topo.editions(sheet, items);
    if (!rows.length) {
      if (wantYear) {
        scanYear = 0;
        writeHash();
        setStatus("No USGS scan for " + wantYear);
      } else {
        setStatus("No USGS scan for this sheet");
      }
      paintTopoMessage("No scanned sheet matched this cell.");
      return;
    }
    paintTopo(sheet, rows);
    if (wantYear) {
      var chosen = EXO.topo.editionForYear(rows, wantYear);
      if (!chosen) {
        scanYear = 0;
        writeHash();
        setStatus("No USGS scan for " + wantYear);
        return;
      }
      await showScan(chosen);
      return;
    }
    setStatus(truncated ? "USGS SCAN " + rows[0].year + " · CATALOGUE TRUNCATED" : "USGS SCAN " + rows[0].year);
  }

  async function jpegTile(bytes) {
    var copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return createImageBitmap(new Blob([copy], { type: "image/jpeg" }));
  }

  async function showScan(row) {
    try { await need("topo"); } catch (err) { setStatus("Scan code did not load"); return; }
    var sheet = activeSheet();
    if (!sheet || sheet.kind !== "quad" || !row || !map || !EXO.topo) {
      setStatus("Not a USGS quadrangle");
      return;
    }
    var tif = EXO.topo.geotiffUrl(row.pdf);
    if (!tif) {
      forgetScanYear(row.year);
      setStatus("No GeoTIFF for this scan");
      return;
    }
    var token = topoToken;
    var sheetId = sheet.id;
    topoFor = sheetId;
    setStatus("Reading scan registration…");
    try {
      var head = await fetch(tif, { headers: { Range: "bytes=0-65535" } });
      if (token !== topoToken || activeSheetId() !== sheetId) return;
      if (!head.ok && head.status !== 206) throw new Error("header");
      var headerBytes = new Uint8Array(await head.arrayBuffer());
      if (headerBytes.length > 2000000) throw new Error("header");
      var reg = EXO.topo.registration(headerBytes);
      if (!reg) {
        forgetScanYear(row.year);
        setStatus("Scan not placed");
        return;
      }
      if (!EXO.topo.covers(sheet, reg.corners)) {
        forgetScanYear(row.year);
        setStatus("Scan does not cover this cell");
        return;
      }
      var start = reg.overview.tiles[0].offset;
      var end = start;
      reg.overview.tiles.forEach(function (tile) {
        if (tile.offset < start) start = tile.offset;
        var tileEnd = tile.offset + tile.length;
        if (tileEnd > end) end = tileEnd;
      });
      if (end - start > 1500000 || end <= start) throw new Error("span");
      setStatus("Loading scan…");
      var body = await fetch(tif, { headers: { Range: "bytes=" + start + "-" + (end - 1) } });
      if (token !== topoToken || activeSheetId() !== sheetId) return;
      if (!body.ok && body.status !== 206) throw new Error("tiles");
      var buf = new Uint8Array(await body.arrayBuffer());
      if (buf.length !== end - start) throw new Error("short");
      var canvas = document.createElement("canvas");
      canvas.width = reg.overview.width;
      canvas.height = reg.overview.height;
      var ctx = canvas.getContext("2d");
      var cols = Math.ceil(reg.overview.width / reg.overview.tileWidth);
      for (var i = 0; i < reg.overview.tiles.length; i++) {
        var tile = reg.overview.tiles[i];
        var slice = buf.subarray(tile.offset - start, tile.offset - start + tile.length);
        if (slice[0] !== 255 || slice[1] !== 216) throw new Error("jpeg");
        var bitmap = await jpegTile(slice);
        ctx.drawImage(bitmap, (i % cols) * reg.overview.tileWidth, Math.floor(i / cols) * reg.overview.tileHeight);
        if (bitmap.close) bitmap.close();
      }
      if (token !== topoToken || activeSheetId() !== sheetId) return;
      var frame = EXO.topo.windowOf(reg.corners, canvas.width, canvas.height, [
        [sheet.west, sheet.north],
        [sheet.east, sheet.north],
        [sheet.east, sheet.south],
        [sheet.west, sheet.south],
      ]);
      if (!frame || !EXO.topo.covers(sheet, frame.coordinates)) {
        forgetScanYear(row.year);
        setStatus("Scan not placed");
        return;
      }
      var crop = document.createElement("canvas");
      crop.width = frame.w;
      crop.height = frame.h;
      crop.getContext("2d").drawImage(canvas, frame.x, frame.y, frame.w, frame.h, 0, 0, frame.w, frame.h);
      clearScanLayer();
      scanFrame = { canvas: canvas, corners: reg.corners, year: row.year, sheetId: sheetId };
      scanYear = row.year;
      writeHash();
      var before = map.getLayer("sheets-fill") ? "sheets-fill" : undefined;
      map.addSource("usgs-scan", {
        type: "image",
        url: crop.toDataURL("image/jpeg", 0.82),
        coordinates: frame.coordinates,
      });
      map.addLayer({
        id: "usgs-scan",
        type: "raster",
        source: "usgs-scan",
        paint: { "raster-opacity": scanOpacity },
      }, before);
      scanOpacityUi(true);
      setStatus("SCAN ON MAP · " + row.year);
    } catch (err) {
      if (token !== topoToken) return;
      clearScanLayer();
      setStatus("Scan image could not be read");
    }
  }

  function activeSheetId() {
    var sheet = activeSheet();
    return sheet ? sheet.id : "";
  }

  function bind() {
    document.querySelectorAll("[data-key]").forEach(function (group) {
      group.addEventListener("click", function (ev) {
        var btn = ev.target.closest("button");
        if (!btn) return;
        var key = group.getAttribute("data-key");
        var value = btn.getAttribute("data-value");
        if (key.indexOf("layer-") === 0) {
          state.layers[key.slice(6)] = value === "true";
        } else if (key === "series") {
          remember();
          state.series = value;
          if (value !== "letter") state.scale = EXO.sheets.seriesScale(value);
          state.sheets = [];
          state.active = null;
          syncSheets();
        } else if (key === "scale") {
          remember();
          state.series = "letter";
          state.scale = Number(value);
          state.sheets = [];
          state.active = null;
          syncSheets();
        } else if (key === "pitch") {
          map.easeTo({ pitch: value === "3d" ? 58 : 0, bearing: 0, duration: 400 });
        } else {
          state[key] = value;
        }
        if (key === "measure") {
          if (state.measure !== "on") {
            measurePoints = [];
            measureToken += 1;
          }
          if (map && map.getCanvas()) map.getCanvas().style.cursor = state.measure === "on" ? "crosshair" : "";
        }
        applyStyle();
        if (key === "measure" || key === "units") syncMeasure();
        if (key === "units" && imported) importNote(importSummaryText());
        if (key === "units" && profile) paintProfile();
        if (key === "units" && savedItems.length) paintMarks();
        if (key === "layer-naip") {
          if ($("fm-naip-key")) $("fm-naip-key").hidden = !state.layers.naip;
          if (state.layers.naip) { setNaipYear("a", state.naipA); setNaipYear("b", state.naipB); if (map.getZoom() >= 11) naipCheck(!naipHere); else naipStatus(); }
        }
        if (key === "layer-mvum" && $("fm-mvum-key")) $("fm-mvum-key").hidden = !state.layers.mvum;
        if ((key === "layer-fire" || key === "layer-firehist") && $("fm-fire-key")) $("fm-fire-key").hidden = !(state.layers.fire || state.layers.firehist);
        if (key === "layer-pad" && $("fm-pad-key")) $("fm-pad-key").hidden = !state.layers.pad;
        if (key === "layer-slope") {
          slopeTiles = { ok: 0, miss: 0 };
          paintSlopeStatus();
          if (state.layers.slope && map.getZoom() >= 12) setStatus("SLOPE · drawing from USGS 3DEP 10 m elevation…");
        }
        if (key === "hill" && state.hill === "multi") setStatus("MULTI hillshade · USGS 3DEP 10 m, drawn on this device");
        if (key === "contours" || key === "hill" || key === "secondary" || key.indexOf("layer-") === 0) {
          syncGrid();
          syncGraticule();
        }
        if (key.indexOf("layer-") === 0) syncOverlays();
      });
    });
    if ($("fm-naip-a")) {
      naipOptions();
      $("fm-naip-a").addEventListener("change", function () { setNaipYear("a", Number(this.value)); naipStatus(); });
      $("fm-naip-b").addEventListener("change", function () { setNaipYear("b", Number(this.value)); $("fm-naip-fade-row").hidden = !state.naipB; naipStatus(); });
      $("fm-naip-fade").addEventListener("input", function () {
        naipFade = Number(this.value) / 100;
        $("fm-naip-fade-val").textContent = this.value + "%";
        if (map && map.getLayer("naip-b")) map.setPaintProperty("naip-b", "raster-opacity", naipFade);
      });
      $("fm-naip-here").addEventListener("click", function () { naipCheck(false); });
    }
    if ($("fm-scan-op")) $("fm-scan-op").addEventListener("input", function () {
      scanOpacity = Math.max(0.1, Math.min(1, Number(this.value) / 100));
      if ($("fm-scan-op-val")) $("fm-scan-op-val").textContent = Math.round(scanOpacity * 100) + "%";
      if (map && map.getLayer("usgs-scan")) map.setPaintProperty("usgs-scan", "raster-opacity", scanOpacity);
    });
    $("fm-locate").onclick = function () {
      if (!navigator.geolocation) { setStatus("NO GPS in this browser"); return; }
      navigator.geolocation.getCurrentPosition(function (pos) {
        map.flyTo({ center: [pos.coords.longitude, pos.coords.latitude], zoom: 14, duration: 1400, essential: true });
        setStatus("GPS FIX · you are on the map");
      }, function (err) { setStatus(err && err.code === 1 ? "LOCATION BLOCKED · allow location for this site in the address bar, then tap My location again" : "NO GPS FIX · try again with a clear view of the sky, or pan the map by hand"); }, { enableHighAccuracy: true, timeout: 8000 });
    };
    $("fm-fit").onclick = zoomToScale;
    $("fm-pages").onclick = zoomToPages;
    $("fm-undo").onclick = undo;
    $("fm-redo").onclick = redo;
    $("fm-fill").onclick = fillView;
    $("fm-clear").onclick = function () {
      remember();
      state.sheets = [];
      state.active = null;
      syncSheets();
      setStatus("Pages cleared");
    };
    $("fm-pdf").onclick = downloadPdf;
    $("fm-atak").onclick = sendAtak;
    $("fm-mbtiles").onclick = sendMbtiles;
    $("fm-garmin").onclick = sendGarmin;
    $("fm-save").onclick = saveToCopy;
    $("fm-route-clear").onclick = clearRoute;
    $("fm-gpx").onclick = downloadGpx;
    $("fm-kml").onclick = downloadKml;
    /* OFFLINE AREAS loads the first time EXPORT opens. */
    var areasTab = $("fm-tab-export");
    var areasOn = function () {
      need("areas").then(function (a) { a.bind(map); }).catch(function () {
        var s = $("fm-area-status");
        if (s) s.textContent = "Offline-area code did not load. Check the connection and try again.";
      });
    };
    if (areasTab) {
      areasTab.addEventListener("click", areasOn);
      if (areasTab.getAttribute("aria-selected") === "true") areasOn();
    }
    $("fm-mark-point").onclick = function () { setMarkPick(!markPick); };
    $("fm-mark-line").onclick = function () { saveRouteAs("line"); };
    $("fm-mark-area").onclick = function () { saveRouteAs("area"); };
    $("fm-mark-file").onclick = saveOpenFile;
    $("fm-mark-gpx").onclick = function () { exportMarks("gpx"); };
    $("fm-mark-kml").onclick = function () { exportMarks("kml"); };
    $("fm-mark-clear").onclick = clearMarks;
    $("fm-profile-route").onclick = profileRoute;
    if ($("fm-wx-route")) $("fm-wx-route").onclick = routeForecast;
    if ($("fm-rc-find")) $("fm-rc-find").onclick = routeCams;
    $("fm-profile-file").onclick = profileFile;
    $("fm-profile-svg").addEventListener("pointermove", profileHover);
    $("fm-profile-svg").addEventListener("pointerdown", profileHover);
    $("fm-profile-svg").addEventListener("pointerleave", function () {
      var g = $("fm-profile-hover");
      if (g) g.setAttribute("visibility", "hidden");
      setProfileCursor(null);
    });
    $("fm-import").onclick = function () { var input = $("fm-import-file"); input.value = ""; input.click(); };
    $("fm-import-file").addEventListener("change", function (ev) { openFile(ev.target.files && ev.target.files[0]); });
    $("fm-import-zoom").onclick = zoomToImport;
    $("fm-import-clear").onclick = clearImport;
    var stage = document.querySelector(".fm-stage");
    if (stage) {
      stage.addEventListener("dragover", function (ev) {
        if (ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types || [], "Files") >= 0) ev.preventDefault();
      });
      stage.addEventListener("drop", function (ev) {
        var file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
        if (!file) return;
        ev.preventDefault();
        openFile(file);
      });
    }
    $("fm-topo").onclick = function () { findTopo(); };
    $("fm-go").addEventListener("submit", goSearch);
    $("fm-q").addEventListener("input", queueSuggest);
    $("fm-q").addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") hideSuggest();
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.target.closest("input, select, textarea")) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        if (ev.shiftKey) redo();
        else undo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "y") {
        ev.preventDefault();
        redo();
        return;
      }
      var sheet = activeSheet();
      if (!sheet) return;
      var de = 0;
      var dn = 0;
      if (ev.key === "ArrowLeft") de = -1000;
      else if (ev.key === "ArrowRight") de = 1000;
      else if (ev.key === "ArrowDown") dn = -1000;
      else if (ev.key === "ArrowUp") dn = 1000;
      else return;
      ev.preventDefault();
      remember();
      var next = EXO.sheets.nudge(sheet, de, dn);
      next = EXO.sheets.snapEdges(next, state.sheets);
      replaceActive(next);
    });
  }

  function wireMap() {
    var hashReady = false;
    map.on("load", function () {
      map.resize();
      map.jumpTo({ center: startView.center, zoom: startView.zoom });
      hashReady = true;
      applyStyle();
      syncSheets();
      syncGrid();
      syncGraticule();
      readout();
      if (map.getCanvas()) map.getCanvas().style.cursor = state.measure === "on" ? "crosshair" : "";
      syncMeasure();
      syncOverlays();
      if (scanYear) findTopo(scanYear);
      loadMarks();
    });
    map.on("move", readout);
    map.on("moveend", function () {
      if (state.layers.slope) { slopeTiles = { ok: 0, miss: 0 }; paintSlopeStatus(); }
      if (state.layers.naip && !(state.layers.flood || state.layers.pad || state.layers.fire || state.layers.firehist || state.layers.mvum || state.layers.ham || state.layers.leaf)) naipStatus();
      syncGrid();
      syncGraticule();
      if (hashReady) writeHash();
      if (hashReady) syncOverlays();
    });
    map.on("click", function (ev) {
      if (globalThis.EXO && EXO.link && EXO.link.armed && EXO.link.armed()) {
        if (moved) { moved = false; return; }
        EXO.link.place(ev.lngLat.lat, ev.lngLat.lng);
        return;
      }
      if (markPick) {
        if (moved) { moved = false; return; }
        placeMark(ev.lngLat.lat, ev.lngLat.lng);
        return;
      }
      if (state.measure === "on") {
        if (moved) { moved = false; return; }
        placeMeasure(ev.lngLat.lat, ev.lngLat.lng);
        return;
      }
      if (savedItems.length && map.getLayer("saved-point")) {
        var savedBox = [[ev.point.x - 6, ev.point.y - 6], [ev.point.x + 6, ev.point.y + 6]];
        var savedHit = map.queryRenderedFeatures(savedBox, { layers: ["saved-point", "saved-line", "saved-fill"] })[0];
        if (savedHit && !moved) {
          setStatus("Saved · " + String(savedHit.properties.name));
          return;
        }
      }
      if (imported && map.getLayer("imported-point")) {
        var hitBox = [[ev.point.x - 6, ev.point.y - 6], [ev.point.x + 6, ev.point.y + 6]];
        var hit = map.queryRenderedFeatures(hitBox, { layers: ["imported-point", "imported-line"] });
        var named = hit.filter(function (f) { return f.properties && f.properties.name; })[0];
        if (named && !moved) {
          setStatus(imported.name + " · " + String(named.properties.name));
          return;
        }
      }
      if (map.getLayer("ham-point")) {
        var ham = map.queryRenderedFeatures(ev.point, { layers: ["ham-point"] });
        if (ham.length && ham[0].properties && ham[0].properties.label) {
          setStatus(String(ham[0].properties.label));
          return;
        }
      }
      if ((state.layers.fire || state.layers.firehist) && map.getLayer("fire-fill") && !moved) {
        var fireHit = map.queryRenderedFeatures(ev.point, { layers: ["fire-fill", "firehist-fill"] })[0];
        if (fireHit) {
          var fp = fireHit.properties || {};
          var fa = Number(fp.acres) ? Number(fp.acres).toLocaleString("en-US") + " acres" : "acres not reported";
          var fs = fireHit.layer.id === "fire-fill"
            ? (Number(fp.out) ? "declared out" : Number(fp.contained) >= 100 ? "100% contained, not yet declared out" : "burning" + (Number(fp.contained) >= 0 ? ", " + fp.contained + "% contained" : "")) + (fp.mapped ? " · perimeter mapped " + fp.mapped : "")
            : "past fire";
          setStatus(String(fp.name) + (/fire/i.test(String(fp.name)) ? "" : " fire") + " · " + (fp.year || "year unknown") + " · " + fa + " · " + fs + " (NIFC perimeter, not a closure order)");
          return;
        }
      }
      if (state.layers.pad && map.getLayer("pad-fill") && !moved) {
        var padHit = map.queryRenderedFeatures(ev.point, { layers: ["pad-fill"] })[0];
        if (padHit) {
          var pp = padHit.properties || {};
          var access = { OA: "open to the public", RA: "restricted access", XA: "closed to the public", UK: "access unknown" }[pp.access] || "access unknown";
          var mgr = { BLM: "Bureau of Land Management", USFS: "US Forest Service", NPS: "National Park Service", FWS: "US Fish and Wildlife Service", USBR: "Bureau of Reclamation", DOD: "Dept. of Defense", BIA: "Bureau of Indian Affairs", CNTY: "County", CITY: "City", SFW: "State fish and wildlife", SPR: "State parks", SLB: "State land board", SDNR: "State natural resources", SDOL: "State land", NGO: "Nonprofit", PVT: "Private" }[pp.manager] || pp.manager;
          setStatus((pp.unit || "Unnamed area") + " · " + (mgr || pp.mtype || "manager unknown") + " · " + access + " (USGS PAD-US · reference only, not a legal boundary)");
          return;
        }
      }
      if (moved) { moved = false; return; }
      var tapPoint = ev.point, tapAt = ev.lngLat;
      function sheetTap() {
        var id = hitSheet(tapPoint);
        if (id && id === state.active) removeSheet(id);
        else if (id) { state.active = id; syncSheets(); }
        else addSheet(tapAt.lat, tapAt.lng);
      }
      if (state.layers.mvum && map.getZoom() >= 10) {
        setStatus("MVUM · checking this route…");
        need("overlays").then(function () { return EXO.overlays.mvumAt(map, tapAt); }).then(function (text) {
          if (text) setStatus(text);
          else { setStatus("MVUM · no designated route here"); sheetTap(); }
        }).catch(function () { setStatus("MVUM UNAVAILABLE · the Forest Service service did not answer"); sheetTap(); });
        return;
      }
      sheetTap();
    });
    map.on("mousedown", function (ev) {
      if (state.measure === "on") return;
      if (ev.originalEvent.shiftKey) {
        map.dragPan.disable();
        box = { a: ev.lngLat, b: ev.lngLat };
        return;
      }
      var id = hitSheet(ev.point);
      if (!id) return;
      state.active = id;
      var sheet = activeSheet();
      var u = EXO.mgrs.utm(ev.lngLat.lat, ev.lngLat.lng, sheet.zone);
      drag = { e: u.easting, n: u.northing, sheet: sheet };
      moved = false;
      map.dragPan.disable();
    });
    map.on("mousemove", function (ev) {
      if (box) box.b = ev.lngLat;
      if (!drag) return;
      if (drag.sheet.kind === "quad") {
        var quad;
        try { quad = EXO.sheets.quadAt(ev.lngLat.lat, ev.lngLat.lng, drag.sheet.series); }
        catch (err) { return; }
        if (quad.id === drag.sheet.id) return;
        if (!moved) remember();
        moved = true;
        replaceActive(quad);
        drag.sheet = quad;
        return;
      }
      var u = EXO.mgrs.utm(ev.lngLat.lat, ev.lngLat.lng, drag.sheet.zone);
      var de = Math.round((u.easting - drag.e) / 1000) * 1000;
      var dn = Math.round((u.northing - drag.n) / 1000) * 1000;
      if (!de && !dn) return;
      if (!moved) remember();
      moved = true;
      var next = EXO.sheets.nudge(drag.sheet, de, dn);
      next = EXO.sheets.snapEdges(next, state.sheets);
      replaceActive(next);
      drag.sheet = next;
      drag.e += de;
      drag.n += dn;
    });
    window.addEventListener("mouseup", function () {
      if (box) {
        var west = Math.min(box.a.lng, box.b.lng);
        var east = Math.max(box.a.lng, box.b.lng);
        var south = Math.min(box.a.lat, box.b.lat);
        var north = Math.max(box.a.lat, box.b.lat);
        box = null;
        map.dragPan.enable();
        if (east - west > 0.001) {
          moved = true;
          fillBounds({
            getWest: function () { return west; },
            getEast: function () { return east; },
            getSouth: function () { return south; },
            getNorth: function () { return north; },
          });
        }
      }
      if (drag) {
        drag = null;
        map.dragPan.enable();
      }
    });
  }

  /* 1x1 fully transparent PNG. A red/pink pixel here tints the whole base map
     when a contour or hillshade tile fails to render. */
  var emptyPng = Uint8Array.from(atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABeqhXUAAAAABJRU5ErkJggg=="
  ), function (c) { return c.charCodeAt(0); });
  var contoursFailed = false;
  var contourFailCount = 0;
  function disableContours(reason) {
    if (contoursFailed) return;
    contoursFailed = true;
    state.contours = "off";
    try {
      if (map && map.getLayer && map.getLayer("contours")) {
        map.setLayoutProperty("contours", "visibility", "none");
      }
    } catch (err) {}
    setStatus(reason || "Contours off · tiles failed to load");
    try { paintChips(); } catch (err) {}
  }

  function packBytes(bytes) {
    if (!bytes || !bytes.byteLength) return emptyPng.buffer;
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  function registerProtocols() {
    if (registerProtocols.done || !globalThis.maplibregl) return;
    registerProtocols.done = true;
    function tile(kind, req, abort) {
      var m = String(req.url).match(/(\d+)\/(\d+)\/(\d+)/);
      if (!m) return Promise.resolve({ data: emptyPng.buffer });
      var signal = abort && abort.signal;
      var job = kind === "hill"
        ? EXO.terrain.hillshadePng(Number(m[1]), Number(m[2]), Number(m[3]), signal)
        : kind === "slope"
          ? EXO.terrain.slopePng(Number(m[1]), Number(m[2]), Number(m[3]), signal)
          : EXO.terrain.contourPng(Number(m[1]), Number(m[2]), Number(m[3]), signal);
      return job.then(function (bytes) {
        if (kind === "slope") noteSlopeTile(!!(bytes && bytes.byteLength));
        return { data: packBytes(bytes) };
      }).catch(function (err) {
        if (signal && signal.aborted) return { data: emptyPng.buffer };
        if (kind === "slope") noteSlopeTile(false);
        if (kind === "contour") {
          contourFailCount += 1;
          if (contourFailCount >= 2) disableContours("Contours off · tiles failed to load");
        }
        return { data: emptyPng.buffer };
      });
    }
    maplibregl.addProtocol("hill", function (req, abort) { return tile("hill", req, abort); });
    maplibregl.addProtocol("contour", function (req, abort) { return tile("contour", req, abort); });
    maplibregl.addProtocol("slope", function (req, abort) { return tile("slope", req, abort); });
    if (EXO && EXO.pmvault) EXO.pmvault.register(maplibregl);
  }


  function cameraPadding() {
    var stage = document.querySelector(".fm-stage");
    var hud = document.querySelector(".fm-hud");
    var gap = 8;
    var pad = { top: gap, right: gap, bottom: gap, left: 14 };
    if (!stage) return pad;
    var sr = stage.getBoundingClientRect();
    if (sr.width < 40 || sr.height < 40) return pad;
    if (hud) {
      var hr = hud.getBoundingClientRect();
      if (hr.height > 0) pad.top = Math.max(pad.top, Math.round(hr.bottom - sr.top + gap));
    }
    var zoom = stage.querySelector(".maplibregl-ctrl-top-right");
    if (zoom) {
      var zr = zoom.getBoundingClientRect();
      if (zr.width > 0) pad.right = Math.max(pad.right, Math.round(sr.right - zr.left + gap));
    }
    stage.querySelectorAll(".maplibregl-ctrl-bottom-left, .maplibregl-ctrl-bottom-right").forEach(function (el) {
      var r = el.getBoundingClientRect();
      if (r.height > 0) pad.bottom = Math.max(pad.bottom, Math.round(sr.bottom - r.top + gap));
    });
    var maxY = Math.round(sr.height * 0.45);
    var maxX = Math.round(sr.width * 0.4);
    pad.top = Math.min(pad.top, maxY);
    pad.bottom = Math.min(pad.bottom, maxY);
    pad.left = Math.min(pad.left, maxX);
    pad.right = Math.min(pad.right, maxX);
    return pad;
  }

  async function boot() {
    bind();
    try {
      var host = await fetch("host.json").then(function (r) { return r.json(); });
      state.offline = !!(host && host.offlineHost);
    } catch (err) {
      state.offline = false;
    }
    EXO.offlineHost = state.offline;
    registerProtocols();
    /* OFFLINE AREAS: saved elevation is enough to start the map with no signal. */
    var savedAreas = [];
    try {
      var areaCaches = (await caches.keys()).filter(function (n) { return n.indexOf("exopace-area-") === 0; });
      if (areaCaches.length) savedAreas = JSON.parse(localStorage.getItem("exo.maps.areas") || "[]");
    } catch (err) { savedAreas = []; }
    var noSignal = navigator.onLine === false;
    if (noSignal && EXO.pmvault && !savedAreas.length && !(await EXO.pmvault.hasArchive())) {
      setStatus("Offline · no map files on this device");
      var stage = document.getElementById("fm-map");
      if (stage) stage.textContent = "OFFLINE · NO LOCAL PMTILES";
      if (EXO.pmvault.paint) EXO.pmvault.paint(null);
      return;
    }
    EXO.hill = state.hill;
    EXO.contours = state.contours;
    var lastArea = noSignal && savedAreas.length ? savedAreas[savedAreas.length - 1].box : null;
    startView = readHash() || (lastArea ? { center: [(lastArea[0] + lastArea[2]) / 2, (lastArea[1] + lastArea[3]) / 2], zoom: 12 } : null) || { center: [-98.5, 39.5], zoom: 4 };
    try {
      map = new maplibregl.Map({
        container: "fm-map",
        style: EXO.mapStyle.build(),
        center: startView.center,
        zoom: startView.zoom,
        hash: false,
        attributionControl: true,
        maxPitch: 70,
      });
    } catch (err) {
      setStatus("Map did not load · refresh the page");
      return;
    }
    EXO.map = map;
    map.on("load", function () {
      if (EXO.pmvault) EXO.pmvault.mount(map).catch(function () {});
    });
    map.on("error", function (ev) {
      var id = ev && ev.sourceId;
      var msg = ev && ev.error ? String(ev.error.message || ev.error) : "";
      if (id === "contours" || /contour/i.test(msg)) disableContours("Contours off · tiles failed to load");
      if (id === "usgs" && state.base === "usgs") {
        usgsProbe.state = "down";
        usgsProbe.at = Date.now();
        setStatus("USGS BASE UNAVAILABLE · USGS Topo tiles did not load");
      }
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }), "bottom-left");
    wireMap();
    paintChips();
    if ("serviceWorker" in navigator && location.protocol !== "file:") {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    }
    setStatus(state.offline ? "Offline copy" : noSignal && savedAreas.length ? "Offline · relief and contours from saved areas; roads and names need signal" : noSignal ? "Offline · tiles not saved on this device will not load until signal returns" : "Online");
    /* The status above is the answer at load. Keep it true when the connection changes afterwards. */
    window.addEventListener("offline", function () { setStatus("Offline · tiles not saved on this device will not load until signal returns"); });
    window.addEventListener("online", function () { setStatus("Back online"); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
