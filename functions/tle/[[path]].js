// GET /tle/<stations|visual|weather>.txt: the same orbit data as /api/tle/<group>, at the old static address.
//
// Screens that only read the committed files (Radio is frozen and does) would otherwise go out of date the day
// the weekly refresh cannot run. This answers those URLs from the checked, edge-cached Celestrak copy
// (functions/api/tle/[group].js) and falls back to the committed file itself if anything goes wrong, so the
// address never gets worse than the snapshot. Anything else under /tle/ (README.md) is served as a plain file.
import { handle } from "../api/tle/[group].js";

const PATH = /^\/tle\/(stations|visual|weather)\.txt$/;

export async function serve({ request, env, cache, fetchImpl, now, next }) {
  const url = new URL(request.url);
  const m = PATH.exec(url.pathname);
  if (!m || (request.method !== "GET" && request.method !== "HEAD")) return next();
  try {
    const res = await handle({ request: new Request(`${url.origin}/api/tle/${m[1]}`, { method: request.method }), env, cache, fetchImpl, now });
    if (res.ok) return res;
  } catch { /* fall through to the committed file */ }
  return next();
}

export function onRequest(context) {
  return serve({
    request: context.request,
    env: context.env,
    cache: caches.default,
    fetchImpl: (input, init) => fetch(input, init),
    now: Date.now(),
    next: () => context.next(),
  });
}
