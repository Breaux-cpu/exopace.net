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
    scene.maximumRenderTimeChange = 1.5; /* slow idle redraw cadence (~1.5 s); user input and data updates still call requestRender() immediately */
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
  var insetFrame = 0;
  var lastGlobeBox = "";
  var lastViewer = null;
  function applyCesiumInsets() {
    var v = window.EXOPACE_VIEWER;
    var globe = document.getElementById("globe");
    if (!globe) return;
    var gr = globe.getBoundingClientRect();
    if (gr.width < 40 || gr.height < 40) return;
    var padDirty = globe.style.padding && globe.style.padding !== "0px";
    if (padDirty) globe.style.padding = "0px";
    var key = Math.round(gr.width) + "x" + Math.round(gr.height);
    if (key === lastGlobeBox && v === lastViewer) return;
    lastGlobeBox = key;
    lastViewer = v;
    if (!v || typeof v.resize !== "function") return;
    var cv = v.canvas;
    var needsResize = padDirty || !cv || Math.abs(cv.clientWidth - gr.width) > 1 || Math.abs(cv.clientHeight - gr.height) > 1;
    if (!needsResize) return;
    if (insetFrame) cancelAnimationFrame(insetFrame);
    insetFrame = requestAnimationFrame(function () {
      insetFrame = 0;
      if (v && typeof v.resize === "function") v.resize();
      if (v && v.scene && typeof v.scene.requestRender === "function") v.scene.requestRender();
    });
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
      '<button type="button" data-mi="view" aria-controls="mi-sheet" aria-expanded="false">VIEW<small id="mi-view-state">MOC · LIVE</small></button>' +
      '<button type="button" data-mi="investigate" aria-controls="mi-sheet" aria-expanded="false" title="Local image GPS and a public-page check">INVEST<small id="mi-investigate-state">IMAGE</small></button>';
    sheet = el("section", { id: "mi-sheet", role: "dialog", "aria-labelledby": "mi-sheet-title", hidden: "" });
    sheet.innerHTML =
      '<div class="mi-sheet-head"><h2 id="mi-sheet-title">LAYERS</h2><button type="button" id="mi-sheet-close" aria-label="Close">✕</button></div>' +
      '<div class="mi-sheet-body">' +
      '<div class="mi-pane" id="mi-pane-layers" hidden><p class="mi-label">SATELLITE LAYERS</p><div data-slot="layers"></div><p class="mi-label">LIVE FEEDS</p><div data-slot="traffic"></div></div>' +
      '<div class="mi-pane" id="mi-pane-view" hidden><p class="mi-label">CAMERA</p><div data-slot="camstrip"></div><p class="mi-label">TIME</p><div data-slot="timebar"></div><div data-slot="locate"></div></div>' +
      '<div class="mi-pane" id="mi-pane-investigate" hidden><div data-slot="investigate"></div></div>' +
      "</div>";
    title = sheet.querySelector("#mi-sheet-title");
    panes.layers = sheet.querySelector("#mi-pane-layers");
    panes.view = sheet.querySelector("#mi-pane-view");
    panes.investigate = sheet.querySelector("#mi-pane-investigate");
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
    park(document.getElementById("exo-investigate"), "investigate");
  }

  function sync() {
    var open = !!pane || stationOpen();
    if (open) document.body.setAttribute("data-mi-open", pane || "station");
    else document.body.removeAttribute("data-mi-open");
    if (!thumb) return;
    thumb.querySelector('[data-mi="layers"]').setAttribute("aria-expanded", String(pane === "layers"));
    thumb.querySelector('[data-mi="view"]').setAttribute("aria-expanded", String(pane === "view"));
    thumb.querySelector('[data-mi="investigate"]').setAttribute("aria-expanded", String(pane === "investigate"));
    thumb.querySelector('[data-mi="station"]').setAttribute("aria-pressed", String(stationOpen()));
    var inv = document.getElementById("mi-investigate-state");
    if (inv && window.EXO_CASE) {
      var pins = window.EXO_CASE.count();
      var pinLabel = pins ? pins + " PINS" : "IMAGE";
      if (inv.textContent !== pinLabel) inv.textContent = pinLabel;
    }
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

  var PANE_TITLE = { layers: "LAYERS & FEEDS", view: "VIEW & TIME", investigate: "INVESTIGATE" };
  function setInvestigate(on) {
    var box = document.getElementById("exo-investigate");
    if (box) box.hidden = !on;
    if (on && window.EXO_INVESTIGATE && window.EXO_INVESTIGATE.refresh) window.EXO_INVESTIGATE.refresh();
  }
  function open(name) {
    if (stationOpen()) { var s = reactButton("STATION"); if (s) s.click(); }
    pane = name;
    panes.layers.hidden = name !== "layers";
    panes.view.hidden = name !== "view";
    panes.investigate.hidden = name !== "investigate";
    title.textContent = PANE_TITLE[name] || "MISSION";
    setInvestigate(name === "investigate");
    sheet.hidden = false;
    sync();
  }
  function close() {
    pane = null;
    setInvestigate(false);
    if (sheet) sheet.hidden = true;
    sync();
  }
  window.EXO_MISSION = {
    show: function (name) {
      if (!sheet) return;
      if (!PHONE.matches) {
        if (name === "investigate") setInvestigate(true);
        return;
      }
      open(name);
    },
    close: function () { close(); },
    rescan: function () { if (PHONE.matches && moved) parkAll(); },
  };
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

  /* Observer location shared between the locked-satellite OVERHEAD PASS countdown and STATION .ics reminders.
     Never auto-prompts geolocation: browser geolocation runs only when the user clicks MY LOCATION / USE MY LOCATION. */
  var GS_OBS = { lat: 35.3418, lon: -89.897, heightKm: 0.09, place: "EXOpace GS, Millington, TN", shortPlace: "EXOpace GS", mode: "gs" };
  var icsObs = Object.assign({}, GS_OBS);
  window.EXO_OBSERVER = Object.assign({}, icsObs);
  var GS_PLACE = GS_OBS.place;
  var visModPromise = null;
  function loadVisMod() {
    if (!visModPromise) visModPromise = import("/assets/exo-visible.js?v=1");
    return visModPromise;
  }

  /* Live NEXT OVERHEAD PASS & COUNTDOWN in the locked-satellite dossier (.dossier).
     Works for ANY locked satellite (including 6-digit NORAD spacecraft via live GP JSON satrec). */
  var passState = { key: "", satKey: "", obsKey: "", pass: null, computedAt: 0, loading: false, manualOpen: false };
  function obsKeyOf(o) { return o.mode + ":" + o.lat.toFixed(4) + "," + o.lon.toFixed(4); }
  function setText(el, val) { if (el && el.textContent !== val) el.textContent = val; }
  function setOn(el, flag) { if (el && el.classList.contains("on") !== !!flag) el.classList.toggle("on", !!flag); }
  function shortDur(sec) {
    var s = Math.max(0, Math.round(sec || 0));
    var m = Math.floor(s / 60), r = s % 60;
    return m > 0 ? m + "m " + String(r).padStart(2, "0") + "s" : r + "s";
  }
  function localTime(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  }
  function localDayTime(ms) {
    var d = new Date(ms), now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return localTime(ms);
    return d.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  }
  function syncPassObserverButtons(box) {
    if (!box) return;
    var gs = box.querySelector('[data-obs="gs"]');
    var geo = box.querySelector('[data-obs="geo"]');
    var man = box.querySelector('[data-obs="manual"]');
    setOn(gs, icsObs.mode === "gs");
    setOn(geo, icsObs.mode === "geo");
    setOn(man, icsObs.mode === "manual" || passState.manualOpen);
    var form = box.querySelector(".mi-pass-form");
    if (form && form.hidden !== !passState.manualOpen) form.hidden = !passState.manualOpen;
    setText(box.querySelector(".mi-pass-place"), icsObs.shortPlace || icsObs.place);
  }
  function renderPassReadout(box, V) {
    if (!box) return;
    var cd = box.querySelector(".mi-pass-cd");
    var meta = box.querySelector(".mi-pass-meta");
    if (!cd || !meta) return;
    if (passState.loading) {
      setText(cd, "COMPUTING…");
      setText(meta, "Scanning next 48 h over " + (icsObs.shortPlace || icsObs.place));
      return;
    }
    var p = passState.pass;
    if (!p) {
      setText(cd, "NO PASS ≥10° (48 H)");
      setText(meta, "No overhead pass above 10° over " + (icsObs.shortPlace || icsObs.place) + " in the next 48 h.");
      return;
    }
    if (p.continuous) {
      setText(cd, "CONTINUOUS · EL " + Math.round(p.maxEl) + "° " + p.maxDir);
      setText(meta, "Continuously above 10° over " + (icsObs.shortPlace || icsObs.place) + " (az " + Math.round(p.maxAz) + "° " + p.maxDir + ").");
      return;
    }
    var now = Date.now();
    if (now >= p.end) {
      // Pass just finished; trigger a fresh calculation on next tick
      passState.key = "";
      updateDossierPass();
      return;
    }
    var fmt = V && V.formatCountdown ? V.formatCountdown : function (ms) { return Math.max(0, Math.round(ms / 1000)) + "s"; };
    if (now >= p.start) {
      setText(cd, "OVERHEAD NOW · LOS IN " + fmt(p.end - now));
    } else {
      setText(cd, "AOS IN " + fmt(p.start - now));
    }
    setText(meta,
      localDayTime(p.start) + " · MAX " + Math.round(p.maxEl) + "° · " +
      shortDur(p.durationSec) + " · " + p.startDir + " → " + p.endDir);
  }
  function setObserver(nextObs, note) {
    icsObs = Object.assign({}, nextObs);
    window.EXO_OBSERVER = Object.assign({}, icsObs);
    passState.key = "";
    icsSay(note || ("For " + icsObs.place + "."));
    updateDossierPass();
    updateDossierBearing();
    metarBlock(true);
    marineBlock(true);
        tidesBlock(true);
        ephemBlock(true);
        forecastBlock(true);
        floodBlock(true);
    try { window.dispatchEvent(new CustomEvent("exo:observer-changed", { detail: window.EXO_OBSERVER })); } catch (e) { /* ignore */ }
  }
  function locateUser(onStatus) {
    if (!navigator.geolocation) {
      var msg = "This browser can't share a location. Passes stay for " + icsObs.place + ".";
      if (onStatus) onStatus(msg);
      icsSay(msg);
      return;
    }
    if (onStatus) onStatus("Finding your location…");
    icsSay("Finding your location…");
    navigator.geolocation.getCurrentPosition(function (pos) {
      var lat = pos.coords.latitude, lon = pos.coords.longitude;
      var coordLabel = lat.toFixed(2) + ", " + lon.toFixed(2);
      passState.manualOpen = false;
      setObserver({
        lat: lat,
        lon: lon,
        heightKm: (pos.coords.altitude || 0) / 1000,
        place: "your location (" + coordLabel + ")",
        shortPlace: "My location (" + coordLabel + ")",
        mode: "geo",
      });
      if (onStatus) onStatus("");
    }, function (err) {
      var msg = (err && err.code === 1 ? "Location is blocked for this site" : "No location fix") + ". Passes stay for " + icsObs.place + ".";
      if (onStatus) onStatus(msg);
      icsSay(msg);
    }, { timeout: 10000 });
  }
  var visModLoaded = null;
  function ensurePassBlock(dossier) {
    var box = dossier.querySelector(".mi-pass");
    if (box) return box;
    box = el("div", { "class": "mi-pass", "aria-label": "Next overhead pass" });
    box.innerHTML =
      '<div class="mi-pass-head"><span class="mi-pass-k">OVERHEAD PASS</span><span class="mi-pass-place"></span></div>' +
      '<div class="mi-pass-cd" aria-live="off">—</div>' +
      '<div class="mi-pass-meta"></div>' +
      '<div class="mi-pass-obs" role="group" aria-label="Pass observer location">' +
        '<button type="button" class="btn mi-pass-btn" data-obs="gs">GS</button>' +
        '<button type="button" class="btn mi-pass-btn" data-obs="geo">MY LOCATION</button>' +
        '<button type="button" class="btn mi-pass-btn" data-obs="manual">LAT, LON</button>' +
      '</div>' +
      '<form class="mi-pass-form" hidden>' +
        '<label class="sr-only" for="mi-pass-coords">Observer latitude and longitude</label>' +
        '<input id="mi-pass-coords" class="mi-pass-input" type="text" inputmode="decimal" placeholder="35.15, -90.05" autocomplete="off" />' +
        '<button type="submit" class="btn mi-pass-btn">SET</button>' +
      '</form>' +
      '<p class="mi-pass-note" role="status" aria-live="polite"></p>';
    var kv = dossier.querySelector(".kv");
    if (kv && kv.nextSibling) dossier.insertBefore(box, kv.nextSibling);
    else dossier.appendChild(box);
    var noteEl = box.querySelector(".mi-pass-note");
    var setNote = function (t) { if (noteEl) noteEl.textContent = t || ""; };
    box.querySelector('[data-obs="gs"]').addEventListener("click", function () {
      passState.manualOpen = false;
      setNote("");
      setObserver(GS_OBS);
    });
    box.querySelector('[data-obs="geo"]').addEventListener("click", function () {
      locateUser(setNote);
    });
    box.querySelector('[data-obs="manual"]').addEventListener("click", function () {
      passState.manualOpen = !passState.manualOpen;
      syncPassObserverButtons(box);
      if (passState.manualOpen) {
        var inp = box.querySelector("#mi-pass-coords");
        if (inp) {
          if (!inp.value) inp.value = icsObs.lat.toFixed(4) + ", " + icsObs.lon.toFixed(4);
          inp.focus();
        }
      }
    });
    box.querySelector(".mi-pass-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      var inp = box.querySelector("#mi-pass-coords");
      var V = await loadVisMod();
      visModLoaded = V;
      var parsed = V.parseObserverCoords(inp ? inp.value : "");
      if (!parsed) {
        setNote("Enter lat, lon (e.g. 35.15, -90.05).");
        return;
      }
      passState.manualOpen = false;
      setNote("");
      setObserver({
        lat: parsed.lat,
        lon: parsed.lon,
        heightKm: 0,
        place: parsed.place,
        shortPlace: parsed.place,
        mode: "manual",
      });
    });
    return box;
  }
  var passSyncQueued = false;
  function schedulePassSync() {
    if (passSyncQueued) return;
    passSyncQueued = true;
    requestAnimationFrame(function () {
      passSyncQueued = false;
      updateDossierPass();
      updateDossierSatcat();
      syncIcsLockedOption();
    });
  }
  function updateDossierPass() {
    var sat = window.EXOPACE_LOCKED_SAT;
    var dossier = hud && hud.querySelector(".dossier");
    if (!sat || !sat.rec || !dossier || dossier.querySelector(".empty")) {
      passState.key = "";
      return;
    }
    var box = ensurePassBlock(dossier);
    syncPassObserverButtons(box);
    var satKey = String(sat.norad || sat.id || sat.name || "");
    var oKey = obsKeyOf(icsObs);
    var fullKey = satKey + "|" + oKey;
    if (passState.key === fullKey && !passState.loading) {
      renderPassReadout(box, visModLoaded);
      return;
    }
    passState.key = fullKey;
    passState.satKey = satKey;
    passState.obsKey = oKey;
    passState.loading = true;
    renderPassReadout(box, visModLoaded);
    loadVisMod().then(function (V) {
      visModLoaded = V;
      if (passState.key !== fullKey) return;
      passState.pass = V.nextPass({ satrec: sat.rec }, icsObs, Date.now(), { horizonHours: 48, minEl: 10 });
      passState.computedAt = Date.now();
      passState.loading = false;
      var curDossier = hud && hud.querySelector(".dossier");
      var curBox = curDossier && curDossier.querySelector(".mi-pass");
      if (curBox) renderPassReadout(curBox, V);
    }).catch(function () {
      if (passState.key !== fullKey) return;
      passState.loading = false;
      passState.pass = null;
    });
  }


  /* On-demand CelesTrak SATCAT enrichment in the locked-satellite dossier (.dossier).
     Fetches /api/satcat?catnr=<id> ONLY when a satellite dossier is open, cached 24h in memory + localStorage. */
  var satcatMem = new Map();
  var satcatInflight = new Map();
  var satcatLastKey = "";
  var SATCAT_LS_PREFIX = "exo-satcat-v1:";
  var SATCAT_TTL = 24 * 60 * 60 * 1000;

  function readSatcatCache(catnr) {
    var now = Date.now();
    var m = satcatMem.get(catnr);
    if (m && now - m.savedAt < SATCAT_TTL) return m.data;
    try {
      var raw = localStorage.getItem(SATCAT_LS_PREFIX + catnr);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.savedAt && now - parsed.savedAt < SATCAT_TTL && parsed.data) {
          satcatMem.set(catnr, parsed);
          return parsed.data;
        }
      }
    } catch (_) { /* ignore storage errors */ }
    return null;
  }

  function writeSatcatCache(catnr, data) {
    var entry = { savedAt: Date.now(), data: data };
    satcatMem.set(catnr, entry);
    try { localStorage.setItem(SATCAT_LS_PREFIX + catnr, JSON.stringify(entry)); } catch (_) { /* ignore */ }
  }

  function ensureSatcatBlock(dossier) {
    var box = dossier.querySelector(".mi-satcat");
    if (box) return box;
    box = document.createElement("div");
    box.className = "mi-satcat";
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", "SATCAT catalog details");
    var head = document.createElement("div");
    head.className = "mi-satcat-head";
    head.textContent = "SATCAT CATALOG";
    var body = document.createElement("div");
    body.className = "mi-satcat-body";
    box.appendChild(head);
    box.appendChild(body);
    var pass = dossier.querySelector(".mi-pass");
    var kv = dossier.querySelector(".kv");
    var after = pass || kv;
    if (after && after.nextSibling) dossier.insertBefore(box, after.nextSibling);
    else dossier.appendChild(box);
    return box;
  }

  function renderSatcatBlock(box, state, data) {
    var body = box.querySelector(".mi-satcat-body");
    if (!body) return;
    body.textContent = "";
    if (state === "loading") {
      var p = document.createElement("div");
      p.className = "mi-satcat-note";
      p.textContent = "Loading CelesTrak SATCAT…";
      body.appendChild(p);
      return;
    }
    var S = window.EXO_SATCAT;
    if (!data || data.status === "unavailable") {
      var u = document.createElement("div");
      u.className = "mi-satcat-note";
      u.textContent = "SATCAT unavailable right now.";
      body.appendChild(u);
      return;
    }
    if (data.status === "not_found" || !data.record) {
      var nf = document.createElement("div");
      nf.className = "mi-satcat-note";
      nf.textContent = "No SATCAT record found for this catalog number.";
      body.appendChild(nf);
      return;
    }
    var rows = S && typeof S.formatDossierRows === "function" ? S.formatDossierRows(data) : [];
    var dl = document.createElement("dl");
    dl.className = "mi-satcat-dl";
    for (var i = 0; i < rows.length; i++) {
      var dt = document.createElement("dt");
      dt.textContent = rows[i][0];
      var dd = document.createElement("dd");
      dd.textContent = rows[i][1];
      dl.appendChild(dt);
      dl.appendChild(dd);
    }
    body.appendChild(dl);
    var foot = document.createElement("div");
    foot.className = "mi-satcat-foot";
    foot.textContent = "CelesTrak SATCAT" + (data.status === "stale" ? " (cached)" : "");
    body.appendChild(foot);
  }

  function updateDossierSatcat() {
    var sat = window.EXOPACE_LOCKED_SAT;
    var dossier = hud && hud.querySelector(".dossier");
    if (!sat || !sat.norad || !dossier || dossier.querySelector(".empty")) {
      satcatLastKey = "";
      return;
    }
    var S = window.EXO_SATCAT;
    var catnr = S && typeof S.normalizeCatnr === "function" ? S.normalizeCatnr(sat.norad) : String(sat.norad).replace(/^0+/, "");
    if (!catnr || !/^[0-9]{1,9}$/.test(catnr)) return;
    var box = ensureSatcatBlock(dossier);
    var cached = readSatcatCache(catnr);
    if (cached) {
      satcatLastKey = catnr;
      renderSatcatBlock(box, "ready", cached);
      return;
    }
    if (satcatLastKey === catnr && satcatInflight.has(catnr)) return;
    satcatLastKey = catnr;
    renderSatcatBlock(box, "loading", null);
    var req = satcatInflight.get(catnr);
    if (!req) {
      req = fetch("/api/satcat?catnr=" + encodeURIComponent(catnr))
        .then(function (r) { return r.ok ? r.json() : { status: "unavailable", catnr: catnr, record: null }; })
        .catch(function () { return { status: "unavailable", catnr: catnr, record: null }; })
        .then(function (data) {
          satcatInflight.delete(catnr);
          if (data && (data.status === "live" || data.status === "not_found")) writeSatcatCache(catnr, data);
          return data;
        });
      satcatInflight.set(catnr, req);
    }
    req.then(function (data) {
      if (satcatLastKey !== catnr) return;
      var curDossier = hud && hud.querySelector(".dossier");
      var curBox = curDossier && curDossier.querySelector(".mi-satcat");
      if (curBox) renderSatcatBlock(curBox, "ready", data);
    });
  }

  /* VISIBLE PASS REMINDERS in the STATION panel: a calendar file of passes you can see by eye.
     Uses GP JSON (?format=json) so 6-digit NORAD spacecraft work seamlessly alongside ISS & Tiangong.
     The math (exo-visible.js) loads only when someone presses DOWNLOAD .ICS (or locks a satellite). */
  function syncIcsLockedOption() {
    var sel = document.getElementById("mi-ics-sat");
    if (!sel) return;
    var sat = window.EXOPACE_LOCKED_SAT;
    var existing = sel.querySelector('option[data-locked="1"]');
    if (!sat || !sat.norad) {
      if (existing) existing.remove();
      return;
    }
    var norad = String(sat.norad);
    if (norad === "25544" || norad === "48274") {
      if (existing) existing.remove();
      return;
    }
    var label = (sat.name || ("NORAD " + norad)) + " (" + norad + " · locked)";
    if (!existing) {
      existing = document.createElement("option");
      existing.setAttribute("data-locked", "1");
      sel.insertBefore(existing, sel.firstChild);
    }
    if (existing.value !== norad) existing.value = norad;
    setText(existing, label);
  }
  function icsBlock() {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    if (station.querySelector(".mi-ics")) {
      syncIcsLockedOption();
      return;
    }
    var box = el("div", { "class": "mi-ics" });
    box.innerHTML =
      "<h3>VISIBLE PASS REMINDERS</h3>" +
      '<p class="mi-ics-note">Visible passes for the next 7 days (supports 6-digit spacecraft). The calendar file adds a 10-minute reminder for each.</p>' +
      '<label class="mi-ics-label" for="mi-ics-sat">Satellite</label>' +
      '<select id="mi-ics-sat"><option value="25544">ISS</option><option value="48274">CSS Tiangong (Tianhe)</option></select>' +
      '<button type="button" class="btn" id="mi-ics-here">USE MY LOCATION</button>' +
      '<button type="button" class="btn" id="mi-ics-get">DOWNLOAD .ICS</button>' +
      '<p class="mi-ics-note" id="mi-ics-status" role="status" aria-live="polite"></p>';
    station.appendChild(box);
    syncIcsLockedOption();
    box.querySelector("#mi-ics-status").textContent = "For " + icsObs.place + ".";
    box.querySelector("#mi-ics-here").addEventListener("click", icsLocate);
    box.querySelector("#mi-ics-get").addEventListener("click", icsDownload);
  }
  function icsSay(t) { var s = document.getElementById("mi-ics-status"); if (s) s.textContent = t; }
  var metarCache = { key: "", fetchedAt: 0, text: "", inflight: null };
  function metarKeyFor(o) { return o.lat.toFixed(2) + "," + o.lon.toFixed(2); }
  function metarBlock(force) {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    var box = station.querySelector(".mi-metar");
    if (!box) {
      box = el("div", { "class": "mi-metar", role: "region", "aria-label": "Nearest airport weather" });
      box.innerHTML =
        '<h3>NEAREST AIRPORT WEATHER (METAR)</h3>' +
        '<p class="mi-metar-line" id="mi-metar-line">Loading nearest airport METAR…</p>';
      var icsEl = station.querySelector(".mi-ics");
      if (icsEl) station.insertBefore(box, icsEl);
      else station.appendChild(box);
    }
    var lineEl = box.querySelector("#mi-metar-line");
    var M = window.EXO_METAR_OBS;
    if (!M) return;
    var key = metarKeyFor(icsObs);
    var now = Date.now();
    if (!force && metarCache.key === key && metarCache.text && (now - metarCache.fetchedAt) < 300000) {
      setText(lineEl, metarCache.text);
      return;
    }
    if (metarCache.inflight && metarCache.key === key) return;
    metarCache.key = key;
    setText(lineEl, "Loading nearest airport METAR…");
    var bbox = M.bboxForObserver(icsObs.lat, icsObs.lon, 0.75);
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 9000) : null;
    var p = fetch("/api/weather/metar?bbox=" + encodeURIComponent(bbox), { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        if (timer) clearTimeout(timer);
        if (metarCache.key !== key) return;
        metarCache.inflight = null;
        var text;
        if (!j || !Array.isArray(j.stations)) {
          text = "Nearest METAR unavailable.";
        } else {
          var nearest = M.pickNearestMetar(j.stations, icsObs.lat, icsObs.lon);
          text = nearest ? M.formatMetarLine(nearest, Date.now()) : ("No recent METAR within ~80 km of " + (icsObs.shortPlace || icsObs.place) + ".");
        }
        metarCache.fetchedAt = Date.now();
        metarCache.text = text;
        var cur = document.getElementById("mi-metar-line");
        if (cur) setText(cur, text);
      });
    metarCache.inflight = p;
  }

  /* Compact MARINE BUOY (NDBC) block inside STATION alongside METAR. */
  var marineCache = { key: "", fetchedAt: 0, text: "", inflight: null };
  function marineBlock(force) {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    var box = station.querySelector(".mi-marine");
    if (!box) {
      box = el("div", { "class": "mi-marine", role: "region", "aria-label": "Nearest marine buoy" });
      box.innerHTML =
        '<h3>MARINE BUOY (NDBC)</h3>' +
        '<p class="mi-metar-line" id="mi-marine-line">Loading nearest NDBC marine buoy…</p>';
      var metarEl = station.querySelector(".mi-metar");
      var icsEl = station.querySelector(".mi-ics");
      if (metarEl && metarEl.nextSibling) station.insertBefore(box, metarEl.nextSibling);
      else if (icsEl) station.insertBefore(box, icsEl);
      else station.appendChild(box);
    }
    var lineEl = box.querySelector("#mi-marine-line");
    var M = window.EXO_MARINE;
    if (!M || !icsObs || typeof icsObs.lat !== "number" || typeof icsObs.lon !== "number") return;
    var key = metarKeyFor(icsObs);
    var now = Date.now();
    if (!force && marineCache.key === key && marineCache.text && (now - marineCache.fetchedAt) < 300000) {
      setText(lineEl, marineCache.text);
      return;
    }
    if (marineCache.inflight && marineCache.key === key) return;
    marineCache.key = key;
    setText(lineEl, "Loading nearest NDBC marine buoy…");
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
    var url = "/api/marine?lat=" + encodeURIComponent(icsObs.lat.toFixed(4)) + "&lon=" + encodeURIComponent(icsObs.lon.toFixed(4));
    var p = fetch(url, { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        if (timer) clearTimeout(timer);
        if (marineCache.key !== key) return;
        marineCache.inflight = null;
        var text = j ? M.formatMarineLine(j) : "Nearest NDBC marine buoy unavailable.";
        marineCache.fetchedAt = Date.now();
        marineCache.text = text;
        var cur = document.getElementById("mi-marine-line");
        if (cur) setText(cur, text);
      });
    marineCache.inflight = p;
  }

  /* Compact COASTAL TIDES (NOAA CO-OPS) block inside STATION alongside METAR & MARINE BUOY. */
  var tidesCache = { key: "", fetchedAt: 0, text: "", inflight: null };
  function tidesBlock(force) {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    var box = station.querySelector(".mi-tides");
    if (!box) {
      box = el("div", { "class": "mi-tides", role: "region", "aria-label": "Nearest coastal tide station" });
      box.innerHTML =
        '<h3>COASTAL TIDES (NOAA CO-OPS)</h3>' +
        '<p class="mi-metar-line" id="mi-tides-line">Loading nearest NOAA CO-OPS tide station…</p>';
      var marineBox = station.querySelector(".mi-marine");
      var icsBox = station.querySelector(".mi-ics");
      if (marineBox && marineBox.nextSibling) station.insertBefore(box, marineBox.nextSibling);
      else if (icsBox) station.insertBefore(box, icsBox);
      else station.appendChild(box);
    }
    var lineEl = box.querySelector("#mi-tides-line");
    var T = window.EXO_TIDES;
    if (!lineEl || !T || !icsObs) return;
    var key = metarKeyFor(icsObs);
    var now = Date.now();
    if (!force && tidesCache.key === key && tidesCache.text && (now - tidesCache.fetchedAt) < 900000) {
      setText(lineEl, tidesCache.text);
      return;
    }
    if (tidesCache.inflight && tidesCache.key === key) return;
    tidesCache.key = key;
    setText(lineEl, "Loading nearest NOAA CO-OPS tide station…");
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
    var url = "/api/tides?lat=" + encodeURIComponent(icsObs.lat.toFixed(4)) + "&lon=" + encodeURIComponent(icsObs.lon.toFixed(4));
    var p = fetch(url, { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        if (timer) clearTimeout(timer);
        if (tidesCache.key !== key) return;
        tidesCache.inflight = null;
        var text = j ? T.formatTidesLine(j) : "Nearest NOAA CO-OPS tide station unavailable.";
        tidesCache.fetchedAt = Date.now();
        tidesCache.text = text;
        var cur = document.getElementById("mi-tides-line");
        if (cur) setText(cur, text);
      });
    tidesCache.inflight = p;
  }

  /* Offline SOLAR / LUNAR tactical lighting & NVG block inside STATION (zero network). */
  var ephemCache = { key: "", computedAt: 0 };
  function ephemBlock(force) {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    var box = station.querySelector(".mi-ephem");
    if (!box) {
      box = el("div", { "class": "mi-ephem", role: "region", "aria-label": "Solar and lunar tactical lighting" });
      box.innerHTML =
        '<h3>SOLAR / LUNAR · NVG (OFFLINE)</h3>' +
        '<div id="mi-ephem-lines"><p class="mi-metar-line">Computing offline solar &amp; lunar ephemeris…</p></div>';
      var metarEl = station.querySelector(".mi-metar");
      var icsEl = station.querySelector(".mi-ics");
      if (metarEl) station.insertBefore(box, metarEl);
      else if (icsEl) station.insertBefore(box, icsEl);
      else station.appendChild(box);
    }
    var linesEl = box.querySelector("#mi-ephem-lines");
    var E = window.EXO_EPHEMERIS;
    if (!linesEl || !E || !icsObs || typeof icsObs.lat !== "number" || typeof icsObs.lon !== "number") return;
    var key = metarKeyFor(icsObs);
    var now = Date.now();
    if (!force && ephemCache.key === key && (now - ephemCache.computedAt) < 60000) return;
    ephemCache.key = key;
    ephemCache.computedAt = now;
    var ep = E.computeDayEphemeris(icsObs.lat, icsObs.lon, new Date(now));
    var lines = E.formatEphemerisLines(ep);
    linesEl.textContent = "";
    for (var i = 0; i < lines.length; i++) {
      var p = document.createElement("p");
      p.className = "mi-metar-line";
      p.textContent = lines[i];
      linesEl.appendChild(p);
    }
  }

  /* Compact 12-HOUR SURFACE FORECAST block inside STATION alongside METAR (NWS US + MET Norway global). */
  var forecastCache = { key: "", fetchedAt: 0, text: "", title: "12H SURFACE FORECAST", inflight: null };
  function forecastBlock(force) {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    var box = station.querySelector(".mi-forecast");
    if (!box) {
      box = el("div", { "class": "mi-forecast", role: "region", "aria-label": "12-hour surface forecast" });
      box.innerHTML =
        '<h3 id="mi-forecast-title">12H SURFACE FORECAST</h3>' +
        '<p class="mi-metar-line" id="mi-forecast-line">Loading 12-hour surface forecast…</p>';
      var metarEl = station.querySelector(".mi-metar");
      var icsEl = station.querySelector(".mi-ics");
      if (metarEl && metarEl.nextSibling) station.insertBefore(box, metarEl.nextSibling);
      else if (icsEl) station.insertBefore(box, icsEl);
      else station.appendChild(box);
    }
    var lineEl = box.querySelector("#mi-forecast-line");
    var titleEl = box.querySelector("#mi-forecast-title");
    var F = window.EXO_FORECAST;
    if (!lineEl || !F || !icsObs || typeof icsObs.lat !== "number" || typeof icsObs.lon !== "number") return;
    var key = metarKeyFor(icsObs);
    var now = Date.now();
    if (!force && forecastCache.key === key && forecastCache.text && (now - forecastCache.fetchedAt) < 900000) {
      if (titleEl) setText(titleEl, forecastCache.title);
      setText(lineEl, forecastCache.text);
      return;
    }
    if (forecastCache.inflight && forecastCache.key === key) return;
    forecastCache.key = key;
    setText(lineEl, "Loading 12-hour surface forecast…");
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
    var url = "/api/forecast?lat=" + encodeURIComponent(icsObs.lat.toFixed(4)) + "&lon=" + encodeURIComponent(icsObs.lon.toFixed(4));
    var p = fetch(url, { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        if (timer) clearTimeout(timer);
        if (forecastCache.key !== key) return;
        forecastCache.inflight = null;
        var text = F.formatForecastLine(j);
        var title = j && j.provider === "metno" ? "12H FORECAST · MET NORWAY" : "12H FORECAST · NWS";
        forecastCache.fetchedAt = Date.now();
        forecastCache.text = text;
        forecastCache.title = title;
        var cur = document.getElementById("mi-forecast-line");
        var curT = document.getElementById("mi-forecast-title");
        if (curT) setText(curT, title);
        if (cur) setText(cur, text);
      });
    forecastCache.inflight = p;
  }

  /* Compact NOAA NWPS FLOOD GAUGE block inside STATION. */
  var floodCache = { key: "", fetchedAt: 0, text: "", inflight: null };
  function floodBlock(force) {
    var station = hud && hud.querySelector(".station");
    if (!station) return;
    var box = station.querySelector(".mi-flood");
    if (!box) {
      box = el("div", { "class": "mi-flood", role: "region", "aria-label": "Nearest NOAA NWPS river and flood gauge" });
      box.innerHTML =
        '<h3>FLOOD GAUGE (NOAA NWPS)</h3>' +
        '<p class="mi-metar-line" id="mi-flood-line">Loading nearest NOAA NWPS flood gauge…</p>';
      var tidesEl = station.querySelector(".mi-tides");
      var icsEl = station.querySelector(".mi-ics");
      if (tidesEl && tidesEl.nextSibling) station.insertBefore(box, tidesEl.nextSibling);
      else if (icsEl) station.insertBefore(box, icsEl);
      else station.appendChild(box);
    }
    var lineEl = box.querySelector("#mi-flood-line");
    var FL = window.EXO_FLOOD;
    if (!lineEl || !FL || !icsObs || typeof icsObs.lat !== "number" || typeof icsObs.lon !== "number") return;
    var key = metarKeyFor(icsObs);
    var now = Date.now();
    if (!force && floodCache.key === key && floodCache.text && (now - floodCache.fetchedAt) < 900000) {
      setText(lineEl, floodCache.text);
      return;
    }
    if (floodCache.inflight && floodCache.key === key) return;
    floodCache.key = key;
    setText(lineEl, "Loading nearest NOAA NWPS flood gauge…");
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 10000) : null;
    var url = "/api/flood?lat=" + encodeURIComponent(icsObs.lat.toFixed(4)) + "&lon=" + encodeURIComponent(icsObs.lon.toFixed(4));
    var p = fetch(url, { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        if (timer) clearTimeout(timer);
        if (floodCache.key !== key) return;
        floodCache.inflight = null;
        var text = FL.formatFloodLine(j);
        floodCache.fetchedAt = Date.now();
        floodCache.text = text;
        var cur = document.getElementById("mi-flood-line");
        if (cur) setText(cur, text);
      });
    floodCache.inflight = p;
  }


  /* Observer-to-target great-circle bearing (°T) & range (km / NM) in locked target dossier. */
  function updateDossierBearing() {
    var dossier = hud && hud.querySelector(".dossier");
    if (!dossier || dossier.querySelector(".empty")) return;
    var B = window.EXO_BEARING;
    if (!B || !B.bearingRange || !icsObs) return;
    var st = null;
    try {
      if (window.EXO && window.EXO.state && window.EXO.state.read) st = window.EXO.state.read();
    } catch (e) { st = null; }
    var tgtLat = st && typeof st.lat === "number" ? st.lat : null;
    var tgtLon = st && typeof st.lon === "number" ? st.lon : null;
    var box = dossier.querySelector(".mi-brg");
    if (tgtLat == null || tgtLon == null) {
      if (box) box.hidden = true;
      return;
    }
    var br = B.bearingRange(icsObs.lat, icsObs.lon, tgtLat, tgtLon);
    if (!br) {
      if (box) box.hidden = true;
      return;
    }
    if (!box) {
      box = el("div", { "class": "mi-brg", "aria-label": "Observer bearing and range to target" });
      box.innerHTML = '<span class="mi-brg-k">BRG / RNG</span><b class="mi-brg-v"></b>';
      var passEl = dossier.querySelector(".mi-pass");
      if (passEl) dossier.insertBefore(box, passEl);
      else dossier.appendChild(box);
    }
    box.hidden = false;
    setText(box.querySelector(".mi-brg-v"), br.text);
  }


  function icsLocate() { locateUser(); }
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
  function rowEpochMs(row) {
    if (row && row.omm && typeof row.omm.EPOCH === "string") {
      var iso = /Z$|[+-]\d\d:?\d\d$/.test(row.omm.EPOCH) ? row.omm.EPOCH : row.omm.EPOCH + "Z";
      var ms = Date.parse(iso);
      if (Number.isFinite(ms)) return ms;
    }
    if (row && row.l1) return tleEpochMs(row.l1);
    return Date.now();
  }
  async function findOrbitRow(norad) {
    var groups = ["stations", "visual", "weather"];
    if (window.EXO_TLE && typeof window.EXO_TLE.fetchGroupJson === "function") {
      for (var i = 0; i < groups.length; i++) {
        try {
          var got = await window.EXO_TLE.fetchGroupJson(groups[i]);
          if (got && Array.isArray(got.rows)) {
            var hit = got.rows.find(function (r) { return String(r.norad) === norad; });
            if (hit) return hit;
          }
          if (got && got.text) {
            var tHit = tleRow(got.text, norad);
            if (tHit) return tHit;
          }
        } catch (e) {}
      }
    }
    // Fallback to locked satellite satrec if already loaded in Mission
    var locked = window.EXOPACE_LOCKED_SAT;
    if (locked && String(locked.norad) === norad && locked.rec) {
      return { name: locked.name || ("NORAD " + norad), norad: norad, satrec: locked.rec };
    }
    // Last fallback: plain-text stations TLE
    var tleText;
    if (window.EXO_TLE) tleText = (await window.EXO_TLE.fetchGroup("stations")).text;
    else {
      var res = await fetch("/tle/stations.txt", { cache: "no-store" });
      if (!res.ok) throw new Error("tle " + res.status);
      tleText = await res.text();
    }
    return tleRow(tleText, norad);
  }
  function when(ms) {
    return new Date(ms).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  }
  async function icsDownload() {
    var btn = document.getElementById("mi-ics-get"), sel = document.getElementById("mi-ics-sat");
    if (btn) btn.disabled = true;
    try {
      icsSay("Working out visible passes…");
      var V = await loadVisMod();
      visModLoaded = V;
      var norad = sel ? String(sel.value) : "25544";
      var row = await findOrbitRow(norad);
      if (!row) { icsSay("That satellite is not in the orbit data right now."); return; }
      var now = Date.now(), epochMs = rowEpochMs(row), ageDays = (now - epochMs) / 86400000;
      var list = V.visiblePasses(row, icsObs, now, 7);
      var stale = ageDays > 7;
      var source = "Computed by EXOpace from Celestrak orbit data dated " + new Date(epochMs).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + (stale ? " (OUT OF DATE: times may be off by minutes)" : "") + ". Times can shift a little as the orbit changes; check again the day before.";
      if (!list.length) { icsSay("No visible " + row.name + " passes in the next 7 days for " + icsObs.place + ". Nothing to download."); return; }
      var ics = V.buildIcs(list, { name: row.name, norad: row.norad, place: icsObs.place, lat: icsObs.lat, lon: icsObs.lon, source: source, now: now });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
      a.download = "exopace-" + row.name.split(" ")[0].toLowerCase().replace(/[^a-z0-9_-]/g, "") + "-visible-passes.ics";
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
      if (stationOpen()) { icsBlock(); ephemBlock(); metarBlock(); forecastBlock(); marineBlock(); tidesBlock(); floodBlock(); }
      updateDossierBearing();
      schedulePassSync();
      scheduleCesiumInsets();
    }).observe(hud, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    setInterval(function () { noHardwareNote(); labelHelp(); icsBlock(); ephemBlock(); metarBlock(); forecastBlock(); marineBlock(); tidesBlock(); floodBlock(); updateDossierBearing(); }, 2000);
    setInterval(function () {
      if (document.hidden || !window.EXOPACE_LOCKED_SAT) return;
      var d = hud && hud.querySelector(".dossier");
      var b = d && d.querySelector(".mi-pass");
      if (b && !passState.loading) renderPassReadout(b, visModLoaded);
      else updateDossierPass();
    }, 1000);
    updateDossierPass();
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
