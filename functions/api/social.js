/* Public username stub. GET|HEAD /api/social?u=NAME
   Checks two public, keyless endpoints and nothing else:
   - https://api.github.com/users/{name}
   - https://en.wikipedia.org/w/api.php list=users
   The browser cannot choose the URL. Email, phone, and comma-separated lists
   are rejected before any request. Responses are no-store. The handler does
   not write a watch list and does not return email, location, or bio fields. */

import Social from "../../assets/exo-social-probe.js";

const TIMEOUT_MS = 6000;
const UA = "EXOpace/1.0 (+https://exopace.net)";

function json(body, method, status, extra) {
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    }, extra || {}),
  });
}

async function getJson(fetchFn, url, headers) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(url, { headers: headers, signal: ctl ? ctl.signal : undefined });
    if (!res) return { status: 0, body: null };
    let body = null;
    if (res.status !== 404) {
      try { body = await res.json(); } catch { body = null; }
    }
    return { status: res.status, body: body };
  } catch {
    return { status: 0, body: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function githubResult(name, res) {
  if (!res || res.status === 0 || res.status === 403 || res.status === 429) {
    return { service: "github", status: "unavailable", url: null };
  }
  if (res.status === 404) return { service: "github", status: "absent", url: null };
  const login = res.body && typeof res.body.login === "string" ? res.body.login : "";
  if (res.status === 200 && login && login.toLowerCase() === name.toLowerCase()) {
    return { service: "github", status: "public", url: "https://github.com/" + encodeURIComponent(login) };
  }
  return { service: "github", status: "unavailable", url: null };
}

export function wikiResult(name, res) {
  if (!res || res.status !== 200 || !res.body || !res.body.query || !Array.isArray(res.body.query.users)) {
    return { service: "wikimedia", status: "unavailable", url: null };
  }
  const row = res.body.query.users[0];
  if (!row || typeof row.name !== "string" || row.name.toLowerCase() !== name.toLowerCase()) {
    return { service: "wikimedia", status: "unavailable", url: null };
  }
  if (Object.prototype.hasOwnProperty.call(row, "missing") || Object.prototype.hasOwnProperty.call(row, "invalid")) {
    return { service: "wikimedia", status: "absent", url: null };
  }
  if (!row.userid) return { service: "wikimedia", status: "absent", url: null };
  return { service: "wikimedia", status: "public", url: "https://en.wikipedia.org/wiki/User:" + encodeURIComponent(row.name) };
}

export async function handleSocial(context, deps) {
  const method = context && context.request ? context.request.method : "GET";
  if (method !== "GET" && method !== "HEAD") return json({ ok: false, error: "GET or HEAD only" }, method, 405, { allow: "GET, HEAD" });
  const url = new URL(context.request.url);
  const got = Social.username(url.searchParams.get("u"));
  if (!got.ok) return json({ ok: false, error: got.error }, method, 400);
  const name = got.username;
  const fetchFn = (deps && deps.fetch) || fetch;
  const ghUrl = "https://api.github.com/users/" + encodeURIComponent(name);
  const wikiUrl = "https://en.wikipedia.org/w/api.php?action=query&list=users&ususers=" + encodeURIComponent(name) + "&format=json";
  const [gh, wiki] = await Promise.all([
    getJson(fetchFn, ghUrl, { accept: "application/vnd.github+json", "user-agent": UA }),
    getJson(fetchFn, wikiUrl, { accept: "application/json", "user-agent": UA }),
  ]);
  return json({
    ok: true,
    username: name,
    note: Social.NOTE,
    checkedAt: new Date(deps && deps.now ? deps.now() : Date.now()).toISOString(),
    results: [githubResult(name, gh), wikiResult(name, wiki)],
  }, method, 200);
}

export async function onRequest(context) {
  return handleSocial(context);
}
