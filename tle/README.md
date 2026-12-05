# TLE snapshot

Pulled from Celestrak `gp.php` GROUP=stations|visual|weather FORMAT=tle on 2026-12-05 (by hand via scripts/tle-refresh.mjs --from).

Guest browsers get 403 from celestrak.org. These files are the same catalogs, served same-origin. The MOC labels that **FEED CACHED** — not LIVE, not SYNTHETIC. Mission shows their age in plain words ("ORBIT DATA 14 HOURS OLD", and in the selection card "good until …"); after 7 days it says ORBIT DATA OUT OF DATE and marks pass times NOT EXACT. Sentinel shows the same age.

Refresh: `.github/workflows/tle-refresh.yml` runs `node scripts/tle-refresh.mjs` on Mondays and Thursdays and commits only if every record passes its checksum, the ISS is present and no group shrinks by more than 20%. While GitHub Actions is locked for billing it cannot run; refresh by hand with the same script (`node scripts/tle-refresh.mjs`, or `--from DIR` with files downloaded elsewhere).

Do not invent objects.

Live path: Mission and Sentinel ask the Pages Function `/api/tle/<stations|visual|weather>` first (`functions/api/tle/[group].js`). It fetches Celestrak's GP endpoint with a descriptive User-Agent, runs the same checks as `scripts/tle-refresh.mjs` (both import `functions/_lib/tle.js`), and caches the answer at the edge for 3 hours, so Celestrak sees at most one request per group per Cloudflare location per 3 hours (its guidance is no re-download inside 2 hours). It keeps a last good copy for 7 days and, after any failure, backs off (30 min; 6 h for 403 or 429). If Celestrak errors it serves the last good copy, or these committed files, whichever has the newer orbit data. Response headers: `x-tle-source` (celestrak, edge-cache-stale or static-snapshot), `x-tle-cache` (HIT, MISS, STALE, FALLBACK), `x-tle-fetched-at`, `x-tle-age-seconds`, `x-tle-newest-epoch`, `x-tle-error`. `?simulate=error` skips Celestrak and shows the fallback. `assets/exo-tle.js` falls back to these files in the browser if the function fails. Every screen still works out the age from the epochs in the text. The files here remain the last resort and are still refreshed by hand with `node scripts/tle-refresh.mjs` while GitHub Actions is billing-locked.
