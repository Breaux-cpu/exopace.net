import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handle, FRESH_SECONDS, LASTGOOD_SECONDS, BACKOFF_SECONDS, BACKOFF_BLOCKED_SECONDS, USER_AGENT, CLIENT_MAX_AGE, userAgent } from "../functions/api/tle/[group].js";
import { serve } from "../functions/tle/[[path]].js";
import { checksumOk, newestEpochMs, validateGroup } from "../functions/_lib/tle.js";

const snap = (g) => readFileSync(new URL(`../tle/${g}.txt`, import.meta.url), "utf8");

// Same text with every element-set epoch replaced (checksums fixed), so "newer" and "older" copies are real, valid TLE.
function withEpoch(text, epoch14) {
  return text.split("\n").map((line) => {
    if (!line.startsWith("1 ") || line.length < 69) return line;
    const body = line.slice(0, 18) + epoch14 + line.slice(32, 68);
    let sum = 0;
    for (const ch of body) sum += ch >= "0" && ch <= "9" ? Number(ch) : ch === "-" ? 1 : 0;
    return body + String(sum % 10);
  }).join("\n");
}
const NEWER = "27010.50000000"; // well after the committed snapshot
const OLDER = "20010.50000000";

// A Cache API with a clock: entries expire by their own max-age.
function fakeCache(clock) {
  const store = new Map();
  return {
    store,
    async put(req, res) {
      const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
      store.set(req.url, { body: await res.text(), headers: [...res.headers], until: m ? clock.now + Number(m[1]) * 1000 : Infinity });
    },
    async match(req) {
      const hit = store.get(req.url);
      if (!hit || hit.until <= clock.now) return undefined;
      return new Response(hit.body, { headers: hit.headers });
    },
  };
}

function rig(upstream) {
  const clock = { now: Date.UTC(2026, 11, 5, 12, 0, 0) };
  const calls = [];
  const cache = fakeCache(clock);
  const env = { ASSETS: { fetch: async (req) => {
    const g = /\/tle\/(\w+)\.txt/.exec(req.url)[1];
    return env.noStatic ? new Response("nope", { status: 404 }) : new Response(snap(g));
  } } };
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return upstream(String(url), calls.length);
  };
  const get = (path = "/api/tle/stations", method = "GET") =>
    handle({ request: new Request("https://exopace.net" + path, { method }), env, cache, fetchImpl, now: clock.now });
  return { clock, calls, cache, env, get };
}

const ok = (text) => new Response(text, { status: 200 });

test("fetches the GP endpoint once with a descriptive User-Agent, and says source and fetch time", async () => {
  const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
  const res = await r.get();
  assert.equal(res.status, 200);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle");
  assert.equal(r.calls[0].init.headers["user-agent"], USER_AGENT);
  assert.match(USER_AGENT, /exopace\.net/);
  assert.equal(userAgent({}), USER_AGENT);
  assert.match(userAgent({ TLE_CONTACT: "ops@example.org" }), /contact: ops@example\.org\)$/);
  assert.equal(userAgent({ TLE_CONTACT: "not an email\r\nx-evil: 1" }), USER_AGENT, "a bad value never reaches the header");
  assert.equal(res.headers.get("x-tle-source"), "celestrak");
  assert.equal(res.headers.get("x-tle-cache"), "MISS");
  assert.equal(res.headers.get("x-tle-fetched-at"), new Date(r.clock.now).toISOString());
  assert.equal(res.headers.get("x-tle-newest-epoch"), new Date(newestEpochMs(withEpoch(snap("stations"), NEWER))).toISOString());
  assert.equal(res.headers.get("cache-control"), `public, max-age=${CLIENT_MAX_AGE}`);
  assert.match(await res.text(), /1 25544U/);
});

test("does not download the same data twice inside the fresh window, and does again after it", async () => {
  assert.ok(FRESH_SECONDS >= 2 * 3600 && FRESH_SECONDS <= 6 * 3600, "edge cache is between 2 and 6 hours");
  const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
  await r.get();
  r.clock.now += (FRESH_SECONDS - 60) * 1000;
  const hit = await r.get();
  assert.equal(r.calls.length, 1);
  assert.equal(hit.headers.get("x-tle-cache"), "HIT");
  assert.equal(hit.headers.get("x-tle-source"), "celestrak");
  assert.equal(hit.headers.get("x-tle-age-seconds"), String(FRESH_SECONDS - 60));
  r.clock.now += 120 * 1000;
  const again = await r.get();
  assert.equal(r.calls.length, 2);
  assert.equal(again.headers.get("x-tle-cache"), "MISS");
});

test("each group is its own request; only stations, visual and weather exist", async () => {
  const r = rig((url) => ok(withEpoch(snap(/GROUP=(\w+)/.exec(url)[1]), NEWER)));
  for (const g of ["stations", "visual", "weather"]) assert.equal((await r.get("/api/tle/" + g)).status, 200);
  assert.deepEqual(r.calls.map((c) => /GROUP=(\w+)/.exec(c.url)[1]), ["stations", "visual", "weather"]);
  for (const bad of ["starlink", "..%2Fetc", "Stations", ""]) assert.equal((await r.get("/api/tle/" + bad)).status, 404, bad);
  assert.equal(r.calls.length, 3, "unknown groups never reach Celestrak");
  assert.equal((await r.get("/api/tle/stations", "POST")).status, 405);
});

test("a bad checksum is refused: the committed snapshot is served, nothing bad is cached", async () => {
  const text = withEpoch(snap("stations"), NEWER);
  const line = text.split("\n")[1];
  const bad = text.replace(line, line.slice(0, 30) + (line[30] === "9" ? "8" : "9") + line.slice(31));
  const r = rig(() => ok(bad));
  const res = await r.get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-tle-source"), "static-snapshot");
  assert.equal(res.headers.get("x-tle-cache"), "FALLBACK");
  assert.match(res.headers.get("x-tle-error"), /checksum/);
  assert.equal(await res.text(), snap("stations"));
  assert.equal([...r.cache.store.keys()].some((k) => /\/(fresh|lastgood)\//.test(k)), false);
});

test("a missing ISS, a catalog that shrank by more than 20 %, an empty body and an HTML page are all refused", async () => {
  const lines = snap("stations").trim().split("\n");
  const noIss = [];
  for (let i = 0; i < lines.length; i += 3) if (!lines[i + 1].startsWith("1 25544")) noIss.push(lines.slice(i, i + 3).join("\n"));
  const cases = {
    "ISS missing": noIss.join("\n") + "\n",
    "empty": "",
    "html": "<html><body>403 Forbidden</body></html>\n",
  };
  for (const [name, body] of Object.entries(cases)) {
    const r = rig(() => ok(body));
    const res = await r.get();
    assert.equal(res.headers.get("x-tle-source"), "static-snapshot", name);
  }
  const rows = snap("visual").trim().split("\n");
  const half = rows.slice(0, Math.floor(rows.length / 3 / 2) * 3).join("\n") + "\n";
  assert.throws(() => validateGroup("visual", half, snap("visual")), /objects, was/);
  const r = rig(() => ok(half));
  const res = await r.get("/api/tle/visual");
  assert.equal(res.headers.get("x-tle-source"), "static-snapshot");
  assert.match(res.headers.get("x-tle-error"), /objects, was/);
});

test("when Celestrak errors, the last good copy is served, labelled as stale", async () => {
  let fail = false;
  const r = rig(() => (fail ? new Response("down", { status: 503 }) : ok(withEpoch(snap("stations"), NEWER))));
  await r.get();
  fail = true;
  r.clock.now += (FRESH_SECONDS + 60) * 1000;
  const res = await r.get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-tle-source"), "edge-cache-stale");
  assert.equal(res.headers.get("x-tle-cache"), "STALE");
  assert.match(res.headers.get("x-tle-error"), /HTTP 503/);
  assert.equal(res.headers.get("x-tle-newest-epoch"), new Date(newestEpochMs(withEpoch(snap("stations"), NEWER))).toISOString(), "still the epoch of the data, not today");
  assert.match(await res.text(), /1 25544U/);
  assert.equal(res.headers.get("x-tle-fetched-at"), new Date(r.clock.now - (FRESH_SECONDS + 60) * 1000).toISOString(), "fetch time is when Celestrak was asked, not now");
});

test("a failure backs off, so a blocked or down Celestrak is not asked again and again", async () => {
  let status = 503;
  const r = rig(() => new Response("x", { status }));
  await r.get();
  await r.get();
  await r.get();
  assert.equal(r.calls.length, 1);
  const during = await r.get();
  assert.match(during.headers.get("x-tle-error"), /back-off/);
  r.clock.now += (BACKOFF_SECONDS + 5) * 1000;
  await r.get();
  assert.equal(r.calls.length, 2, "tries again after the back-off");
  assert.ok(BACKOFF_SECONDS >= 2 * 3600, "never asks again inside 2 hours after an error");

  status = 403;
  const b = rig(() => new Response("blocked", { status }));
  await b.get();
  b.clock.now += (BACKOFF_SECONDS + 5) * 1000;
  await b.get();
  assert.equal(b.calls.length, 1, "403 waits much longer");
  b.clock.now += (BACKOFF_BLOCKED_SECONDS + 5) * 1000;
  await b.get();
  assert.equal(b.calls.length, 2);
});

test("a network error or a timeout falls back the same way", async () => {
  const r = rig(() => { throw new TypeError("fetch failed"); });
  const res = await r.get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-tle-source"), "static-snapshot");
  assert.match(res.headers.get("x-tle-error"), /fetch failed/);
});

test("the copy with the newest orbit data wins when falling back", async () => {
  let phase = "old";
  const r = rig(() => (phase === "old" ? ok(withEpoch(snap("stations"), OLDER)) : new Response("down", { status: 500 })));
  // The checks compare against the snapshot size only, so an older but complete copy is accepted once...
  await r.get();
  phase = "down";
  r.clock.now += (FRESH_SECONDS + 60) * 1000;
  const res = await r.get();
  // ...but the committed snapshot is newer than that old last-good copy, so it is the one served.
  assert.equal(res.headers.get("x-tle-source"), "static-snapshot");
  assert.equal(await res.text(), snap("stations"));
});

test("last good copies expire after 7 days, then the committed snapshot is what is left", async () => {
  assert.equal(LASTGOOD_SECONDS, 7 * 86400);
  let down = false;
  const r = rig(() => (down ? new Response("x", { status: 500 }) : ok(withEpoch(snap("stations"), NEWER))));
  await r.get();
  down = true;
  r.clock.now += (LASTGOOD_SECONDS - 3600) * 1000;
  r.clock.now += 0;
  r.cache.store.delete("https://exopace.net/__tle-cache/backoff/stations");
  assert.equal((await r.get()).headers.get("x-tle-source"), "edge-cache-stale", "still held at 6 days 23 h");
  r.clock.now += 2 * 3600 * 1000;
  r.cache.store.delete("https://exopace.net/__tle-cache/backoff/stations");
  assert.equal((await r.get()).headers.get("x-tle-source"), "static-snapshot", "gone after 7 days");
});

test("?simulate=error exercises the fallback without asking Celestrak or touching the cache", async () => {
  const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
  await r.get();
  const before = r.calls.length;
  const res = await r.get("/api/tle/stations?simulate=error");
  assert.equal(r.calls.length, before);
  assert.notEqual(res.headers.get("x-tle-cache"), "HIT");
  assert.match(res.headers.get("x-tle-error"), /simulated/);
  assert.equal(res.headers.get("x-tle-source"), "edge-cache-stale");
});

test("503 only when there is no snapshot and no cached copy", async () => {
  const r = rig(() => new Response("x", { status: 500 }));
  r.env.noStatic = true;
  const res = await r.get();
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("the validated text keeps the layout of the committed files, and checksums hold", async () => {
  const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
  const text = await (await r.get()).text();
  for (const line of text.split("\n")) if (/^[12] /.test(line)) assert.ok(checksumOk(line));
  assert.ok(text.endsWith("\n"));
});

test("/tle/<group>.txt is answered from the live copy, and the committed file is the fallback", async () => {
  const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
  const asked = (path, method = "GET") => serve({ request: new Request("https://exopace.net" + path, { method }), env: r.env, cache: r.cache, fetchImpl: async (u, i) => { r.calls.push({ url: String(u), init: i }); return ok(withEpoch(snap("stations"), NEWER)); }, now: r.clock.now, next: async () => new Response("STATIC", { status: 200 }) });
  const live = await asked("/tle/stations.txt");
  assert.equal(live.headers.get("x-tle-source"), "celestrak");
  assert.match(await live.text(), /^ISS/m);
  assert.equal(await (await asked("/tle/README.md")).text(), "STATIC");
  assert.equal(await (await asked("/tle/stations.txt", "POST")).text(), "STATIC");
  const down = serve({ request: new Request("https://exopace.net/tle/weather.txt"), env: { ASSETS: { fetch: async () => { throw new Error("boom"); } } }, cache: { match: async () => { throw new Error("cache down"); }, put: async () => {} }, fetchImpl: async () => { throw new Error("net"); }, now: r.clock.now, next: async () => new Response("STATIC", { status: 200 }) });
  assert.equal(await (await down).text(), "STATIC");
});

// ---- KV copies written by the exopace-tle-cron Worker ----
function fakeKV(entries, opts = {}) {
  return {
    async get(k, type) {
      if (opts.throws) throw new Error("kv down");
      if (opts.hangs) return new Promise(() => {});
      const v = entries[k];
      if (v == null) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
  };
}
const kvEntries = (g, text, fetchedAtMs) => ({
  ["tle:" + g]: text,
  ["tle:" + g + ":meta"]: JSON.stringify({ group: g, fetchedAt: new Date(fetchedAtMs).toISOString(), count: 1, source: "celestrak" }),
});

test("KV hit: a recent cron copy is served without calling Celestrak, even while the location is in back-off", async () => {
  const r = rig(() => { throw new Error("The operation was aborted due to timeout"); });
  await r.get(); // upstream fails -> back-off stored
  const before = r.calls.length;
  const kvText = withEpoch(snap("stations"), NEWER);
  r.env.TLE_KV = fakeKV(kvEntries("stations", kvText, r.clock.now - 3600 * 1000));
  const res = await r.get();
  assert.equal(res.status, 200);
  assert.equal(r.calls.length, before, "no upstream fetch");
  assert.equal(res.headers.get("x-tle-source"), "kv-cron");
  assert.equal(res.headers.get("x-tle-cache"), "HIT");
  assert.equal(res.headers.get("x-tle-error"), null);
  assert.equal(res.headers.get("x-tle-fetched-at"), new Date(r.clock.now - 3600 * 1000).toISOString());
  assert.equal(res.headers.get("x-tle-newest-epoch"), new Date(newestEpochMs(kvText)).toISOString());
  assert.equal(res.headers.get("cache-control"), "public, max-age=" + CLIENT_MAX_AGE);
  assert.equal(await res.text(), validateGroup("stations", kvText, null));
});

test("KV hit also covers /tle/<group>.txt", async () => {
  const r = rig(() => ok(snap("visual")));
  r.env.TLE_KV = fakeKV(kvEntries("visual", withEpoch(snap("visual"), NEWER), r.clock.now - 60 * 1000));
  const res = await serve({ request: new Request("https://exopace.net/tle/visual.txt"), env: r.env, cache: r.cache, fetchImpl: async (u, i) => { r.calls.push({ url: String(u), init: i }); return ok(snap("visual")); }, now: r.clock.now, next: async () => new Response("static") });
  assert.equal(res.headers.get("x-tle-source"), "kv-cron");
});

test("KV miss falls back to the existing flow", async () => {
  const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
  r.env.TLE_KV = fakeKV({});
  const res = await r.get();
  assert.equal(res.headers.get("x-tle-source"), "celestrak");
  assert.equal(res.headers.get("x-tle-cache"), "MISS");
  assert.equal(r.calls.length, 1);
});

test("invalid, empty or truncated KV copies are ignored", async () => {
  for (const bad of ["", "<html>oops</html>", snap("stations").split("\n").slice(0, 4).join("\n") + "\n", snap("stations").replace("9993", "9990")]) {
    const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
    r.env.TLE_KV = fakeKV(kvEntries("stations", bad, r.clock.now - 60 * 1000));
    const res = await r.get();
    assert.equal(res.headers.get("x-tle-source"), "celestrak", JSON.stringify(bad.slice(0, 20)));
  }
  // stations without the ISS
  const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
  const lines = snap("stations").replace(/\r/g, "").trimEnd().split("\n");
  const noIss = [];
  for (let i = 0; i < lines.length; i += 3) if (lines[i + 1].slice(2, 7) !== "25544") noIss.push(lines[i], lines[i + 1], lines[i + 2]);
  r.env.TLE_KV = fakeKV(kvEntries("stations", noIss.join("\n") + "\n", r.clock.now - 60 * 1000));
  assert.equal((await r.get()).headers.get("x-tle-source"), "celestrak");
});

test("a KV copy older than 24 h is not served as fresh, but can win the stale fallback when its orbit data is newest", async () => {
  const r = rig(() => { throw new Error("The operation was aborted due to timeout"); });
  const kvText = withEpoch(snap("stations"), NEWER);
  r.env.TLE_KV = fakeKV(kvEntries("stations", kvText, r.clock.now - 25 * 3600 * 1000));
  const res = await r.get();
  assert.equal(r.calls.length, 1, "existing flow still tries Celestrak");
  assert.equal(res.headers.get("x-tle-source"), "kv-cron-stale");
  assert.equal(res.headers.get("x-tle-cache"), "STALE");
});

test("KV errors or hangs never break the endpoint", async () => {
  for (const opts of [{ throws: true }, { hangs: true }]) {
    const r = rig(() => ok(withEpoch(snap("stations"), NEWER)));
    r.env.TLE_KV = fakeKV({}, opts);
    const res = await r.get();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-tle-source"), "celestrak");
  }
});
