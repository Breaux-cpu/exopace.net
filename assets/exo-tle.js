/* Orbit data (TLE) loader for Mission and Sentinel.
   Asks the same-origin /api/tle/<group> function first (Celestrak data, checked and cached at the edge) and falls
   back to the committed /tle/<group>.txt snapshot if the function errors, times out or returns something that is
   not orbit data. It only moves bytes: every screen still works out the age from the element epochs inside the
   text, so the age shown is the true age of whichever copy was used.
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

  // Drop-in for fetch(url) on the three orbit-data URLs (either form). Anything else goes straight to fetch.
  async function fetchUrl(url, init) {
    var group = groupOf(typeof url === "string" ? url : url && url.url);
    if (!group) return root.fetch(url, init);
    var got = await fetchGroup(group);
    return new Response(got.text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "x-tle-source": got.detail } });
  }

  return { GROUPS: GROUPS, groupOf: groupOf, looksLikeTle: looksLikeTle, fetchGroup: fetchGroup, fetchUrl: fetchUrl };
});
