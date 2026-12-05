/* Letter-page render and a small JPEG PDF writer. */
(function (root) {
  var DPI = 120;

  function mm(v) {
    return v * DPI / 25.4;
  }

  function pagePx(orient) {
    var wmm = orient === "landscape" ? 279.4 : 215.9;
    var hmm = orient === "landscape" ? 215.9 : 279.4;
    return { w: Math.round(mm(wmm)), h: Math.round(mm(hmm)), wmm: wmm, hmm: hmm };
  }

  function bilinear(sheet, fx, fy) {
    var lat = sheet.sw.lat * (1 - fx) * (1 - fy) + sheet.se.lat * fx * (1 - fy) + sheet.nw.lat * (1 - fx) * fy + sheet.ne.lat * fx * fy;
    var lon = sheet.sw.lon * (1 - fx) * (1 - fy) + sheet.se.lon * fx * (1 - fy) + sheet.nw.lon * (1 - fx) * fy + sheet.ne.lon * fx * fy;
    return { lat: lat, lon: lon };
  }

  function tileXY(z, lon, lat) {
    var n = Math.pow(2, z);
    var x = (lon + 180) / 360 * n;
    var s = Math.sin(lat * Math.PI / 180);
    var y = (1 - Math.log((1 + s) / (1 - s)) / (2 * Math.PI)) / 2 * n;
    return { x: x, y: y };
  }

  async function sampleSheet(sheet, z) {
    var box = root.EXO.sheets.bbox(sheet);
    var tiles = root.EXO.terrain.tilesForBbox(z, box[0], box[1], box[2], box[3]);
    var loaded = new Map();
    for (var i = 0; i < tiles.length; i++) {
      var t = tiles[i];
      var rec = await root.EXO.terrain.load(t[0], t[1], t[2]);
      if (rec) loaded.set(t[0] + "/" + t[1] + "/" + t[2], rec);
    }
    var paper = root.EXO.sheets.paper(sheet.scale, sheet.orient);
    var w = paper.neatWpx;
    var h = paper.neatHpx;
    var elev = new Float32Array(w * h);
    elev.fill(-9999);
    for (var py = 0; py < h; py++) {
      var fy = 1 - (py + 0.5) / h;
      for (var px = 0; px < w; px++) {
        var ll = bilinear(sheet, (px + 0.5) / w, fy);
        var xy = tileXY(z, ll.lon, ll.lat);
        var xi = Math.floor(xy.x);
        var yi = Math.floor(xy.y);
        var rec = loaded.get(z + "/" + xi + "/" + yi);
        if (!rec) continue;
        var sx = Math.max(0, Math.min(rec.w - 1, Math.floor((xy.x - xi) * rec.w)));
        var sy = Math.max(0, Math.min(rec.h - 1, Math.floor((xy.y - yi) * rec.h)));
        elev[py * w + px] = rec.elev[sy * rec.w + sx];
      }
    }
    return { elev: elev, w: w, h: h };
  }

  function zoomFor(scale) {
    var mpp = scale * 0.0254 / DPI;
    var z = Math.log2(156543.03392 / mpp);
    return Math.max(8, Math.min(15, Math.round(z)));
  }

  function drawGrid(ctx, sheet, ox, oy, w, h) {
    var spacing = sheet.scale >= 250000 ? 10000 : sheet.scale >= 100000 ? 2000 : 1000;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, w, h);
    ctx.clip();
    ctx.strokeStyle = "rgba(20, 28, 36, 0.72)";
    ctx.fillStyle = "#14202a";
    ctx.font = "11px ui-monospace, monospace";
    ctx.lineWidth = 1;
    function pt(e, n) {
      var ll = root.EXO.mgrs.utmInverse(sheet.zone, sheet.hemi, e, n);
      var dx = (e - sheet.e0) / sheet.wM;
      var dy = (n - sheet.n0) / sheet.hM;
      return { x: ox + dx * w, y: oy + (1 - dy) * h, ll: ll };
    }
    for (var e = sheet.e0; e <= sheet.e0 + sheet.wM + 0.1; e += spacing) {
      ctx.beginPath();
      var a = pt(e, sheet.n0);
      ctx.moveTo(a.x, a.y);
      var b = pt(e, sheet.n0 + sheet.hM);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      var digits = String(Math.round(e) % 100000).padStart(5, "0").slice(0, 2);
      ctx.fillText(digits, a.x + 2, oy + h - 4);
    }
    for (var n = sheet.n0; n <= sheet.n0 + sheet.hM + 0.1; n += spacing) {
      ctx.beginPath();
      var c = pt(sheet.e0, n);
      ctx.moveTo(c.x, c.y);
      var d = pt(sheet.e0 + sheet.wM, n);
      ctx.lineTo(d.x, d.y);
      ctx.stroke();
      var nd = String(Math.round(n) % 100000).padStart(5, "0").slice(0, 2);
      ctx.fillText(nd, ox + 3, c.y - 3);
    }
    ctx.restore();
  }

  function routePixels(sheet, route, ox, oy, w, h) {
    var empty = { marked: false, runs: [], marks: [] };
    if (!route || route.length < 2 || !root.EXO.measure || !root.EXO.measure.sheetRoute || !root.EXO.mgrs) return empty;
    if (!sheet || !Number.isFinite(sheet.e0) || !Number.isFinite(sheet.n0) || !Number.isFinite(sheet.wM) || !Number.isFinite(sheet.hM) || sheet.wM <= 0 || sheet.hM <= 0) return empty;
    var box = {
      minX: sheet.e0,
      minY: sheet.n0,
      maxX: sheet.e0 + sheet.wM,
      maxY: sheet.n0 + sheet.hM,
    };
    var hit = root.EXO.measure.sheetRoute(route, sheet.zone, box, function (lat, lon, zone) {
      return root.EXO.mgrs.utm(lat, lon, zone);
    });
    function px(p) {
      return {
        x: ox + (p.x - sheet.e0) / sheet.wM * w,
        y: oy + (1 - (p.y - sheet.n0) / sheet.hM) * h,
      };
    }
    var runs = hit.runs.map(function (run) { return run.map(px); });
    var marks = hit.marks.map(function (p) {
      var q = px(p);
      q.n = p.n;
      return q;
    });
    return { marked: runs.length > 0 || marks.length > 0, runs: runs, marks: marks };
  }

  function drawRoute(ctx, sheet, route, ox, oy, w, h) {
    var hit = routePixels(sheet, route, ox, oy, w, h);
    if (!hit.marked) return false;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, w, h);
    ctx.clip();
    ctx.strokeStyle = "#9a3412";
    ctx.fillStyle = "#9a3412";
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    hit.runs.forEach(function (run) {
      if (run.length < 2) return;
      ctx.beginPath();
      run.forEach(function (p, idx) {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    });
    ctx.font = "bold 13px ui-monospace, monospace";
    hit.marks.forEach(function (p) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f4efe4";
      ctx.fillText(String(p.n), p.x + 7, p.y - 6);
      ctx.fillStyle = "#9a3412";
    });
    ctx.restore();
    return true;
  }

  function drawScan(ctx, sheet, scan, ox, oy, w, h) {
    if (!scan || !scan.canvas || !scan.corners || !root.EXO.topo || !root.EXO.topo.locate) return false;
    if (!sheet || !sheet.nw || !sheet.ne || !sheet.se || !sheet.sw) return false;
    var ring = [sheet.nw, sheet.ne, sheet.se, sheet.sw];
    var pts = [];
    for (var i = 0; i < ring.length; i++) {
      var hit = root.EXO.topo.locate(scan.corners, scan.canvas.width, scan.canvas.height, ring[i].lon, ring[i].lat);
      if (!hit) return false;
      pts.push(hit);
    }
    var xs = pts.map(function (p) { return p[0]; });
    var ys = pts.map(function (p) { return p[1]; });
    var x0 = Math.min.apply(null, xs);
    var y0 = Math.min.apply(null, ys);
    var x1 = Math.max.apply(null, xs);
    var y1 = Math.max.apply(null, ys);
    if (!(x1 > x0) || !(y1 > y0)) return false;
    var sx = Math.max(0, x0);
    var sy = Math.max(0, y0);
    var ex = Math.min(scan.canvas.width, x1);
    var ey = Math.min(scan.canvas.height, y1);
    var sw = ex - sx;
    var sh = ey - sy;
    if (sw < 2 || sh < 2) return false;
    var destX = ox + (sx - x0) / (x1 - x0) * w;
    var destY = oy + (sy - y0) / (y1 - y0) * h;
    var destW = sw / (x1 - x0) * w;
    var destH = sh / (y1 - y0) * h;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, w, h);
    ctx.clip();
    ctx.drawImage(scan.canvas, sx, sy, sw, sh, destX, destY, destW, destH);
    ctx.restore();
    return true;
  }

  function drawBar(ctx, x, y, px, label) {
    ctx.fillStyle = "#14202a";
    ctx.fillRect(x, y, px, 6);
    ctx.fillRect(x, y - 4, 1.5, 10);
    ctx.fillRect(x + px, y - 4, 1.5, 10);
    ctx.font = "12px ui-monospace, monospace";
    ctx.fillText(label, x + px + 6, y + 8);
  }

  async function magDecl(lat, lon) {
    /* NOAA now returns 400 "key parameter is missing or it is wrong" without a
       key. Do not invent one; skip the unauthenticated fetch so the console
       stays quiet and the HUD keeps MAG — CHART. */
    var key = (root.EXO && (root.EXO.NOAA_KEY || root.EXO.noaaKey)) || "";
    if (!key) return null;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 1800);
    try {
      var now = new Date();
      var url = "https://www.ngdc.noaa.gov/geomag-web/calculators/calculateDeclination?lat1="
        + encodeURIComponent(lat.toFixed(4)) + "&lon1=" + encodeURIComponent(lon.toFixed(4))
        + "&model=WMM&startYear=" + now.getUTCFullYear()
        + "&startMonth=" + (now.getUTCMonth() + 1)
        + "&startDay=" + now.getUTCDate()
        + "&resultFormat=json&key=" + encodeURIComponent(key);
      var res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return null;
      var data = await res.json();
      var row = data && data.result && data.result[0];
      var d = row && Number(row.declination);
      return Number.isFinite(d) ? d : null;
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function page(sheet, opts) {
    opts = opts || {};
    var paper = root.EXO.sheets.paper(sheet.scale, sheet.orient);
    var frame = pagePx(sheet.orient);
    var canvas = document.createElement("canvas");
    canvas.width = frame.w;
    canvas.height = frame.h;
    var ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f4efe4";
    ctx.fillRect(0, 0, frame.w, frame.h);
    var ox = Math.round((frame.w - paper.neatWpx) / 2);
    var oy = Math.round(mm(sheet.orient === "landscape" ? 12 : 14));
    ctx.fillStyle = "#d9d0bc";
    ctx.fillRect(ox, oy, paper.neatWpx, paper.neatHpx);

    var z = zoomFor(sheet.scale);
    try {
      var grid = await sampleSheet(sheet, z);
      var cell = sheet.wM / paper.neatWpx;
      var contrast = opts.hill === "off" ? 0 : opts.hill === "sharp" ? 1.3 : 0.9;
      if (contrast) {
        var rgba = root.EXO.terrain.shadeGrid(grid.elev, grid.w, grid.h, cell, contrast);
        var img = ctx.createImageData(grid.w, grid.h);
        img.data.set(rgba);
        var tmp = document.createElement("canvas");
        tmp.width = grid.w;
        tmp.height = grid.h;
        tmp.getContext("2d").putImageData(img, 0, 0);
        ctx.drawImage(tmp, ox, oy);
      }
      if (opts.shot) ctx.drawImage(opts.shot, ox, oy, paper.neatWpx, paper.neatHpx);
      if (!opts.shot && opts.contours !== "off") {
        var cnv = document.createElement("canvas");
        cnv.width = grid.w;
        cnv.height = grid.h;
        var interval = sheet.scale >= 250000 ? 100 : sheet.scale >= 100000 ? 40 : sheet.scale >= 48000 ? 20 : 10;
        if (opts.contours === "sparse") interval *= 2;
        root.EXO.terrain.drawContours(cnv.getContext("2d"), grid.elev, grid.w, grid.h, interval);
        ctx.drawImage(cnv, ox, oy);
      }
    } catch (err) {
      ctx.fillStyle = "#6b5344";
      ctx.font = "14px ui-monospace, monospace";
      ctx.fillText("TERRAIN TILE MISSING", ox + 12, oy + 24);
    }

    var scanMarked = drawScan(ctx, sheet, opts.scan, ox, oy, paper.neatWpx, paper.neatHpx);
    canvas.exoScan = scanMarked;
    if (opts.layers !== false) drawGrid(ctx, sheet, ox, oy, paper.neatWpx, paper.neatHpx);
    ctx.strokeStyle = "#14202a";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox + 0.5, oy + 0.5, paper.neatWpx - 1, paper.neatHpx - 1);
    var routeMarked = drawRoute(ctx, sheet, opts.route, ox, oy, paper.neatWpx, paper.neatHpx);
    canvas.exoRoute = routeMarked;

    var conv = root.EXO.mgrs.convergence(sheet.mid.lat, sheet.mid.lon, sheet.zone);
    var mag = await magDecl(sheet.mid.lat, sheet.mid.lon);
    ctx.fillStyle = "#14202a";
    ctx.font = "bold 15px ui-monospace, monospace";
    var textY = oy + paper.neatHpx + mm(6);
    ctx.fillText("EXOPACE FIELD MAP", mm(8), textY);
    ctx.font = "12px ui-monospace, monospace";
    var lines = [
      sheet.name + "  ·  ZONE " + sheet.zone + sheet.hemi + "  ·  1:" + sheet.scale.toLocaleString("en-US"),
    ];
    if (sheet.quadName) lines.push((sheet.tileLabel || "TILE") + " OF " + sheet.quadName);
    if (sheet.adjoinLines) {
      sheet.adjoinLines.forEach(function (line) {
        if (line) lines.push(line);
      });
    }
    lines.push("WGS84  ·  GRID " + (conv >= 0 ? "+" : "") + conv.toFixed(2) + "° TO TRUE");
    lines.push(mag == null ? "MAG — SET FROM A CURRENT CHART" : "MAG DECLINATION " + (mag >= 0 ? "+" : "") + mag.toFixed(1) + "° (WMM)");
    if (scanMarked && opts.scan && opts.scan.year) lines.push("USGS SCAN " + opts.scan.year + " IN THE NEATLINE");
    if (routeMarked) lines.push("ROUTE MARKED ON THIS PAGE");
    lines.push("OSM © CONTRIBUTORS  ·  AWS TERRAIN TILES  ·  PRINT ACTUAL SIZE");
    for (var i = 0; i < lines.length; i++) ctx.fillText(lines[i], mm(8), textY + 16 + i * 15);

    var kmPx = mm(1000 / sheet.scale * 1000);
    var checkPx = mm(100);
    var checkM = sheet.scale * 0.1;
    var barY = frame.h - mm(10);
    drawBar(ctx, mm(8), barY, kmPx, opts.units === "imperial" ? "0.62 MI" : "1 KM");
    var checkLabel = opts.units === "imperial"
      ? (checkM / 1609.344).toFixed(2) + " MI"
      : (checkM / 1000).toFixed(checkM >= 1000 ? 1 : 2) + " KM";
    drawBar(ctx, mm(8) + kmPx + mm(28), barY, checkPx, "100 mm = " + checkLabel);
    return canvas;
  }

  function jpegSize(bytes) {
    var i = 2;
    while (i < bytes.length - 9) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      var marker = bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8] };
      }
      if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
      var len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (len < 2) break;
      i += 2 + len;
    }
    throw new Error("jpeg size");
  }

  function pdf(pages) {
    var enc = new TextEncoder();
    var parts = [];
    var size = 0;
    function push(bytes) {
      parts.push(bytes);
      size += bytes.length;
    }
    function str(s) { push(enc.encode(s)); }
    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]));
    var offsets = [0];
    var nObj = 2 + pages.length * 3;
    function obj(n, body, stream) {
      offsets[n] = size;
      str(n + " 0 obj\n");
      if (stream) {
        str(body + "\nstream\n");
        push(stream);
        str("\nendstream\nendobj\n");
      } else {
        str(body + "\nendobj\n");
      }
    }
    var kids = [];
    for (var i = 0; i < pages.length; i++) kids.push((3 + i * 3) + " 0 R");
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, "<< /Type /Pages /Count " + pages.length + " /Kids [" + kids.join(" ") + "] >>");
    for (var p = 0; p < pages.length; p++) {
      var jpeg = pages[p].jpeg;
      var dim = jpegSize(jpeg);
      var landscape = pages[p].landscape;
      var pw = landscape ? 792 : 612;
      var ph = landscape ? 612 : 792;
      var pageObj = 3 + p * 3;
      var contentObj = pageObj + 1;
      var imageObj = pageObj + 2;
      obj(pageObj, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + pw + " " + ph + "] /Contents " + contentObj + " 0 R /Resources << /XObject << /Im" + p + " " + imageObj + " 0 R >> >> >>");
      var content = "q " + pw + " 0 0 " + ph + " 0 0 cm /Im" + p + " Do Q\n";
      var contentBytes = enc.encode(content);
      obj(contentObj, "<< /Length " + contentBytes.length + " >>", contentBytes);
      obj(imageObj, "<< /Type /XObject /Subtype /Image /Width " + dim.w + " /Height " + dim.h + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>", jpeg);
    }
    var xref = size;
    str("xref\n0 " + (nObj + 1) + "\n");
    str("0000000000 65535 f \n");
    for (var o = 1; o <= nObj; o++) {
      str(String(offsets[o]).padStart(10, "0") + " 00000 n \n");
    }
    str("trailer << /Size " + (nObj + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF");
    var out = new Uint8Array(size);
    var at = 0;
    for (var k = 0; k < parts.length; k++) {
      out.set(parts[k], at);
      at += parts[k].length;
    }
    return out;
  }

  /* ROUTE PROFILE page for the PDF: elevation chart, totals and one row per leg, on landscape letter.
     spec: { title, summary: [lines], samples: [{d, elev}], stats, units, legs: [[cells]], source } */
  function routePage(spec) {
    var frame = pagePx("landscape");
    var canvas = document.createElement("canvas");
    canvas.width = frame.w;
    canvas.height = frame.h;
    var ctx = canvas.getContext("2d");
    var imperial = spec.units === "imperial";
    function ev(m) { return Math.round(imperial ? m * 3.280839895 : m).toLocaleString("en-US") + (imperial ? " FT" : " M"); }
    function dist(m) { return root.EXO.measure.formatDistance(m, spec.units); }
    ctx.fillStyle = "#f4efe4";
    ctx.fillRect(0, 0, frame.w, frame.h);
    var x0 = mm(14), y = mm(16);
    ctx.fillStyle = "#14202a";
    ctx.font = "bold 18px ui-monospace, monospace";
    ctx.fillText("EXOPACE FIELD MAP  ·  ROUTE PROFILE", x0, y);
    ctx.font = "13px ui-monospace, monospace";
    (spec.summary || []).forEach(function (line, i) { ctx.fillText(line, x0, y + mm(6) + i * 17); });
    var cx = x0 + mm(18), cy = y + mm(8) + (spec.summary || []).length * 17, cw = frame.w - cx - mm(14), ch = mm(80);
    var st = spec.stats;
    var known = (spec.samples || []).filter(function (p) { return Number.isFinite(p.elev); });
    ctx.strokeStyle = "#14202a";
    ctx.lineWidth = 1;
    ctx.strokeRect(cx + 0.5, cy + 0.5, cw, ch);
    if (st && known.length > 1) {
      var span = Math.max(10, st.max - st.min), lo = st.min - span * 0.08, hi = st.max + span * 0.08, total = st.distanceM;
      var px = function (d) { return cx + cw * d / total; };
      var py = function (e) { return cy + ch * (1 - (e - lo) / (hi - lo)); };
      ctx.font = "11px ui-monospace, monospace";
      ctx.textAlign = "right";
      [st.max, (st.max + st.min) / 2, st.min].forEach(function (e) {
        ctx.strokeStyle = "rgba(20,32,42,0.25)";
        ctx.beginPath(); ctx.moveTo(cx, py(e)); ctx.lineTo(cx + cw, py(e)); ctx.stroke();
        ctx.fillText(ev(e), cx - 6, py(e) + 4);
      });
      ctx.textAlign = "center";
      for (var k = 0; k <= 4; k++) ctx.fillText(dist(total * k / 4), cx + cw * k / 4, cy + ch + 15);
      ctx.textAlign = "left";
      ctx.beginPath();
      known.forEach(function (p, i) { if (i) ctx.lineTo(px(p.d), py(p.elev)); else ctx.moveTo(px(p.d), py(p.elev)); });
      ctx.lineTo(px(known[known.length - 1].d), cy + ch);
      ctx.lineTo(px(known[0].d), cy + ch);
      ctx.closePath();
      ctx.fillStyle = "rgba(139,94,60,0.28)";
      ctx.fill();
      ctx.beginPath();
      known.forEach(function (p, i) { if (i) ctx.lineTo(px(p.d), py(p.elev)); else ctx.moveTo(px(p.d), py(p.elev)); });
      ctx.strokeStyle = "#6b3f1f";
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.fillStyle = "#6b5344";
      ctx.font = "14px ui-monospace, monospace";
      ctx.fillText("ELEVATION DID NOT LOAD · NO PROFILE ON THIS PAGE", cx + 14, cy + ch / 2);
    }
    var ty = cy + ch + mm(12);
    ctx.fillStyle = "#14202a";
    ctx.font = "bold 12px ui-monospace, monospace";
    var cols = [0, mm(16), mm(50), mm(110), mm(170), mm(204)];
    ["LEG", "DISTANCE", "FROM (MGRS)", "TO (MGRS)", "TRUE / GRID", "MAGNETIC"].forEach(function (h, i) { ctx.fillText(h, x0 + cols[i], ty); });
    ctx.font = "12px ui-monospace, monospace";
    var rows = spec.legs || [], max = Math.floor((frame.h - ty - mm(16)) / 16);
    rows.slice(0, max).forEach(function (r, j) { r.forEach(function (c, i) { ctx.fillText(String(c), x0 + cols[i], ty + 16 * (j + 1)); }); });
    if (rows.length > max) ctx.fillText("+ " + (rows.length - max) + " more legs: see the route GPX or KML.", x0, ty + 16 * (max + 1));
    ctx.font = "11px ui-monospace, monospace";
    ctx.fillText(spec.source || "", x0, frame.h - mm(8));
    return canvas;
  }

  root.EXO = root.EXO || {};
  root.EXO.print = { page: page, pdf: pdf, zoomFor: zoomFor, routePixels: routePixels, magDecl: magDecl, routePage: routePage };
})(typeof globalThis !== "undefined" ? globalThis : this);
