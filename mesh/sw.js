const CACHE = "exopace-mesh-v95";
// Do not precache index.html — in-place CSS (composer / pathLbl) must not pin.
const SHELL = ["/assets/exo-modern.css", "/assets/exo-tokens.css", "/assets/exo-tabs.js", "/assets/exo-cmd.js", "/assets/exo-link.js", "/assets/exo-sentinel.js", "/assets/exo-bus.js"];
const ASSETS = [
  "three.min.js?v=2",
  "manifest.json",
  "icon.svg",
"favicon.svg",
  "icon-maskable.svg",
  "icon-192.png",
  "icon-512.png",
  "apple-touch-icon.png",
  "textures/earth-day.jpg",
  "textures/earth-night.jpg",
  "textures/earth-water.png",
];

// Mesh boot shell (Wave 18). Mesh registers this worker from app.js, and on a first visit app.js and
// the other boot scripts load before the worker controls the page, so they were never cached and an
// offline reload left the tabs and CONNECT dead. Saved on install by pathname, read only when the
// network fails; online always takes the network answer. Each file is fetched on its own.
const BOOT = [
  "/mesh/manifest.json",
  "/mesh/favicon.ico",
  "/mesh/favicon.svg",
  "/mesh/apple-touch-icon.png",
  "/assets/fonts/ibm-plex-sans-latin.woff2",
  "/assets/fonts/ibm-plex-mono-500-latin.woff2",
  "/assets/fonts/ibm-plex-mono-600-latin.woff2",
  "/assets/exo-fonts.css",
  "/assets/exo-modern.css",
  "/assets/exo-tokens.css",
  "/assets/exo-layout.css",
  "/assets/exo-layout.js",
  "/mesh/mesh-deck.css",
  "/mesh/env.js",
  "/mesh/protocol.js",
  "/mesh/store.js",
  "/mesh/heard.js",
  "/mesh/peertracks.js",
  "/mesh/app.js",
  "/assets/exo-webserial.js",
  "/maps/mgrs.js",
  "/assets/exo-bus.js",
  "/assets/exo-state.js",
  "/assets/exo-dem.js",
  "/assets/exo-link.js",
  "/assets/exo-df.js",
  "/assets/exo-room.js",
  "/assets/exo-aar.js",
  "/assets/exo-tabs.js",
  "/assets/exo-mesh-router.js",
  "/assets/exo-nostr-sync.js",
  "/assets/exo-cmd.js",
  "/mesh/globe.js",
  "/mesh/three.min.js",
  "/assets/exo-horizon.jpg",
  "/assets/fonts/ibm-plex-mono-400-latin.woff2",
  "/assets/fonts/ibm-plex-mono-700-latin.woff2",
  "/favicon.ico",
];

function precacheBoot(cache) {
  return Promise.all(BOOT.map((path) =>
    fetch(path, { cache: "reload" }).then((r) => (r.ok ? cache.put(path, r) : null)).catch(() => null),
  ));
}

function bootAsset(url) {
  return BOOT.indexOf(url.pathname) !== -1;
}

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

// Save the Mesh page itself on install, so a first visit works offline right away. Stored under
// "/mesh/" and read only when the network fails; online always takes the no-store network answer.
function precachePage(cache) {
  return fetch("/mesh/", { cache: "reload" }).then((r) => (r.ok ? cache.put("/mesh/", r) : null)).catch(() => null);
}

// Offline navigation fallback: the exact request, then the path without ?query, then /mesh/ or /mesh/index.html.
function matchPage(req, url) {
  const p = url.pathname;
  const alt = p.endsWith("/") ? p + "index.html" : p.endsWith("/index.html") ? p.slice(0, -"index.html".length) : p + "/";
  return caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match(p)).then((m) => m || caches.match(alt));
}

function noStore(url) {
  const p = url.pathname;
  return (
    shellAsset(url) ||
    /(?:^|\/)(app|env|protocol|store|globe|heard)\.js$/.test(p) ||
    p === "/mesh" ||
    p === "/mesh/" ||
    p === "/mesh/index.html"
  );
}

function skip(url) {
  if (url.origin !== location.origin) return true;
  // Shared chrome is outside /mesh/ but this page loads it. Cache those two only.
  if (shellAsset(url)) return false;
  // Boot files outside /mesh/ (shared layout, fonts, grid helper) are served by this worker too.
  if (bootAsset(url)) return false;
  // Node AP CSVs and anything outside this PWA scope.
  if (!url.pathname.startsWith("/mesh")) return true;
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
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all([c.addAll(ASSETS), precacheShell(c), precachePage(c), precacheBoot(c)])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k.startsWith("exopace-mesh")).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (skip(url)) return;
  e.respondWith(
    fetch(e.request, noStore(url) ? { cache: "no-store" } : undefined)
      .then((r) => {
        // Keep a last-known-good copy of the in-place JS + shell too. This is
        // NOT precaching and never pins: online always takes the no-store
        // network answer above, so a deploy still lands on the next load. The
        // copy is only ever read from the .catch below. Without it a field
        // radio with no signal fetched app.js -> cache miss -> caches.match("./")
        // -> undefined -> respondWith(undefined) -> the PWA failed to boot at all.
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
          // Precached boot files are stored by pathname; the page may ask with any ?v=.
          if (bootAsset(url) || shellAsset(url)) {
            return caches.match(e.request, { ignoreSearch: true }).then((q) => q || caches.match(url.pathname)).then((s) => s || offline());
          }
          if (isNav(e.request)) return matchPage(e.request, url).then((i) => i || caches.match("/mesh/").then((h) => h || caches.match("/mesh/index.html")).then((h) => h || offline()));
          return caches.match(e.request, { ignoreSearch: true }).then((q) => q || offline());
        }),
      ),
  );
});
