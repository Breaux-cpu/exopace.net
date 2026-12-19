const CACHE = "exopace-maps-v80";
const SHARED = ["/assets/exo-modern.css", "/assets/exo-tokens.css", "/assets/exo-tabs.js", "/assets/exo-cmd.js", "/assets/exo-link.js", "/assets/exo-bus.js",
  // Also loaded by /maps/ at start; without them an offline reload came up unstyled.
  "/assets/exo-layout.css", "/assets/exo-layout.js", "/assets/exo-dem.js", "/assets/exo-state.js", "/assets/exo-decide.js", "/assets/exo-config.js"];
const SHELL = [
  "/maps/",
  "/maps/index.html",
  "/maps/maps.css?v=29",
  "/maps/layout.js?v=1",
  "/maps/host.json",
  "/maps/mgrs.js?v=1",
  "/maps/measure.js?v=6",
  "/maps/sheets.js?v=10",
  "/maps/terrain.js?v=8",
  "/maps/contour-worker.js?v=1",
  "/maps/style.js?v=18",
  "/maps/print.js?v=8",
  "/maps/atak.js?v=3",
  "/maps/search.js?v=1",
  "/maps/garmin.js?v=2",
  "/maps/overlays.js?v=6",
  "/maps/areas.js?v=1",
  "/maps/mbtiles.js?v=1",
  "/maps/topo.js?v=5",
  "/maps/field.js?v=4",
  "/maps/tracks.js?v=1",
  "/maps/marks.js?v=1",
  "/maps/app.js?v=45",
  "/maps/routewx.js?v=2",
  "/maps/routecams.js?v=1",
  "/maps/vendor/maplibre-gl.js?v=1",
  // Offline map files (saved PMTiles areas / archives) need these on a first-visit offline reload.
  "/maps/vendor/pmtiles.js?v=1",
  "/maps/pmvault.js?v=1",
  "/maps/vendor/maplibre-gl.css?v=1",
  "/maps/manifest.webmanifest",
  "/icon.svg",
"/favicon.svg",
];

// Cloudflare Pages answers /maps/index.html with a 308 to /maps/, so a stored copy of it is a
// redirected response, and the browser refuses a redirected response for a page load. Re-wrap it.
function plain(res) {
  if (!res || !res.redirected) return res;
  return res.blob().then((body) => new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers }));
}

function mapsPage() {
  return caches.match("/maps/").then((m) => m || caches.match("/maps/index.html")).then(plain);
}

// Never hand respondWith an undefined value: that surfaces as a hard network error.
function offline() {
  return new Response("", { status: 504, statusText: "EXOpace offline: not cached" });
}

function shared(url) {
  return SHARED.indexOf(url.pathname) !== -1;
}

function precacheShared(cache) {
  return Promise.all(SHARED.map((path) =>
    fetch(path, { cache: "reload" }).then((r) => {
      if (!r.ok) throw new Error(path);
      return cache.put(path, r);
    }),
  ));
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all([cache.addAll(SHELL), precacheShared(cache)])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("exopace-maps") && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // OFFLINE AREAS: elevation tiles saved in an exopace-area-* cache win, so relief draws with no signal.
  if (url.pathname.startsWith("/api/terrain/")) {
    event.respondWith(caches.match(url.pathname, { ignoreVary: true, ignoreSearch: true }).then((hit) => hit || fetch(req)));
    return;
  }
  if (!url.pathname.startsWith("/maps/") && (url.pathname !== "/icon.svg" && url.pathname !== "/favicon.svg") && !shared(url)) return;
  event.respondWith(
    fetch(shared(url) ? new Request(req, { cache: "reload" }) : req).then((res) => {
      if (res.ok && (url.pathname.startsWith("/maps/") || shared(url))) {
        const copy = res.clone();
        const bare = shared(url) ? res.clone() : null;
        caches.open(CACHE).then((cache) => {
          const jobs = [cache.put(req, copy)];
          if (bare) jobs.push(cache.put(url.pathname, bare));
          return Promise.all(jobs);
        });
      }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => (req.mode === "navigate" ? plain(hit) : hit)).then((hit) => {
      if (hit) return hit;
      if (shared(url)) return caches.match(url.pathname).then((s) => s || mapsPage());
      // Same file without ?query, then, for page loads only, the Field Maps page itself (/maps/ or /maps/index.html).
      // Scripts and data never get the HTML page back (that threw "Unexpected token '<'"); they get a plain 504.
      return caches.match(url.pathname).then((s) => (req.mode === "navigate" ? plain(s) : s)).then((s) => s || (req.mode === "navigate" ? mapsPage() : undefined)).then((s) => s || offline());
    })),
  );
});
