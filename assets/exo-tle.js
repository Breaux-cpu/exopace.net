/* Orbit data (TLE + GP JSON) loader for Mission and Sentinel.
   Asks the same-origin /api/tle/<group> function first (Celestrak data, checked and cached at the edge) and falls
   back to the committed /tle/<group>.txt snapshot if the function errors, times out or returns something that is
   not orbit data. fetchGroupJson(group) asks /api/tle/<group>?format=json for OMM JSON (including 6-digit NORAD
   IDs 100000+), letting callers fall back cleanly to TLE if JSON is unavailable.
   Works as a classic script (window.EXO_TLE), as a side-effect import from a module, and under Node. */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.EXO_TLE = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  var GROUPS = ["stations", "visual", "weather"];
  var API_TIMEOUT_MS = 8000;

  // "/tle/stations.txt", "/api/tle/stations" or a full URL to either -> "stations" (or null).
  function groupOf(pathOrUrl) {
    var m = /\/(?:api\/tle\/|tle\/)([a-z]+)(?:\.txt)?(?:[?#].*)?$/.exec(String(pathOrUrl || ""));
    return m && GROUPS.indexOf(m[1]) !== -1 ? m[1] : null;
  }

  // Cheap shape check, not the full validation (the function did that): at least one 1/2 line pair, and the ISS in stations.
  function looksLikeTle(text, group) {
    var lines = String(text || "").split(/\r?\n/);
    var pairs = 0;
    for (var i = 0; i < lines.length - 1; i++) {
      if (lines[i].indexOf("1 ") === 0 && lines[i].length >= 68 && lines[i + 1].indexOf("2 ") === 0) pairs++;
    }
    if (!pairs) return false;
    if (group === "stations" && String(text).indexOf("1 25544U") === -1) return false;
    return true;
  }

  // Cheap shape check for CelesTrak GP JSON (OMM) array.
  function looksLikeGpJson(rows, group) {
    if (!Array.isArray(rows) || !rows.length) return false;
    var hasIss = false;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || typeof r !== "object") return false;
      if (typeof r.OBJECT_NAME !== "string" || !r.OBJECT_NAME.trim()) return false;
      if (typeof r.NORAD_CAT_ID !== "number" || !Number.isInteger(r.NORAD_CAT_ID) || r.NORAD_CAT_ID < 1) return false;
      if (typeof r.EPOCH !== "string" || typeof r.MEAN_MOTION !== "number") return false;
      if (r.NORAD_CAT_ID === 25544) hasIss = true;
    }
    if (group === "stations" && !hasIss) return false;
    return true;
  }

  // Normalize CelesTrak GP JSON rows to { name, norad, omm }.
  function rowsFromGpJson(rows) {
    if (!Array.isArray(rows)) return [];
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || typeof r !== "object" || typeof r.OBJECT_NAME !== "string" || !Number.isInteger(r.NORAD_CAT_ID)) continue;
      out.push({ name: r.OBJECT_NAME.trim(), norad: String(r.NORAD_CAT_ID), omm: r });
    }
    return out;
  }

  async function fromApi(group, f, timeoutMs) {
    var init = { cache: "no-store" };
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) init.signal = AbortSignal.timeout(timeoutMs);
    var res = await f("/api/tle/" + group, init);
    if (!res.ok) throw new Error("api " + res.status);
    var text = await res.text();
    if (!looksLikeTle(text, group)) throw new Error("api returned something that is not orbit data");
    return {
      text: text,
      source: "api",
      detail: res.headers && res.headers.get ? (res.headers.get("x-tle-source") || "") : "",
      fetchedAt: res.headers && res.headers.get ? (res.headers.get("x-tle-fetched-at") || "") : "",
    };
  }

  async function fromApiJson(group, f, timeoutMs) {
    var init = { cache: "no-store" };
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) init.signal = AbortSignal.timeout(timeoutMs);
    var res = await f("/api/tle/" + group + "?format=json", init);
    if (!res.ok) throw new Error("api json " + res.status);
    var text = await res.text();
    var rows;
    try { rows = JSON.parse(text); } catch (e) { throw new Error("api returned invalid json"); }
    if (!looksLikeGpJson(rows, group)) throw new Error("api returned something that is not GP JSON orbit data");
    return {
      rows: rows,
      text: text,
      source: "api",
      detail: res.headers && res.headers.get ? (res.headers.get("x-tle-source") || "") : "",
      fetchedAt: res.headers && res.headers.get ? (res.headers.get("x-tle-fetched-at") || "") : "",
    };
  }

  async function fromStatic(group, f) {
    var res = await f("/tle/" + group + ".txt", { cache: "no-store" });
    if (!res.ok) throw new Error("static " + res.status);
    return { text: await res.text(), source: "static", detail: "static-snapshot", fetchedAt: "" };
  }

  // Startup sharing: Mission asks for "stations" twice within a second (the orbit-age feed, then the
  // globe). The second caller reuses the first download while it is in flight or for a few seconds after,
  // so the page fetches it once. Later re-reads (the hourly age refresh) still go to the network.
  var SHARE_MS = 15000;
  var shared = {};
  var sharedJson = {};

  async function loadGroup(group, o) {
    var f = o.fetch || root.fetch.bind(root);
    try {
      return await fromApi(group, f, o.timeoutMs || API_TIMEOUT_MS);
    } catch (err) {
      return fromStatic(group, f);
    }
  }

  // -> { text, source: "api" | "static", detail, fetchedAt }. Throws only if both fail.
  function fetchGroup(group, opts) {
    if (GROUPS.indexOf(group) === -1) return Promise.reject(new Error("unknown orbit data group " + group));
    var o = opts || {};
    if (o.fetch || o.fresh) return loadGroup(group, o);
    var hit = shared[group];
    var now = Date.now();
    if (hit && (hit.pending || now - hit.at < SHARE_MS)) return hit.promise;
    var entry = { pending: true, at: now };
    entry.promise = loadGroup(group, o).then(
      function (v) { entry.pending = false; entry.at = Date.now(); return v; },
      function (e) { if (shared[group] === entry) delete shared[group]; throw e; }
    );
    shared[group] = entry;
    return entry.promise;
  }

  // -> { rows, text, source: "api", detail, fetchedAt }. Throws if JSON unavailable so caller can fall back to TLE.
  function fetchGroupJson(group, opts) {
    if (GROUPS.indexOf(group) === -1) return Promise.reject(new Error("unknown orbit data group " + group));
    var o = opts || {};
    var f = o.fetch || root.fetch.bind(root);
    if (o.fetch || o.fresh) return fromApiJson(group, f, o.timeoutMs || API_TIMEOUT_MS);
    var hit = sharedJson[group];
    var now = Date.now();
    if (hit && (hit.pending || now - hit.at < SHARE_MS)) return hit.promise;
    var entry = { pending: true, at: now };
    entry.promise = fromApiJson(group, f, o.timeoutMs || API_TIMEOUT_MS).then(
      function (v) { entry.pending = false; entry.at = Date.now(); return v; },
      function (e) { if (sharedJson[group] === entry) delete sharedJson[group]; throw e; }
    );
    sharedJson[group] = entry;
    return entry.promise;
  }

  // Drop-in for fetch(url, init) when the caller only knows the URL (such as the compiled Mission bundle).
  async function fetchUrl(url, init) {
    var group = groupOf(url);
    if (!group) return root.fetch(url, init);
    var got = await fetchGroup(group);
    return new Response(got.text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "x-tle-source": got.detail } });
  }

  return {
    GROUPS: GROUPS,
    groupOf: groupOf,
    looksLikeTle: looksLikeTle,
    looksLikeGpJson: looksLikeGpJson,
    rowsFromGpJson: rowsFromGpJson,
    fetchGroup: fetchGroup,
    fetchGroupJson: fetchGroupJson,
    fetchUrl: fetchUrl,
  };
});
