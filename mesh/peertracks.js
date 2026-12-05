/* Where each peer has been: the positions this phone heard, kept on this phone
   only (IndexedDB), up to 500 points per peer, for the GPX export.
   A point is added when a peer moves 15 m or more, or 10 minutes pass. */
(function (g) {
  const MAX = 500, MIN_M = 15, MIN_S = 600;
  function meters(a, b) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  /* Add one heard position. Returns true when the track changed. */
  function add(tracks, id, lat, lon, ts) {
    lat = +lat; lon = +lon; ts = +ts;
    if (!id || !isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
    if (lat === 0 && lon === 0) return false; /* no-fix placeholder */
    if (!isFinite(ts) || ts < 1e9) ts = Date.now() / 1000;
    const t = tracks[id] || (tracks[id] = []);
    const last = t[t.length - 1];
    if (last && meters(last, [lat, lon]) < MIN_M && ts - last[2] < MIN_S) return false;
    if (last && ts <= last[2]) return false;
    t.push([lat, lon, ts]);
    if (t.length > MAX) t.splice(0, t.length - MAX);
    return true;
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  }
  /* One <trk> per peer with two or more points. names: id -> display name. */
  function gpx(tracks, names) {
    return Object.keys(tracks).filter((id) => tracks[id].length > 1).map((id) =>
      "  <trk><name>" + esc((names && names[id]) || id) + "</name><desc>Positions heard by EXOpace Mesh</desc><trkseg>\n" +
      tracks[id].map((p) => '    <trkpt lat="' + p[0] + '" lon="' + p[1] + '"><time>' + new Date(p[2] * 1000).toISOString() + "</time></trkpt>").join("\n") +
      "\n  </trkseg></trk>").join("\n");
  }
  function count(tracks) {
    let peers = 0, points = 0;
    Object.keys(tracks).forEach((id) => { if (tracks[id].length) { peers++; points += tracks[id].length; } });
    return { peers, points };
  }
  const api = { add, gpx, count, MAX };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  g.ExoPeerTracks = api;
})(typeof window !== "undefined" ? window : globalThis);
