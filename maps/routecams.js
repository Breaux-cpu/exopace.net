/* Cameras along a route: public cameras from the EXOpace Cams catalogue (same-origin
   /api/cameras.geojson, the list the Mission CAMERAS layer already reads) that sit within a
   chosen distance of a line. The route is split into short pieces so each catalogue box stays
   small; only those boxes leave the page, never the route itself. */
(function (root) {
  var R = 6371.0088;
  var CHUNK_KM = 40;
  var MAX_CHUNKS = 12;
  var PER_BOX = 400;

  function rad(d) { return d * Math.PI / 180; }
  function distKm(a, b) {
    var dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /* line: [[lon, lat], ...]. Returns how far the point is from the line (offKm) and how far
     along the line its nearest spot is (alongKm). Flat-earth per segment, fine under ~50 km. */
  function nearest(line, pt) {
    var best = { offKm: Infinity, alongKm: 0 }, run = 0;
    for (var i = 0; i < line.length - 1; i++) {
      var a = line[i], b = line[i + 1];
      var k = Math.cos(rad((a[1] + b[1] + pt[1] * 2) / 4));
      var ax = a[0] * k, ay = a[1], bx = b[0] * k, by = b[1], px = pt[0] * k, py = pt[1];
      var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      var t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      var foot = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      var off = distKm(foot, pt);
      var seg = distKm(a, b);
      if (off < best.offKm) best = { offKm: off, alongKm: run + seg * t };
      run += seg;
    }
    if (line.length === 1) best = { offKm: distKm(line[0], pt), alongKm: 0 };
    return best;
  }

  function lengthKm(line) {
    var s = 0;
    for (var i = 0; i < line.length - 1; i++) s += distKm(line[i], line[i + 1]);
    return s;
  }

  /* Boxes "w,s,e,n" covering the line in pieces of about CHUNK_KM, each padded by bufferKm.
     Stops after MAX_CHUNKS pieces and says how much of the line that covered. */
  function boxes(line, bufferKm) {
    var out = [], total = lengthKm(line), covered = 0;
    var pts = [line[0]];
    for (var i = 1; i < line.length; i++) {
      var a = line[i - 1], b = line[i], seg = distKm(a, b), n = Math.max(1, Math.ceil(seg / 5));
      for (var j = 1; j <= n; j++) pts.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]);
    }
    var cur = [pts[0]], run = 0;
    function flush() {
      var w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      cur.forEach(function (p) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s = Math.min(s, p[1]); n = Math.max(n, p[1]); });
      var dLat = bufferKm / 111.32;
      var dLon = bufferKm / (111.32 * Math.max(0.05, Math.cos(rad(Math.max(Math.abs(s), Math.abs(n))))));
      out.push([w - dLon, Math.max(-89.9, s - dLat), e + dLon, Math.min(89.9, n + dLat)].map(function (v) { return Math.round(v * 1e4) / 1e4; }));
    }
    for (var k = 1; k < pts.length; k++) {
      var step = distKm(pts[k - 1], pts[k]);
      cur.push(pts[k]); run += step;
      if (run >= CHUNK_KM || k === pts.length - 1) {
        flush(); covered += run;
        if (out.length >= MAX_CHUNKS && k < pts.length - 1) break;
        cur = [pts[k]]; run = 0;
      }
    }
    if (pts.length === 1) flush();
    return { boxes: out, totalKm: total, coveredKm: Math.min(total, covered), cut: covered < total - 0.01 };
  }

  /* Features within bufferKm of the line, one per camera id, sorted from the start of the line. */
  function along(features, line, bufferKm, maxAlongKm) {
    var seen = {}, out = [];
    (features || []).forEach(function (f) {
      var c = f && f.geometry && f.geometry.coordinates;
      var p = (f && f.properties) || {};
      var id = String(p.id || f.id || "");
      if (!id || seen[id] || !c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return;
      var n = nearest(line, c);
      if (n.offKm > bufferKm) return;
      if (maxAlongKm != null && n.alongKm > maxAlongKm + bufferKm) return;
      seen[id] = 1;
      out.push({ id: id, lon: c[0], lat: c[1], name: p.name || "Unnamed camera", source: p.source || "", place: p.place || "", feed: p.feed === "live" ? "live" : "image", health: p.health || "", refresh: p.refresh_s || null, offKm: n.offKm, alongKm: n.alongKm });
    });
    out.sort(function (a, b) { return a.alongKm - b.alongKm; });
    return out;
  }

  function healthText(h) {
    if (h === "ok") return "working at the catalogue's last check";
    if (!h) return "not checked yet";
    return "catalogue says " + h;
  }

  /* fetchFn(url) -> Promise<Response>. Returns { cams, failed, asked, totalKm, coveredKm, cut, fetched }. */
  async function find(line, bufferKm, fetchFn) {
    var plan = boxes(line, bufferKm);
    var all = [], failed = 0;
    for (var i = 0; i < plan.boxes.length; i += 3) {
      var batch = plan.boxes.slice(i, i + 3).map(function (b) {
        return fetchFn("/api/cameras.geojson?bbox=" + b.join(",") + "&max=" + PER_BOX)
          .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
          .then(function (j) { all = all.concat((j && j.features) || []); })
          .catch(function () { failed += 1; });
      });
      await Promise.all(batch);
    }
    return {
      cams: along(all, line, bufferKm, plan.cut ? plan.coveredKm : null),
      failed: failed, asked: plan.boxes.length,
      totalKm: plan.totalKm, coveredKm: plan.coveredKm, cut: plan.cut, fetched: Date.now(),
    };
  }

  var api = { distKm: distKm, nearest: nearest, lengthKm: lengthKm, boxes: boxes, along: along, healthText: healthText, find: find, MAX_CHUNKS: MAX_CHUNKS, CHUNK_KM: CHUNK_KM };
  if (typeof module === "object" && module.exports) module.exports = api;
  else { root.EXO = root.EXO || {}; root.EXO.routecams = api; }
})(typeof self !== "undefined" ? self : this);
