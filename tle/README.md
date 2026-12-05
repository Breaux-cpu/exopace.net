# TLE snapshot

Pulled from Celestrak `gp.php` GROUP=stations|visual|weather FORMAT=tle on 2026-12-05 (by hand via scripts/tle-refresh.mjs --from).

Guest browsers get 403 from celestrak.org. These files are the same catalogs, served same-origin. The MOC labels that **FEED CACHED** — not LIVE, not SYNTHETIC. Mission shows their age in plain words ("ORBIT DATA 14 HOURS OLD", and in the selection card "good until …"); after 7 days it says ORBIT DATA OUT OF DATE and marks pass times NOT EXACT. Sentinel shows the same age.

Refresh: `.github/workflows/tle-refresh.yml` runs `node scripts/tle-refresh.mjs` on Mondays and Thursdays and commits only if every record passes its checksum, the ISS is present and no group shrinks by more than 20%. While GitHub Actions is locked for billing it cannot run; refresh by hand with the same script (`node scripts/tle-refresh.mjs`, or `--from DIR` with files downloaded elsewhere).

Do not invent objects.
