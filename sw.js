const CACHE = "exopace-moc-v184";
// Icons + manifest only. Never pin in-place HUD (index.html / env / overlay) —
// a stale SW precache is how guests first-painted ?v=11 after ?v=13 published.
const ASSETS = [
  "/manifest.json",
  "/icon.svg",
"/favicon.svg",
  "/icon-maskable.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
];
// Shared chrome. Online always revalidates; the pathname copy is the offline fallback
// for every ?v= the pages request.
const SHELL = ["/assets/exo-modern.css", "/assets/exo-tokens.css", "/assets/exo-scene.js", "/assets/exo-tabs.js", "/assets/exo-cmd.js", "/assets/exo-sentinel.js", "/assets/exo-audio.js", "/assets/exo-link.js", "/assets/exo-orbit.js", "/assets/exo-orbit-status.js", "/assets/exo-bus.js", "/assets/exo-layout.js", "/assets/exo-layout.css", "/assets/exo-home.css", "/assets/exo-home.js", "/assets/exo-home-scene.js", "/assets/home-planet-560.avif", "/assets/home-planet-560.webp", "/sentinel/rf/rf.css", "/sentinel/rf/matcher.js", "/sentinel/rf/scan.js", "/sentinel/rf/store.js", "/sentinel/rf/ui.js", "/sentinel/rf/quiet.js", "/sentinel/rf/presets/global.json"];

function shellAsset(url) {
  return SHELL.indexOf(url.pathname) !== -1;
}

function precacheShell(cache) {
  return Promise.all(SHELL.map((path) =>
    fetch(path, { cache: "reload" }).then((r) => {
      if (!r.ok) throw new Error(path);
      return cache.put(path, r);
    }),
  ));
}

// Page copies for offline use from the very first visit. They are stored under the folder path and
// read only when the network fails; online always takes the no-store network answer, so a deploy
// still lands on the next load. Each page is fetched on its own so one failure does not block install.
const PAGES = ["/", "/mission/", "/sentinel/", "/cameras/", "/system/", "/signin/"];
function precachePages(cache) {
  return Promise.all(PAGES.map((path) =>
    fetch(path, { cache: "reload" }).then((r) => (r.ok ? cache.put(path, r) : null)).catch(() => null),
  ));
}

// Offline navigation fallback: the exact request, then the same path without ?query, then the
// folder form (/x/ <-> /x/index.html).
function matchPage(req, url) {
  const p = url.pathname;
  const alt = p.endsWith("/") ? p + "index.html" : p.endsWith("/index.html") ? p.slice(0, -"index.html".length) : p + "/";
  return caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match(p)).then((m) => m || caches.match(alt));
}

function noStore(url) {
  const p = url.pathname;
  return (
    shellAsset(url) ||
    p === "/" ||
    p === "/index.html" ||
    p === "/signin" ||
    p === "/signin/" ||
    p === "/signin/index.html" ||
    p === "/env.js" ||
    p === "/pwa-install.js" ||
    p === "/moc-phone.css" ||
    p === "/assets/index-B5yAHF7-.js" ||
    p === "/exo-traffic.js" ||
    p === "/mission" ||
    p === "/mission/" ||
    p === "/mission/index.html"
  );
}

function skip(url) {
  if (url.origin !== location.origin) return true;
  const p = url.pathname;
  // Mesh radio and SDR app have their own scopes. Never steal them.
  if (p === "/mesh" || p.startsWith("/mesh/")) return true;
  if (p === "/radio" || p.startsWith("/radio/")) return true;
  if (p === "/maps" || p.startsWith("/maps/")) return true;
  if (p.startsWith("/api/terrain/") || p.startsWith("/api/geocode") || p.startsWith("/api/overlay")) return true;
  if (p.startsWith("/cesium/")) return true;
  if (p.startsWith("/protocol/")) return true;
  if (p.startsWith("/scripts/")) return true;
  if (p.startsWith("/tle/")) return true;
  // Orbit data from the edge function has its own 3 h cache and a last-good copy; never keep a second one here.
  if (p.startsWith("/api/tle/")) return true;
  // Airport weather has a 5 min edge copy; a stale SW copy would show old reports.
  if (p.startsWith("/api/weather/metar")) return true;
  // Airspace (TFRs, SIGMETs) has the same 5 min edge copy; restrictions must never come from an old SW copy.
  if (p.startsWith("/api/weather/airspace")) return true;
  if (p.startsWith("/api/weather/sondes") || p.startsWith("/api/weather/storms")) return true;
  // Space weather has a 5 min edge copy; the SW must not keep an older reading.
  if (p.startsWith("/api/space-weather")) return true;
  // Seismic (USGS) has a 5 min edge copy; the SW must not keep an older quake list.
  if (p.startsWith("/api/seismic")) return true;
  // Conjunctions (SOCRATES) has a 15 min edge copy; the SW must not keep an older watchlist.
  if (p.startsWith("/api/conjunctions")) return true;
  // Natural hazards (NASA EONET) has a 5 min edge copy; the SW must not keep an older hazard list.
  if (p.startsWith("/api/hazards")) return true;
  // Emergency alerts (GDACS + NWS) has a 5 min edge copy; the SW must not keep an older alert list.
  if (p.startsWith("/api/alerts")) return true;
  // Aurora forecast (NOAA OVATION) has a 5 min edge copy; the SW must not keep an older grid.
  if (p.startsWith("/api/aurora")) return true;
  // HF radio absorption (NOAA SWPC D-RAP) has a 5 min edge copy; the SW must not keep an older grid.
  if (p.startsWith("/api/hf-blackout")) return true;
  if (p.startsWith("/api/launches") || p.startsWith("/api/volcanoes") || p.startsWith("/api/smoke") || p.startsWith("/api/marine") || p.startsWith("/api/pireps") || p.startsWith("/api/tides") || p.startsWith("/api/forecast") || p.startsWith("/api/flood") || p.startsWith("/api/hydro") || p.startsWith("/api/airport-events") || p.startsWith("/api/satcat") || p.startsWith("/api/tfr-detail") || p.startsWith("/api/marine-warnings") || p.startsWith("/api/vaac") || p.startsWith("/api/navwarn") || p.startsWith("/api/ca-alerts")) return true;
  // Tsunami bulletins (NOAA Tsunami.gov) have a 5 min edge copy; the SW must not keep an older bulletin.
  if (p.startsWith("/api/tsunami")) return true;
  if (p.startsWith("/firmware/")) return true;
  if (/\.(md|csv|geojson)$/i.test(p)) return true;
  return false;
}

function isNav(req) {
  return req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html");
}

// Never hand respondWith an undefined promise value: that surfaces as a hard
// network error instead of a miss.
function offline() {
  return new Response("", { status: 504, statusText: "EXOpace offline: not cached" });
}

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.all([c.addAll(ASSETS), precacheShell(c), precachePages(c)])).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k.startsWith("exopace-moc")).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (skip(url)) return;
  e.respondWith(
    fetch(e.request, noStore(url) ? { cache: "no-store" } : undefined)
      .then((r) => {
        // Last-known-good copy of the in-place HUD too. Not precaching and it
        // never pins: online always takes the no-store network answer above, so
        // a deploy lands on the next load. Read only from the .catch below --
        // without it an offline MOC missed /index.html and hard-failed.
        if (r.ok && r.type === "basic") {
          const copy = r.clone();
          const bare = shellAsset(url) ? r.clone() : null;
          caches.open(CACHE).then((c) => {
            const jobs = [c.put(e.request, copy)];
            if (bare) jobs.push(c.put(url.pathname, bare));
            return Promise.all(jobs);
          });
        }
        return r;
      })
      .catch(() =>
        caches.match(e.request).then((m) => {
          if (m) return m;
          if (shellAsset(url)) return caches.match(url.pathname).then((s) => s || offline());
          if (isNav(e.request) || url.pathname.startsWith("/lock/")) {
            // This page's own saved copy first (/x/, /x/index.html, with or without ?query).
            return matchPage(e.request, url).then((hit) => {
              if (hit) return hit;
              // Mission routes fall back to the last Mission copy; everything else to the home page.
              const mission = url.pathname.startsWith("/mission") || url.pathname.startsWith("/lock/");
              const first = mission ? "/mission/" : "/";
              const second = mission ? "/mission/index.html" : "/index.html";
              return caches.match(first).then((i) => i || caches.match(second).then((j) => j || offline()));
            });
          }
          return offline();
        }),
      ),
  );
});
