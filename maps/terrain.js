/* Terrarium elevation, hillshade, and contours.
   Online tiles come from /api/terrain (same origin). A vq copy uses tiles/terrarium. */
(function (root) {
  var cache = new Map();
  var MAX = 240;

  function key(z, x, y) {
    return z + "/" + x + "/" + y;
  }

  function urlFor(z, x, y) {
    if (root.EXO && root.EXO.offlineHost) return "tiles/terrarium/" + z + "/" + x + "/" + y + ".png";
    return "/api/terrain/" + z + "/" + x + "/" + y;
  }

  function decode(img) {
    var w = img.width;
    var h = img.height;
    var c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    var ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    var d = ctx.getImageData(0, 0, w, h).data;
    var elev = new Float32Array(w * h);
    for (var i = 0, p = 0; i < elev.length; i++, p += 4) {
      elev[i] = d[p] * 256 + d[p + 1] + d[p + 2] / 256 - 32768;
    }
    return { elev: elev, w: w, h: h };
  }

  async function load(z, x, y, signal) {
    var n = 1 << z;
    if (z < 0 || z > 15 || x < 0 || y < 0 || x >= n || y >= n) return null;
    var k = key(z, x, y);
    if (cache.has(k)) return cache.get(k);
    if (root.EXO && root.EXO.dem && root.EXO.dem.record) {
      var demRec = await root.EXO.dem.record(z, x, y);
      if (demRec) {
        cache.set(k, demRec);
        if (cache.size > MAX) cache.delete(cache.keys().next().value);
        return demRec;
      }
      return null;
    }
    var urls = [];
    if (root.EXO && root.EXO.offlineHost) urls.push(urlFor(z, x, y));
    urls.push("/api/terrain/" + z + "/" + x + "/" + y);
    var res = null;
    for (var u = 0; u < urls.length; u++) {
      try {
        var attempt = await fetch(urls[u], { signal: signal });
        if (attempt.ok) { res = attempt; break; }
      } catch (err) {}
    }
    if (!res) return null;
    var blob = await res.blob();
    var bmp = await createImageBitmap(blob);
    var rec = decode(bmp);
    bmp.close && bmp.close();
    cache.set(k, rec);
    if (cache.size > MAX) cache.delete(cache.keys().next().value);
    return rec;
  }

  function latOfY(z, y) {
    var n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function cellSize(z, y) {
    var lat = latOfY(z, y + 0.5);
    return 156543.03392804097 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z);
  }

  function shadeGrid(elev, w, h, cell, contrast) {
    var rgba = new Uint8ClampedArray(w * h * 4);
    var alt = 45 * Math.PI / 180;
    var az = 315 * Math.PI / 180;
    var cAlt = Math.cos(alt);
    var sAlt = Math.sin(alt);
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = y * w + x;
        var a = elev[i - w - 1], b = elev[i - w], c = elev[i - w + 1];
        var d = elev[i - 1], f = elev[i + 1];
        var g = elev[i + w - 1], hh = elev[i + w], ii = elev[i + w + 1];
        var dzdx = ((c + 2 * f + ii) - (a + 2 * d + g)) / (8 * cell);
        var dzdy = ((g + 2 * hh + ii) - (a + 2 * b + c)) / (8 * cell);
        var slope = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy));
        var aspect = Math.atan2(dzdy, -dzdx);
        var hs = cAlt * Math.cos(slope) + sAlt * Math.sin(slope) * Math.cos(az - aspect);
        if (hs < 0) hs = 0;
        hs = 0.5 + (hs - 0.5) * contrast;
        if (hs < 0) hs = 0;
        if (hs > 1) hs = 1;
        var p = i * 4;
        rgba[p] = 28 + hs * 210;
        rgba[p + 1] = 26 + hs * 198;
        rgba[p + 2] = 20 + hs * 176;
        rgba[p + 3] = 255;
      }
    }
    return rgba;
  }

  function pngFromRgba(w, h, rgba) {
    var c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    var ctx = c.getContext("2d", { willReadFrequently: true });
    var img = ctx.createImageData(w, h);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
    return new Promise(function (resolve) {
      c.toBlob(async function (blob) {
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, "image/png");
    });
  }

  async function hillshadePng(z, x, y, signal) {
    var rec = await load(z, x, y, signal);
    if (!rec) return null;
    if (root.EXO && root.EXO.hill === "multi") return pngFromRgba(rec.w, rec.h, multiShade(rec.elev, rec.w, rec.h, tileCell(z, y, rec.w)));
    var contrast = (root.EXO && root.EXO.hill === "sharp") ? 1.35 : 0.85;
    var rgba = shadeGrid(rec.elev, rec.w, rec.h, cellSize(z, y), contrast);
    return pngFromRgba(rec.w, rec.h, rgba);
  }

  /* Slope in degrees per pixel. Edge pixels reuse the nearest row or column, so tiles meet without seams. */
  function slopeGrid(elev, w, h, cell) {
    var out = new Float32Array(w * h);
    for (var y = 0; y < h; y++) {
      var y0 = y > 0 ? y - 1 : y;
      var y1 = y < h - 1 ? y + 1 : y;
      for (var x = 0; x < w; x++) {
        var x0 = x > 0 ? x - 1 : x;
        var x1 = x < w - 1 ? x + 1 : x;
        var dx = (elev[y * w + x1] - elev[y * w + x0]) / ((x1 - x0) * cell);
        var dy = (elev[y1 * w + x] - elev[y0 * w + x]) / ((y1 - y0) * cell);
        out[y * w + x] = Math.atan(Math.sqrt(dx * dx + dy * dy)) * 180 / Math.PI;
      }
    }
    return out;
  }

  /* Slope-angle classes, the bands avalanche courses teach. Under 27 degrees stays clear. */
  var SLOPE_CLASSES = [
    { min: 27, max: 30, color: [242, 209, 74], label: "27–30°" },
    { min: 30, max: 35, color: [245, 140, 20], label: "30–35°" },
    { min: 35, max: 40, color: [214, 48, 32], label: "35–40°" },
    { min: 40, max: 45, color: [128, 22, 22], label: "40–45°" },
    { min: 45, max: 91, color: [24, 24, 24], label: "over 45°" },
  ];

  function slopeClass(deg) {
    for (var i = SLOPE_CLASSES.length - 1; i >= 0; i--) if (deg >= SLOPE_CLASSES[i].min) return i;
    return -1;
  }

  function slopeRgba(deg, w, h) {
    var rgba = new Uint8ClampedArray(w * h * 4);
    for (var i = 0; i < w * h; i++) {
      var k = slopeClass(deg[i]);
      if (k < 0) continue;
      var c = SLOPE_CLASSES[k].color;
      rgba[i * 4] = c[0];
      rgba[i * 4 + 1] = c[1];
      rgba[i * 4 + 2] = c[2];
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }

  /* Multi-directional hillshade: four lights 45 degrees up, from the southwest, west, northwest, and north.
     Northwest is weighted 0.4 and the others 0.2, so no slope falls into a single light's shadow. */
  var LIGHTS = [[225, 0.2], [270, 0.2], [315, 0.4], [360, 0.2]].map(function (l) {
    return [(450 - l[0]) % 360 * Math.PI / 180, l[1]];
  });

  function multiShade(elev, w, h, cell) {
    var rgba = new Uint8ClampedArray(w * h * 4);
    var alt = 45 * Math.PI / 180;
    var cAlt = Math.cos(alt);
    var sAlt = Math.sin(alt);
    for (var y = 0; y < h; y++) {
      var y0 = y > 0 ? y - 1 : y;
      var y1 = y < h - 1 ? y + 1 : y;
      for (var x = 0; x < w; x++) {
        var x0 = x > 0 ? x - 1 : x;
        var x1 = x < w - 1 ? x + 1 : x;
        var dzdx = (elev[y * w + x1] - elev[y * w + x0]) / ((x1 - x0) * cell);
        var dzdy = (elev[y1 * w + x] - elev[y0 * w + x]) / ((y1 - y0) * cell);
        var slope = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy));
        var aspect = Math.atan2(dzdy, -dzdx);
        var v = 0;
        for (var k = 0; k < LIGHTS.length; k++) {
          var hs = cAlt * Math.cos(slope) + sAlt * Math.sin(slope) * Math.cos(LIGHTS[k][0] - aspect);
          v += LIGHTS[k][1] * (hs < 0 ? 0 : hs);
        }
        var p = (y * w + x) * 4;
        rgba[p] = 28 + v * 210;
        rgba[p + 1] = 26 + v * 198;
        rgba[p + 2] = 20 + v * 176;
        rgba[p + 3] = 255;
      }
    }
    return rgba;
  }

  function tileCell(z, y, w) {
    return cellSize(z, y) * 256 / (w || 256);
  }

  async function slopePng(z, x, y, signal) {
    var rec = await load(z, x, y, signal);
    if (!rec) return null;
    return pngFromRgba(rec.w, rec.h, slopeRgba(slopeGrid(rec.elev, rec.w, rec.h, tileCell(z, y, rec.w)), rec.w, rec.h));
  }

  /* Heavy tile work runs in its own short tasks so the page can paint and respond between tiles. */
  function yieldMain() {
    if (root.scheduler && root.scheduler.yield) return root.scheduler.yield();
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  function intervalFor(z) {
    var mode = (root.EXO && root.EXO.contours) || "full";
    if (mode === "off") return 0;
    var base = z >= 14 ? 20 : z >= 12 ? 40 : z >= 10 ? 80 : z >= 8 ? 200 : 500;
    if (mode === "sparse") base *= 2;
    return base;
  }

  /* Marching squares, one pass over the cells. A cell has a contour line at level L exactly when its lowest
     corner is below L and its highest is at or above L, so each cell is visited once and only the levels
     that cross it do any work. The lines drawn are the same as testing every level against every cell. */
  function* contourSteps(ctx, elev, w, h, interval) {
    var min = Infinity;
    var max = -Infinity;
    for (var i = 0; i < elev.length; i++) {
      var v = elev[i];
      if (v < -500) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (!isFinite(min)) return;
    var level0 = Math.ceil(min / interval) * interval;
    var count = Math.floor((max - level0) / interval) + 1;
    if (count < 1) return;
    var paths = new Array(count);
    for (var k = 0; k < count; k++) paths[k] = [];
    for (var y = 0; y < h - 1; y++) {
      if ((y & 15) === 15) yield;
      for (var x = 0; x < w - 1; x++) {
        var i00 = y * w + x;
        var v00 = elev[i00];
        var v10 = elev[i00 + 1];
        var v11 = elev[i00 + w + 1];
        var v01 = elev[i00 + w];
        if (v00 < -500 || v10 < -500 || v11 < -500 || v01 < -500) continue;
        var lo = v00 < v10 ? v00 : v10;
        var hi = v00 < v10 ? v10 : v00;
        if (v11 < lo) lo = v11; else if (v11 > hi) hi = v11;
        if (v01 < lo) lo = v01; else if (v01 > hi) hi = v01;
        if (lo === hi) continue;
        var first = Math.floor((lo - level0) / interval) + 1;
        if (first < 0) first = 0;
        var last = Math.floor((hi - level0) / interval);
        if (last >= count) last = count - 1;
        for (var n = first; n <= last; n++) {
          var level = level0 + n * interval;
          var idx = (v00 >= level ? 1 : 0) | (v10 >= level ? 2 : 0) | (v11 >= level ? 4 : 0) | (v01 >= level ? 8 : 0);
          if (idx === 0 || idx === 15) continue;
          var ex = x + (level - v00) / (v10 - v00 || 1), ey = y;
          var rx = x + 1, ry = y + (level - v10) / (v11 - v10 || 1);
          var bx = x + (level - v01) / (v11 - v01 || 1), by = y + 1;
          var lx = x, ly = y + (level - v00) / (v01 - v00 || 1);
          var out = paths[n];
          switch (idx) {
            case 1: case 14: out.push(lx, ly, ex, ey); break;
            case 2: case 13: out.push(ex, ey, rx, ry); break;
            case 3: case 12: out.push(lx, ly, rx, ry); break;
            case 4: case 11: out.push(rx, ry, bx, by); break;
            case 5: case 10: out.push(lx, ly, ex, ey, rx, ry, bx, by); break;
            case 6: case 9: out.push(ex, ey, bx, by); break;
            case 7: case 8: out.push(lx, ly, bx, by); break;
          }
        }
      }
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (var m = 0; m < count; m++) {
      var pts = paths[m];
      if (!pts.length) continue;
      var lv = level0 + m * interval;
      var major = Math.round(lv / interval) % 5 === 0;
      ctx.beginPath();
      ctx.strokeStyle = major ? "#5c3418" : "#8a5a32";
      ctx.lineWidth = major ? 1.6 : 0.8;
      ctx.globalAlpha = 0.9;
      for (var q = 0; q < pts.length; q += 4) {
        ctx.moveTo(pts[q], pts[q + 1]);
        ctx.lineTo(pts[q + 2], pts[q + 3]);
      }
      ctx.stroke();
      yield;
    }
  }

  /* Same drawing, run to the end in one go. */
  function drawContours(ctx, elev, w, h, interval) {
    var steps = contourSteps(ctx, elev, w, h, interval);
    while (!steps.next().done);
  }

  /* Same drawing, handing the thread back every few milliseconds so a tile never holds it for long. */
  async function drawContoursYielding(ctx, elev, w, h, interval) {
    var steps = contourSteps(ctx, elev, w, h, interval);
    var t0 = performance.now();
    while (!steps.next().done) {
      if (performance.now() - t0 > 6) { await yieldMain(); t0 = performance.now(); }
    }
  }

  /* Contour tiles are decoded, traced and encoded in a worker so the page stays free for the map and the HUD.
     No worker, no OffscreenCanvas, or a worker that fails: the same drawing runs on the page below. */
  var cw = null;
  var cwBroken = false;
  var cwId = 0;
  var cwPending = new Map();
  function contourWorker() {
    if (cwBroken || cw) return cw;
    if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") { cwBroken = true; return null; }
    if (!root.EXO || !root.EXO.dem || !root.EXO.dem.blob || root.EXO.offlineHost) return null;
    try {
      cw = new Worker("/maps/contour-worker.js?v=1");
      cw.onmessage = function (e) {
        var p = cwPending.get(e.data.id);
        if (!p) return;
        cwPending.delete(e.data.id);
        if (e.data.png) p.resolve(new Uint8Array(e.data.png));
        else p.reject(new Error(e.data.error || "contour worker"));
      };
      cw.onerror = function () {
        cwBroken = true;
        cw = null;
        cwPending.forEach(function (p) { p.reject(new Error("contour worker failed")); });
        cwPending.clear();
      };
    } catch (err) { cwBroken = true; cw = null; }
    return cw;
  }
  async function contourInWorker(z, x, y, interval) {
    var w = contourWorker();
    if (!w) return undefined;
    var blob = await root.EXO.dem.blob(z, x, y);
    if (!blob) return null;
    return new Promise(function (resolve, reject) {
      var id = ++cwId;
      cwPending.set(id, { resolve: resolve, reject: reject });
      w.postMessage({ id: id, blob: blob, interval: interval });
    });
  }

  async function contourPng(z, x, y, signal) {
    var interval = intervalFor(z);
    if (!interval) return null;
    var n = 1 << z;
    if (z >= 0 && z <= 15 && x >= 0 && y >= 0 && x < n && y < n) {
      try {
        var viaWorker = await contourInWorker(z, x, y, interval);
        if (viaWorker !== undefined) return viaWorker;
      } catch (err) { /* fall back to the page */ }
    }
    var rec = await load(z, x, y, signal);
    if (!rec) return null;
    await yieldMain();
    var c = document.createElement("canvas");
    c.width = rec.w;
    c.height = rec.h;
    await drawContoursYielding(c.getContext("2d", { willReadFrequently: true }), rec.elev, rec.w, rec.h, interval);
    return new Promise(function (resolve) {
      c.toBlob(async function (blob) {
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, "image/png");
    });
  }

  async function sample(lat, lon, zoom) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat > 85 || lat < -85 || lon > 180 || lon < -180) return null;
    var z = Number.isInteger(zoom) && zoom >= 6 && zoom <= 14 ? zoom : 14;
    var n = Math.pow(2, z);
    var xf = (lon + 180) / 360 * n;
    var s = Math.sin(lat * Math.PI / 180);
    var yf = (1 - Math.log((1 + s) / (1 - s)) / (2 * Math.PI)) / 2 * n;
    var rec = await load(z, Math.floor(xf), Math.floor(yf));
    if (!rec) return null;
    var ix = Math.min(rec.w - 1, Math.max(0, Math.floor((xf - Math.floor(xf)) * rec.w)));
    var iy = Math.min(rec.h - 1, Math.max(0, Math.floor((yf - Math.floor(yf)) * rec.h)));
    var elev = rec.elev[iy * rec.w + ix];
    if (!Number.isFinite(elev) || elev < -500 || elev > 9000) return null;
    return elev;
  }

  function tilesForBbox(z, west, south, east, north) {
    var n = Math.pow(2, z);
    function xOf(lon) { return (lon + 180) / 360 * n; }
    function yOf(lat) {
      var s = Math.sin(lat * Math.PI / 180);
      return (1 - Math.log((1 + s) / (1 - s)) / (2 * Math.PI)) / 2 * n;
    }
    var x0 = Math.max(0, Math.floor(xOf(west)));
    var x1 = Math.min(n - 1, Math.floor(xOf(east)));
    var y0 = Math.max(0, Math.floor(yOf(north)));
    var y1 = Math.min(n - 1, Math.floor(yOf(south)));
    var out = [];
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) out.push([z, x, y]);
    }
    return out;
  }

  root.EXO = root.EXO || {};
  root.EXO.terrain = {
    load: load,
    hillshadePng: hillshadePng,
    contourPng: contourPng,
    shadeGrid: shadeGrid,
    drawContours: drawContours,
    drawContoursYielding: drawContoursYielding,
    sample: sample,
    tilesForBbox: tilesForBbox,
    cellSize: cellSize,
    intervalFor: intervalFor,
    slopePng: slopePng,
    slopeGrid: slopeGrid,
    slopeRgba: slopeRgba,
    slopeClass: slopeClass,
    multiShade: multiShade,
    SLOPE_CLASSES: SLOPE_CLASSES,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.EXO.terrain;
})(typeof globalThis !== "undefined" ? globalThis : this);
