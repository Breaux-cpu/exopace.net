/* When each mesh node was last heard, in plain words, and how stale it is.
   live: heard in the last 5 min · stale: 5–30 min (dimmed) · lost: 30 min–24 h (faint) · gone: older (off the map). */
(function (g) {
  const LIVE_S = 300, LOST_S = 1800, FORGET_S = 86400;
  function ageOf(last, now) {
    if (last == null || !isFinite(+last)) return null;
    now = now || Date.now() / 1000;
    return last > 1e9 ? Math.max(0, now - last) : Math.max(0, +last);
  }
  function state(last, now) {
    const a = ageOf(last, now);
    if (a == null) return "gone";
    return a < LIVE_S ? "live" : a < LOST_S ? "stale" : a < FORGET_S ? "lost" : "gone";
  }
  function words(last, now) {
    const a = ageOf(last, now);
    if (a == null) return "never heard";
    const pre = a < LIVE_S ? "heard " : "last heard ";
    if (a < 10) return "heard just now";
    if (a < 60) return pre + Math.round(a) + " s ago";
    if (a < 3600) return pre + Math.round(a / 60) + " min ago";
    if (a < 172800) return pre + Math.round(a / 3600) + " h ago";
    return pre + Math.round(a / 86400) + " days ago";
  }
  /* Marker strength on the globe and the list: live full, stale dimmed, lost faint. */
  function dim(st) { return st === "live" ? 1 : st === "stale" ? 0.35 : 0.1; }
  const LABEL = { live: "LIVE", stale: "STALE", lost: "NOT HEARD 30+ MIN", gone: "NOT HEARD 24+ H" };
  /* Count the roster for the map summary and the "why isn't my node on the map" check. */
  function census(nodes, now) {
    const c = { live: 0, stale: 0, lost: 0, gone: [], noPos: [] };
    Object.keys(nodes || {}).forEach(function (id) {
      const n = nodes[id] || {}, st = state(n.last, now), nm = n.name || id;
      if (st === "gone") { c.gone.push(nm); return; }
      if (n.lat == null || n.lon == null) { c.noPos.push(nm); return; }
      c[st]++;
    });
    return c;
  }
  const api = { LIVE_S, LOST_S, FORGET_S, ageOf, state, words, dim, LABEL, census };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else g.ExoHeard = api;
})(typeof window !== "undefined" ? window : globalThis);
