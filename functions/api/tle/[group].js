// GET /api/tle/<stations|visual|weather>: Celestrak orbit data, checked and cached at the edge.
//
// Celestrak's usage guidance: do not fetch the same data more than once every 2 hours, and identify yourself.
// So: one upstream fetch per group per FRESH_SECONDS per Cloudflare location (Cache API), a descriptive
// User-Agent, and a back-off after any failure so a blocked or down Celestrak is not hammered.
//
// KV first: the exopace-tle-cron Worker refreshes each group from Celestrak every 3 hours and stores the checked
// copy in KV (binding TLE_KV, keys tle:<group> and tle:<group>:meta). When that copy was fetched within
// KV_MAX_AGE_SECONDS it is served straight away, so a Celestrak timeout or back-off in this location can no
// longer make /api/tle serve day-old orbit data. Without the binding, or when the KV copy is missing, invalid or
// older than that, the original order below applies unchanged, except that an older valid KV copy can still win
// the stale fallback if its orbit data is newer than the other copies.
//
// Order of answers: fresh KV -> fresh cache -> Celestrak (validated with the same rules as scripts/tle-refresh.mjs)
// -> last good copy (up to 7 days) -> the committed /tle/<group>.txt snapshot. The headers say which one you got.
import { GROUPS, validateGroup, newestEpochMs } from "../../_lib/tle.js";

export const UPSTREAM = "https://celestrak.org/NORAD/elements/gp.php";
export const USER_AGENT = "exopace.net-tle-edge-proxy/1.0 (+https://exopace.net; +https://github.com/Breaux-cpu/exopace.net/issues)";

// Celestrak asks for a contact address in the User-Agent. It is a plain Pages variable (TLE_CONTACT), not a secret
// and not a key; when the owner has not set one the UA still names the site and the repository's issue tracker.
export function userAgent(env) {
  const contact = env && typeof env.TLE_CONTACT === "string" ? env.TLE_CONTACT.trim() : "";
  if (!contact || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(contact)) return USER_AGENT;
  return USER_AGENT.replace(/\)$/, `; contact: ${contact})`);
}
export const FRESH_SECONDS = 3 * 3600;
export const LASTGOOD_SECONDS = 7 * 86400;
export const BACKOFF_SECONDS = 2 * 3600; // any other non-200, a timeout or a network error: Celestrak asks clients to stop, not retry
export const BACKOFF_BLOCKED_SECONDS = 6 * 3600; // 403 or 429: blocked or rate limited
export const CLIENT_MAX_AGE = 900;
const UPSTREAM_TIMEOUT_MS = 12000;
export const KV_MAX_AGE_SECONDS = 24 * 3600; // cron runs every 3 h; 24 h tolerates several missed runs
const KV_READ_TIMEOUT_MS = 3000;

const key = (origin, kind, group) => new Request(`${origin}/__tle-cache/${kind}/${group}`);

function plain(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

// What every answer carries. cacheState: HIT | MISS | STALE | FALLBACK.
function answer(text, meta, cacheState, now, error) {
  const headers = {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": `public, max-age=${CLIENT_MAX_AGE}`,
    "x-content-type-options": "nosniff",
    "x-tle-source": meta.source,
    "x-tle-cache": cacheState,
  };
  if (meta.fetchedAt) {
    headers["x-tle-fetched-at"] = new Date(meta.fetchedAt).toISOString();
    headers["x-tle-age-seconds"] = String(Math.max(0, Math.round((now - meta.fetchedAt) / 1000)));
  }
  const epoch = newestEpochMs(text);
  if (epoch != null) headers["x-tle-newest-epoch"] = new Date(epoch).toISOString();
  if (error) headers["x-tle-error"] = String(error).slice(0, 120).replace(/[^\x20-\x7e]/g, "?");
  return new Response(text, { status: 200, headers });
}

async function readStored(cache, origin, kind, group) {
  const hit = await cache.match(key(origin, kind, group));
  if (!hit) return null;
  return {
    text: await hit.text(),
    meta: { source: hit.headers.get("x-tle-source") || "celestrak", fetchedAt: Number(hit.headers.get("x-tle-fetched-at-ms")) || null },
  };
}

async function store(cache, origin, kind, group, text, meta, seconds) {
  await cache.put(key(origin, kind, group), new Response(text, {
    headers: {
      "cache-control": `public, max-age=${seconds}`,
      "x-tle-source": meta.source,
      "x-tle-fetched-at-ms": String(meta.fetchedAt),
    },
  }));
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("kv read timeout")), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// The cron Worker's copy for this group, or null. Never throws: any KV problem means "no KV copy".
async function readKv(env, group) {
  if (!env || !env.TLE_KV || typeof env.TLE_KV.get !== "function") return null;
  try {
    const [raw, meta] = await withTimeout(Promise.all([
      env.TLE_KV.get("tle:" + group, "text"),
      env.TLE_KV.get("tle:" + group + ":meta", "json"),
    ]), KV_READ_TIMEOUT_MS);
    if (!raw || !meta || typeof meta.fetchedAt !== "string") return null;
    const fetchedAt = Date.parse(meta.fetchedAt);
    if (!Number.isFinite(fetchedAt)) return null;
    const text = validateGroup(group, raw, null); // same checks as a Celestrak download; throws on bad data
    return { text, meta: { source: "kv-cron", fetchedAt } };
  } catch {
    return null;
  }
}

async function readStatic(env, origin, group, fetchImpl) {
  const target = `${origin}/tle/${group}.txt`;
  try {
    const res = env && env.ASSETS ? await env.ASSETS.fetch(new Request(target)) : await fetchImpl(target);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function fromCelestrak(group, previousText, fetchImpl, ua) {
  const res = await fetchImpl(`${UPSTREAM}?GROUP=${group}&FORMAT=tle`, {
    headers: { "user-agent": ua, accept: "text/plain" },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`celestrak HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const body = await res.text();
  try {
    return validateGroup(group, body, previousText);
  } catch (err) {
    // We did download it; bad data is not a reason to ask again sooner than the guidance allows.
    err.refused = true;
    throw err;
  }
}

// Pure of the platform: cache, fetch and clock come in, so the tests drive every path.
export async function handle({ request, env, cache, fetchImpl, now }) {
  const url = new URL(request.url);
  const group = String(url.pathname.split("/").pop() || "");
  if (request.method !== "GET" && request.method !== "HEAD") return plain(405, { error: "GET only" });
  if (!GROUPS.includes(group)) return plain(404, { error: "unknown group", groups: GROUPS });
  const origin = url.origin;
  const simulate = url.searchParams.get("simulate") === "error";

  const kvCopy = await readKv(env, group);
  if (kvCopy && now - kvCopy.meta.fetchedAt <= KV_MAX_AGE_SECONDS * 1000 && kvCopy.meta.fetchedAt - now <= 3600 * 1000) {
    return answer(kvCopy.text, kvCopy.meta, "HIT", now);
  }

  if (!simulate) {
    const fresh = await readStored(cache, origin, "fresh", group);
    if (fresh) return answer(fresh.text, fresh.meta, "HIT", now);
  }

  const lastGood = await readStored(cache, origin, "lastgood", group);
  const snapshot = await readStatic(env, origin, group, fetchImpl);
  let reason = "simulated upstream error";

  const backedOff = !simulate && await cache.match(key(origin, "backoff", group));
  if (!simulate) {
    if (backedOff) {
      reason = "celestrak in back-off after an earlier failure";
    } else {
      try {
        const text = await fromCelestrak(group, lastGood ? lastGood.text : snapshot, fetchImpl, userAgent(env));
        const meta = { source: "celestrak", fetchedAt: now };
        await Promise.all([
          store(cache, origin, "fresh", group, text, meta, FRESH_SECONDS),
          store(cache, origin, "lastgood", group, text, meta, LASTGOOD_SECONDS),
        ]);
        return answer(text, meta, "MISS", now);
      } catch (err) {
        reason = err && err.message ? err.message : "celestrak failed";
        const blocked = err && (err.status === 403 || err.status === 429);
        const wait = blocked ? BACKOFF_BLOCKED_SECONDS : err && err.refused ? FRESH_SECONDS : BACKOFF_SECONDS;
        await cache.put(key(origin, "backoff", group), new Response("1", { headers: { "cache-control": `public, max-age=${wait}` } })).catch(() => {});
      }
    }
  }

  // Serve whichever good copy has the newest orbit data: the last one Celestrak gave us, or the committed snapshot.
  const candidates = [];
  if (lastGood) candidates.push({ text: lastGood.text, meta: lastGood.meta, state: "STALE", epoch: newestEpochMs(lastGood.text) });
  if (kvCopy) candidates.push({ text: kvCopy.text, meta: kvCopy.meta, state: "STALE", epoch: newestEpochMs(kvCopy.text) });
  if (snapshot) candidates.push({ text: snapshot, meta: { source: "static-snapshot", fetchedAt: null }, state: "FALLBACK", epoch: newestEpochMs(snapshot) });
  candidates.sort((a, b) => (b.epoch ?? -1) - (a.epoch ?? -1));
  if (!candidates.length) return plain(503, { error: "no orbit data available", reason });
  const pick = candidates[0];
  const source = pick.state === "STALE" ? (pick.meta.source === "kv-cron" ? "kv-cron-stale" : "edge-cache-stale") : "static-snapshot";
  // The stale answer keeps saying why Celestrak was not used (back-off, timeout); the source header names the copy.
  return answer(pick.text, { ...pick.meta, source }, pick.state, now, reason);
}

export async function onRequest(context) {
  return handle({
    request: context.request,
    env: context.env,
    cache: caches.default,
    fetchImpl: (input, init) => fetch(input, init),
    now: Date.now(),
  });
}
