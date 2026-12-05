/* OFFLINE AREAS: save the relief and contours for a map area on this device.
   Elevation tiles come from this site's /api/terrain (USGS 3DEP via AWS Terrain Tiles) and go into
   Cache Storage, one cache per area, so the service worker can draw hillshade, contours and slope
   with no signal. Roads and names (OpenFreeMap) are not saved: see NOTE_VECTOR. */
(function (root) {
  var LEVELS = {
    overview: { label: "OVERVIEW", min: 8, max: 12, note: "relief and contours to map zoom 12" },
    trail: { label: "TRAIL", min: 8, max: 14, note: "relief and contours to map zoom 14" },
    full: { label: "FULL", min: 8, max: 15, note: "relief, contours and slope to zoom 15, the finest the 10 m data gives" },
  };
  var MAX_TILES = 3000, MAX_BYTES = 50 * 1048576, PARALLEL = 4;
  var KEY = "exo.maps.areas", PREFIX = "exopace-area-";
  var NOTE_VECTOR = "Roads and names are not saved. OpenFreeMap allows offline downloads only from apps that send their own User-Agent, which a browser cannot set.";

  function lon2x(lon, z) { return Math.floor((lon + 180) / 360 * Math.pow(2, z)); }
  function lat2y(lat, z) {
    var r = Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI / 180;
    return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z));
  }
  function clampT(v, z) { return Math.max(0, Math.min(Math.pow(2, z) - 1, v)); }
  /* Tile ranges for a [west, south, east, north] box, one entry per zoom. */
  function ranges(box, level) {
    var lv = LEVELS[level], out = [];
    for (var z = lv.min; z <= lv.max; z++) {
      var x0 = clampT(lon2x(box[0], z), z), x1 = clampT(lon2x(box[2], z), z);
      var y0 = clampT(lat2y(box[3], z), z), y1 = clampT(lat2y(box[1], z), z);
      out.push({ z: z, x0: x0, x1: x1, y0: y0, y1: y1, n: (x1 - x0 + 1) * (y1 - y0 + 1) });
    }
    return out;
  }
  function count(box, level) { return ranges(box, level).reduce(function (s, r) { return s + r.n; }, 0); }
  function urls(box, level) {
    var list = [];
    ranges(box, level).forEach(function (r) {
      for (var x = r.x0; x <= r.x1; x++) for (var y = r.y0; y <= r.y1; y++) list.push("/api/terrain/" + r.z + "/" + x + "/" + y);
    });
    return list;
  }
  /* bytes = sum over zooms of tile count x the measured size of a sample tile at the nearest sampled zoom. */
  function estimateFrom(rs, samples) {
    var zs = Object.keys(samples).map(Number).sort(function (a, b) { return a - b; });
    if (!zs.length) return 0;
    return rs.reduce(function (s, r) {
      var best = zs.reduce(function (b, z) { return Math.abs(z - r.z) < Math.abs(b - r.z) ? z : b; }, zs[0]);
      return s + r.n * samples[best];
    }, 0);
  }
  function mb(bytes) { return bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + " KB" : (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0) + " MB"; }
  function check(n, bytes) {
    if (n > MAX_TILES) return "Too big: " + n.toLocaleString("en-US") + " tiles. The limit is " + MAX_TILES.toLocaleString("en-US") + " a download. Zoom in or pick a lower detail level.";
    if (bytes > MAX_BYTES) return "Too big: about " + mb(bytes) + ". The limit is 50 MB a download. Zoom in or pick a lower detail level.";
    return "";
  }

  /* A panel resize nudges the view a little; only a real pan or zoom (over a tenth of the box) needs a new estimate. */
  function moved(a, b) {
    var w = Math.abs(a[2] - a[0]) || 1e-6, h = Math.abs(a[3] - a[1]) || 1e-6;
    return Math.abs(a[0] - b[0]) > w * 0.1 || Math.abs(a[2] - b[2]) > w * 0.1 || Math.abs(a[1] - b[1]) > h * 0.1 || Math.abs(a[3] - b[3]) > h * 0.1;
  }
  function list() { try { return JSON.parse(root.localStorage.getItem(KEY) || "[]"); } catch (e) { return []; } }
  function saveList(a) { try { root.localStorage.setItem(KEY, JSON.stringify(a)); } catch (e) {} }

  var api = { LEVELS: LEVELS, MAX_TILES: MAX_TILES, MAX_BYTES: MAX_BYTES, PARALLEL: PARALLEL, PREFIX: PREFIX, NOTE_VECTOR: NOTE_VECTOR,
    ranges: ranges, count: count, moved: moved, urls: urls, estimateFrom: estimateFrom, mb: mb, check: check, list: list };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }

  var $ = function (id) { return document.getElementById(id); };
  var map = null, job = null, armed = null, last = null;

  function viewBox() {
    var b = map.getBounds();
    return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map(function (v) { return Math.round(v * 1e4) / 1e4; });
  }
  function say(t) { var el = $("fm-area-status"); if (el) el.textContent = t; }
  function level() { var el = document.querySelector("#fm-area-level input:checked"); return el ? el.value : "trail"; }

  async function sample(rs, signal) {
    var out = {}, pick = [rs[0], rs[Math.floor(rs.length / 2)], rs[rs.length - 1]];
    for (var i = 0; i < pick.length; i++) {
      var r = pick[i];
      if (out[r.z] != null) continue;
      var x = Math.floor((r.x0 + r.x1) / 2), y = Math.floor((r.y0 + r.y1) / 2);
      var res = await fetch("/api/terrain/" + r.z + "/" + x + "/" + y, { signal: signal });
      if (!res.ok) throw new Error("sample " + res.status);
      out[r.z] = (await res.arrayBuffer()).byteLength;
    }
    return out;
  }

  async function estimate() {
    if (job) return;
    var box = viewBox(), lv = level(), rs = ranges(box, lv), n = count(box, lv);
    last = null;
    $("fm-area-get").disabled = true;
    if (n > MAX_TILES) { say(check(n, 0)); return; }
    say("Measuring sample tiles for " + n.toLocaleString("en-US") + " tiles…");
    try {
      var s = await sample(rs);
      var bytes = estimateFrom(rs, s), bad = check(n, bytes);
      if (bad) { say(bad); return; }
      last = { box: box, level: lv, n: n, bytes: bytes };
      say("About " + mb(bytes) + " for " + n.toLocaleString("en-US") + " elevation tiles at " + LEVELS[lv].label + " (" + LEVELS[lv].note + "). Estimated from " + Object.keys(s).length + " sample tiles; flat ground saves smaller.");
      $("fm-area-get").disabled = false;
    } catch (e) {
      say("Could not reach the elevation tiles to measure. Check the connection and try again.");
    }
  }

  async function download() {
    if (!last || job) return;
    var spec = last, id = Date.now().toString(36), name = ($("fm-area-name").value || "").trim().slice(0, 40) || ("Area " + (list().length + 1));
    var cache = await caches.open(PREFIX + id), todo = urls(spec.box, spec.level), done = 0, bytes = 0, fails = 0, i = 0;
    var ctl = new AbortController();
    job = { ctl: ctl };
    $("fm-area-get").disabled = true; $("fm-area-est").disabled = true; $("fm-area-cancel").hidden = false;
    var persisted = false;
    try { persisted = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch (e) {}
    async function worker() {
      while (i < todo.length && !ctl.signal.aborted) {
        var u = todo[i++];
        try {
          var res = await fetch(u, { signal: ctl.signal });
          if (!res.ok) { fails++; continue; }
          var buf = await res.clone().arrayBuffer();
          await cache.put(u, res);
          bytes += buf.byteLength;
        } catch (e) { if (!ctl.signal.aborted) fails++; }
        done++;
        if (done % 20 === 0 || done === todo.length) say("Saving " + name + ": " + done + " of " + todo.length + " tiles · " + mb(bytes));
      }
    }
    var ws = []; for (var k = 0; k < PARALLEL; k++) ws.push(worker());
    await Promise.all(ws);
    $("fm-area-cancel").hidden = true; $("fm-area-est").disabled = false;
    if (ctl.signal.aborted) {
      await caches.delete(PREFIX + id);
      job = null; say("Cancelled. Nothing was kept."); return;
    }
    var a = list();
    a.push({ id: id, name: name, box: spec.box, level: spec.level, tiles: done - fails, missing: fails, bytes: bytes, at: Date.now() });
    saveList(a); job = null; last = null;
    say("Saved " + name + ": " + (done - fails) + " tiles, " + mb(bytes) + (fails ? ", " + fails + " missing (no data or no signal)" : "") + ". "
      + (persisted ? "This browser will keep it." : "This browser may clear it if the phone runs low on space."));
    render();
  }

  function cancel() { if (job) job.ctl.abort(); }

  async function remove(id) {
    if (armed !== id) { armed = id; render(); return; }
    armed = null;
    await caches.delete(PREFIX + id);
    saveList(list().filter(function (a) { return a.id !== id; }));
    say("Deleted. Its tiles are gone from this device.");
    render();
  }

  function zoomTo(id) {
    var a = list().filter(function (x) { return x.id === id; })[0];
    if (a && map) map.fitBounds([[a.box[0], a.box[1]], [a.box[2], a.box[3]]], { padding: 20, duration: 0 });
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  async function render() {
    var el = $("fm-area-list");
    if (!el) return;
    var names = [];
    try { names = await caches.keys(); } catch (e) {}
    var a = list().filter(function (x) { return names.indexOf(PREFIX + x.id) !== -1; });
    if (a.length !== list().length) saveList(a);
    el.innerHTML = a.length ? a.map(function (x) {
      var d = new Date(x.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      return '<li><span><b>' + esc(x.name) + "</b> · " + (LEVELS[x.level] || { label: x.level }).label + " · " + mb(x.bytes) + " · " + x.tiles + " tiles · saved " + d + (x.missing ? " · " + x.missing + " missing" : "") + "</span>"
        + '<span class="fm-row"><button type="button" class="fm-btn" data-area-zoom="' + x.id + '">ZOOM</button>'
        + '<button type="button" class="fm-btn' + (armed === x.id ? " fm-danger" : "") + '" data-area-del="' + x.id + '">' + (armed === x.id ? "CONFIRM DELETE" : "DELETE") + "</button></span></li>";
    }).join("") : '<li class="fm-note">No saved areas on this device.</li>';
    var q = $("fm-area-quota");
    if (q && navigator.storage && navigator.storage.estimate) {
      try {
        var e = await navigator.storage.estimate(), kept = navigator.storage.persisted ? await navigator.storage.persisted() : false;
        q.textContent = "This site uses " + mb(e.usage || 0) + " of about " + mb(e.quota || 0) + " this browser allows" + (kept ? " · kept even when space is low." : " · may be cleared when space is low.");
      } catch (err) {}
    }
  }

  function bind(m) {
    map = m;
    var box = $("fm-areas");
    if (!box || box.dataset.bound) { render(); return; }
    box.dataset.bound = "1";
    $("fm-area-est").onclick = estimate;
    $("fm-area-get").onclick = download;
    $("fm-area-cancel").onclick = cancel;
    $("fm-area-level").addEventListener("change", function () { last = null; $("fm-area-get").disabled = true; say("Detail changed. Press ESTIMATE SIZE."); });
    $("fm-area-list").addEventListener("click", function (ev) {
      var b = ev.target.closest("button");
      if (!b) return;
      if (b.dataset.areaDel) remove(b.dataset.areaDel);
      else if (b.dataset.areaZoom) zoomTo(b.dataset.areaZoom);
    });
    map.on("moveend", function () {
      if (!last || job || !moved(last.box, viewBox())) return;
      last = null; $("fm-area-get").disabled = true; say("The map moved. Press ESTIMATE SIZE for the new view.");
    });
    render();
  }

  root.EXO = root.EXO || {};
  root.EXO.areas = Object.assign(api, { bind: bind, render: render });
})(typeof globalThis !== "undefined" ? globalThis : window);
