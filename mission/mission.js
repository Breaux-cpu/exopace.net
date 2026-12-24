/* Mission page helpers.
   1. No stars: turn off the Cesium skybox, sun and moon once the viewer exists.
   2. Below desktop: a thumb bar (LAYERS · STATION · VIEW) and one sheet (a bottom
      sheet on phones, a left side panel on landscape, Fold inner and tablets).
      The layer list, traffic toggles, camera modes, time bar and LOCATE move into
      the sheet while that layout applies and go back to where they were on desktop. Every control keeps its own handler; nothing is re-implemented. */
(function () {
  var tries = 0;
  function sky() {
    var v = window.EXOPACE_VIEWER;
    var scene = v && v.scene;
    if (!scene) {
      if (++tries < 240) setTimeout(sky, 250);
      return;
    }
    if (scene.skyBox) scene.skyBox.show = false;
    if (scene.sun) scene.sun.show = false;
    if (scene.moon) scene.moon.show = false;
    scene.requestRenderMode = true;
    scene.maximumRenderTimeChange = 0.25; /* re-render when sim time moves >=0.25 s so satellites stay live (~4 fps at 1x, every frame at 10x/60x) */
    if (!v.__exoIdleHeartbeat) {
      v.__exoIdleHeartbeat = true;
      var lastInputAt = 0;
      var markInput = function () { lastInputAt = Date.now(); };
      window.addEventListener("pointerdown", markInput, { passive: true, capture: true });
      window.addEventListener("keydown", markInput, { passive: true, capture: true });
      var tickId = setInterval(function () {
        if (v.isDestroyed && v.isDestroyed()) {
          clearInterval(tickId);
          window.removeEventListener("pointerdown", markInput, true);
          window.removeEventListener("keydown", markInput, true);
          return;
        }
        if (document.hidden || !v.scene || Date.now() - lastInputAt < 600) return;
        v.scene.requestRender();
      }, 2000);
    }
    applyCesiumInsets();
  }

  /* Never pad #globe: CSS padding shrinks the Cesium canvas (box-sizing) and at
     phone widths can leave a ~30px-wide surface that paints black. HUD overlays
     the full-size globe. Resize only after the host has a real box, and only
     when that box or the viewer actually changes. */
  var insetTimer = 0;
  var lastGlobeBox = "";
  var lastViewer = null;
  function applyCesiumInsets() {
    var v = window.EXOPACE_VIEWER;
    var globe = document.getElementById("globe");
    if (!globe) return;
    var gr = globe.getBoundingClientRect();
    if (gr.width < 40 || gr.height < 40) return;
    globe.style.padding = "0px";
    var key = Math.round(gr.width) + "x" + Math.round(gr.height);
    if (key === lastGlobeBox && v === lastViewer) return;
    lastGlobeBox = key;
    lastViewer = v;
    if (v && typeof v.resize === "function") v.resize();
    if (v && v.scene && typeof v.scene.requestRender === "function") v.scene.requestRender();
  }
  function scheduleCesiumInsets() {
    if (insetTimer) clearTimeout(insetTimer);
    insetTimer = setTimeout(applyCesiumInsets, 50);
  }

  sky();
  applyCesiumInsets();

  var PHONE = window.matchMedia("(max-width: 1099px), (max-height: 500px)");   // compact: thumb bar + sheet
  var ROOMY = window.matchMedia("(min-width: 720px) and (min-height: 501px)");  // Fold inner / tablet: panel starts open
  var hud, thumb, sheet, title, panes = {}, marks = [], moved = false, pane = null;

  function el(tag, attrs, html) {
    var n = document.createElement(tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (html != null) n.innerHTML = html;
    return n;
  }
  function reactButton(label) {
    var list = hud ? hud.querySelectorAll(".camstrip > .btn") : [];
    for (var i = 0; i < list.length; i++) if (list[i].textContent.trim() === label) return list[i];
    return null;
  }
  function stationOpen() { return !!(hud && hud.querySelector(".station")); }

  function build() {
    thumb = el("div", { id: "mi-thumb", role: "toolbar", "aria-label": "Mission tools" });
    thumb.innerHTML =
      '<button type="button" data-mi="layers" aria-controls="mi-sheet" aria-expanded="false">LAYERS<small id="mi-layers-state">SATS · FEEDS</small></button>' +
      '<button type="button" data-mi="station" aria-pressed="false">STATION<small id="mi-station-state">PASSES</small></button>' +
      '<button type="button" data-mi="view" aria-controls="mi-sheet" aria-expanded="false">VIEW<small id="mi-view-state">MOC · LIVE</small></button>';
    sheet = el("section", { id: "mi-sheet", role: "dialog", "aria-labelledby": "mi-sheet-title", hidden: "" });
    sheet.innerHTML =
      '<div class="mi-sheet-head"><h2 id="mi-sheet-title">LAYERS</h2><button type="button" id="mi-sheet-close" aria-label="Close">✕</button></div>' +
      '<div class="mi-sheet-body">' +
      '<div class="mi-pane" id="mi-pane-layers" hidden><p class="mi-label">SATELLITE LAYERS</p><div data-slot="layers"></div><p class="mi-label">LIVE FEEDS</p><div data-slot="traffic"></div></div>' +
      '<div class="mi-pane" id="mi-pane-view" hidden><p class="mi-label">CAMERA</p><div data-slot="camstrip"></div><p class="mi-label">TIME</p><div data-slot="timebar"></div><div data-slot="locate"></div></div>' +
      "</div>";
    title = sheet.querySelector("#mi-sheet-title");
    panes.layers = sheet.querySelector("#mi-pane-layers");
    panes.view = sheet.querySelector("#mi-pane-view");
    hud.appendChild(sheet);
    hud.appendChild(thumb);
    thumb.addEventListener("click", onThumb);
    sheet.querySelector("#mi-sheet-close").addEventListener("click", function () { close(); });
    document.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && pane) close(); });
  }

  // Move a node into a sheet slot, leaving a marker so it can go back exactly.
  function park(node, slot) {
    if (!node || node.__miParked) return;
    var mark = document.createComment("mi-slot");
    node.parentNode.insertBefore(mark, node);
    marks.push([node, mark]);
    node.__miParked = true;
    sheet.querySelector('[data-slot="' + slot + '"]').appendChild(node);
  }
  function unparkAll() {
    while (marks.length) {
      var pair = marks.pop();
      if (pair[1].parentNode) pair[1].parentNode.insertBefore(pair[0], pair[1]);
      if (pair[1].parentNode) pair[1].parentNode.removeChild(pair[1]);
      pair[0].__miParked = false;
    }
  }
  function parkAll() {
    park(hud.querySelector(".layers"), "layers");
    park(document.getElementById("exo-traffic"), "traffic");
    park(hud.querySelector(".camstrip"), "camstrip");
    park(hud.querySelector(".timebar"), "timebar");
    park(document.getElementById("exo-locate"), "locate");
  }

  function sync() {
    var open = !!pane || stationOpen();
    if (open) document.body.setAttribute("data-mi-open", pane || "station");
    else document.body.removeAttribute("data-mi-open");
    if (!thumb) return;
    thumb.querySelector('[data-mi="layers"]').setAttribute("aria-expanded", String(pane === "layers"));
    thumb.querySelector('[data-mi="view"]').setAttribute("aria-expanded", String(pane === "view"));
    thumb.querySelector('[data-mi="station"]').setAttribute("aria-pressed", String(stationOpen()));
    var cam = hud.querySelector(".camstrip > .btn.on:not(:nth-child(1)):not(:nth-child(2))");
    var rate = hud.querySelector(".timebar .btn.on");
    var label = (cam ? cam.textContent.replace("⌂", "").trim() : "FREE") + " · " + (rate ? rate.textContent.trim() : "LIVE");
    var vs = document.getElementById("mi-view-state");
    if (vs && vs.textContent !== label) vs.textContent = label;
    var onCount = hud.querySelectorAll(".layers .btn.on").length + document.querySelectorAll("#exo-traffic-row > .btn.on").length;
    var ls = document.getElementById("mi-layers-state");
    var lt = onCount + " ON";
    if (ls && ls.textContent !== lt) ls.textContent = lt;
  }

  function open(name) {
    if (stationOpen()) { var s = reactButton("STATION"); if (s) s.click(); }
    pane = name;
    panes.layers.hidden = name !== "layers";
    panes.view.hidden = name !== "view";
    title.textContent = name === "layers" ? "LAYERS & FEEDS" : "VIEW & TIME";
    sheet.hidden = false;
    sync();
  }
  function close() {
    pane = null;
    if (sheet) sheet.hidden = true;
    sync();
  }
  function onThumb(ev) {
    var b = ev.target.closest && ev.target.closest("button[data-mi]");
    if (!b) return;
    var what = b.getAttribute("data-mi");
    if (what === "station") {
      close();
      var s = reactButton("STATION");
      if (s) s.click();
      setTimeout(sync, 50);
      return;
    }
    if (pane === what) close();
    else open(what);
  }

  function apply() {
    if (!hud) return;
    if (PHONE.matches) {
      var first = !moved;
      parkAll();
      moved = true;
      if (first && ROOMY.matches && !pane && !stationOpen()) open("layers");
    } else if (moved) {
      close();
      unparkAll();
      moved = false;
    }
    sync();
    scheduleCesiumInsets();
  }

  /* One plain line instead of a column of red OFFLINE rows when no ground
     station gear answers. The rows stay underneath for operators. */
  function noHardwareNote() {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    var head = Array.prototype.find.call(station.querySelectorAll("h3"), function (h) { return /^RF CHAIN/.test(h.textContent); });
    if (!head) return;
    var kv = head.nextElementSibling && head.nextElementSibling.classList.contains("mi-nohw") ? head.nextElementSibling.nextElementSibling : head.nextElementSibling;
    if (!kv) return;
    var spans = kv.querySelectorAll("span");
    var off = spans.length > 0 && Array.prototype.every.call(spans, function (sp) { return sp.classList.contains("stoff") && !/PROBING/.test(sp.textContent); });
    var note = station.querySelector(".mi-nohw");
    if (off && !note) {
      note = el("p", { "class": "mi-nohw" });
      note.textContent = "No ground-station hardware connected. Passes still work; radio, rotator and mesh need that gear.";
      head.after(note);
    } else if (!off && note) note.remove();
  }

  /* VISIBLE PASS REMINDERS in the STATION panel: a calendar file of passes you can see by eye.
     The math (exo-visible.js) loads only when someone presses DOWNLOAD .ICS. */
  var icsObs = { lat: 35.3418, lon: -89.897, heightKm: 0.09, place: "EXOpace GS, Millington, TN" };
  var GS_PLACE = icsObs.place;
  function icsBlock() {
    var station = hud && hud.querySelector(".station");
    if (!station || station.querySelector(".mi-ics")) return;
    var box = el("div", { "class": "mi-ics" });
    box.innerHTML =
      "<h3>VISIBLE PASS REMINDERS</h3>" +
      '<p class="mi-ics-note">Visible passes for the next 7 days. The calendar file adds a 10-minute reminder for each.</p>' +
      '<label class="mi-ics-label" for="mi-ics-sat">Satellite</label>' +
      '<select id="mi-ics-sat"><option value="25544">ISS</option><option value="48274">CSS Tiangong (Tianhe)</option></select>' +
      '<button type="button" class="btn" id="mi-ics-here">USE MY LOCATION</button>' +
      '<button type="button" class="btn" id="mi-ics-get">DOWNLOAD .ICS</button>' +
      '<p class="mi-ics-note" id="mi-ics-status" role="status" aria-live="polite"></p>';
    station.appendChild(box);
    box.querySelector("#mi-ics-status").textContent = "For " + icsObs.place + ".";
    box.querySelector("#mi-ics-here").addEventListener("click", icsLocate);
    box.querySelector("#mi-ics-get").addEventListener("click", icsDownload);
  }
  function icsSay(t) { var s = document.getElementById("mi-ics-status"); if (s) s.textContent = t; }
  function icsLocate() {
    if (!navigator.geolocation) { icsSay("This browser can't share a location. Passes stay for " + GS_PLACE + "."); return; }
    icsSay("Finding your location…");
    navigator.geolocation.getCurrentPosition(function (pos) {
      icsObs = { lat: pos.coords.latitude, lon: pos.coords.longitude, heightKm: (pos.coords.altitude || 0) / 1000, place: "your location (" + pos.coords.latitude.toFixed(2) + ", " + pos.coords.longitude.toFixed(2) + ")" };
      icsSay("For " + icsObs.place + ".");
    }, function (err) {
      icsSay((err && err.code === 1 ? "Location is blocked for this site" : "No location fix") + ". Passes stay for " + icsObs.place + ".");
    }, { timeout: 10000 });
  }
  function tleRow(text, norad) {
    var lines = String(text).split(/\r?\n/);
    for (var i = 1; i < lines.length - 1; i++) {
      var l1 = lines[i].trim();
      if (l1.indexOf("1 ") === 0 && String(parseInt(l1.slice(2, 7), 10)) === norad) return { name: lines[i - 1].trim(), norad: norad, l1: l1, l2: lines[i + 1].trim() };
    }
    return null;
  }
  function tleEpochMs(l1) {
    var yy = parseInt(l1.slice(18, 20), 10), day = parseFloat(l1.slice(20, 32));
    return Date.UTC(yy < 57 ? 2000 + yy : 1900 + yy, 0, 1) + (day - 1) * 86400000;
  }
  function when(ms) {
    return new Date(ms).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  }
  async function icsDownload() {
    var btn = document.getElementById("mi-ics-get"), sel = document.getElementById("mi-ics-sat");
    if (btn) btn.disabled = true;
    try {
      icsSay("Working out visible passes…");
      var V = await import("/assets/exo-visible.js?v=1");
      var tleText;
      if (window.EXO_TLE) tleText = (await window.EXO_TLE.fetchGroup("stations")).text;
      else {
        var res = await fetch("/tle/stations.txt", { cache: "no-store" });
        if (!res.ok) throw new Error("tle " + res.status);
        tleText = await res.text();
      }
      var row = tleRow(tleText, sel ? sel.value : "25544");
      if (!row) { icsSay("That satellite is not in the orbit data right now."); return; }
      var now = Date.now(), ageDays = (now - tleEpochMs(row.l1)) / 86400000;
      var list = V.visiblePasses(row, icsObs, now, 7);
      var stale = ageDays > 7;
      var source = "Computed by EXOpace from Celestrak orbit data dated " + new Date(tleEpochMs(row.l1)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + (stale ? " (OUT OF DATE: times may be off by minutes)" : "") + ". Times can shift a little as the orbit changes; check again the day before.";
      if (!list.length) { icsSay("No visible " + row.name + " passes in the next 7 days for " + icsObs.place + ". Nothing to download."); return; }
      var ics = V.buildIcs(list, { name: row.name, norad: row.norad, place: icsObs.place, lat: icsObs.lat, lon: icsObs.lon, source: source, now: now });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
      a.download = "exopace-" + row.name.split(" ")[0].toLowerCase() + "-visible-passes.ics";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      var first = list[0];
      icsSay(list.length + " visible " + row.name + " pass" + (list.length === 1 ? "" : "es") + " in the next 7 days for " + icsObs.place + ". First: " + when(first.start) + ", up to " + Math.round(first.maxEl) + "°, " + V.compass(first.startAz) + " to " + V.compass(first.endAz) + ". Calendar file downloaded." + (stale ? " Orbit data is out of date, so times may be off by minutes." : ""));
    } catch (err) {
      icsSay("Could not work out passes. Check the connection and try again.");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* Plain-language hover help for the short HUD labels (desktop pointer users). */
  var HELP = {
    "⌂ MOC": "Home view over the EXOpace ground station",
    "FLY": "Free camera: drag to fly anywhere",
    "FOLLOW": "Camera follows the locked satellite",
    "SAT-CAM": "View from the locked satellite",
    "CINE": "Slow cinematic camera",
    "ATMO": "Atmosphere glow around the globe",
    "ORBITS": "Orbit paths",
    "LABELS": "Satellite name labels",
    "HOLD": "Pause time",
    "LIVE": "Back to the current time",
    "10×": "Run time 10 times faster",
    "60×": "Run time 60 times faster"
  };
  function labelHelp() {
    if (!hud) return;
    hud.querySelectorAll("button").forEach(function (b) {
      if (b.title) return;
      var t = b.textContent.replace(/\s+/g, " ").trim();
      if (HELP[t]) b.title = HELP[t];
      else if (/^ARM /.test(t)) b.title = "Point the ground-station radio and rotator at this satellite (needs that hardware)";
    });
  }

  function start() {
    hud = document.querySelector(".hud");
    if (!hud || !hud.querySelector(".camstrip")) { setTimeout(start, 300); return; }
    build();
    apply();
    if (PHONE.addEventListener) PHONE.addEventListener("change", apply);
    else PHONE.addListener(apply);
    // exo-traffic.js mounts its rail and LOCATE a little later; park them when they show up.
    new MutationObserver(function () {
      if (PHONE.matches && moved) parkAll();
      sync();
      scheduleCesiumInsets();
    }).observe(hud, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    setInterval(function () { noHardwareNote(); labelHelp(); icsBlock(); }, 2000);
    /* Phones: tapping a pass locks that satellite, but the STATION sheet stayed
       over the globe, so nothing seemed to happen. Close it to show the lock. */
    document.addEventListener("click", function (ev) {
      if (!PHONE.matches || !ev.target.closest || !ev.target.closest(".station .passlist li")) return;
      setTimeout(function () {
        if (!stationOpen()) return;
        var s = reactButton("STATION");
        if (s) s.click();
        setTimeout(sync, 50);
      }, 250);
    });
    window.addEventListener("resize", scheduleCesiumInsets);
    if (window.visualViewport) window.visualViewport.addEventListener("resize", scheduleCesiumInsets);
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(scheduleCesiumInsets);
      ro.observe(hud);
      var globeEl = document.getElementById("globe");
      if (globeEl) ro.observe(globeEl);
      var rootEl = document.getElementById("root");
      if (rootEl) ro.observe(rootEl);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/* Landmark names: the globe app renders two <aside> panels without names. Name them so
   screen-reader landmark lists say what each is (and the two are told apart). */
(function () {
  var NAMES = { dossier: "Selected object", station: "Ground station" };
  function name() {
    Object.keys(NAMES).forEach(function (cls) {
      document.querySelectorAll("aside." + cls + ":not([aria-label])").forEach(function (el) { el.setAttribute("aria-label", NAMES[cls]); });
    });
  }
  name();
  new MutationObserver(name).observe(document.documentElement, { childList: true, subtree: true });
})();
