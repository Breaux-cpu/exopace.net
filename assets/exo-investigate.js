/* Investigate panel: local image GPS, a public-name check, and case GeoJSON.
   Files are read with FileReader and never uploaded. The name check calls
   /api/social only after the operator confirms it is a public page.
   Social rows are not given a person's location. */
(function () {
  "use strict";
  var ETHICS = "exo-investigate-ethics";
  var lastImage = null;
  var lastName = "";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; });
  }
  function ethicsOn() {
    try { return sessionStorage.getItem(ETHICS) === "public-only"; } catch (e) { return false; }
  }
  function setEthics(on) {
    try {
      if (on) sessionStorage.setItem(ETHICS, "public-only");
      else sessionStorage.removeItem(ETHICS);
    } catch (e) { /* private mode still allows the click to proceed for this page view */ }
  }
  function sheetMode() {
    var t = document.getElementById("mi-thumb");
    if (!t || !window.getComputedStyle) return false;
    return window.getComputedStyle(t).display !== "none";
  }
  function viewCenter() {
    var v = window.EXOPACE_VIEWER;
    var C = window.Cesium;
    if (!v || !C || !v.camera || !v.scene || !v.scene.globe) return null;
    try {
      var c = v.canvas;
      var ray = v.camera.getPickRay(new C.Cartesian2(c.clientWidth / 2, c.clientHeight / 2));
      var hit = v.scene.globe.pick(ray, v.scene);
      if (!hit) return null;
      var carto = C.Cartographic.fromCartesian(hit);
      return { lat: C.Math.toDegrees(carto.latitude), lon: C.Math.toDegrees(carto.longitude) };
    } catch (e) { return null; }
  }
  function fly(lat, lon) {
    var v = window.EXOPACE_VIEWER;
    var C = window.Cesium;
    if (!v || !C) return false;
    v.camera.flyTo({ destination: C.Cartesian3.fromDegrees(lon, lat, 28000), duration: 1.1 });
    return true;
  }
  function say(id, html) {
    var n = document.getElementById(id);
    if (n) n.innerHTML = html;
  }
  function refreshPins() {
    var pins = window.EXO_CASE ? window.EXO_CASE.list() : [];
    var state = document.getElementById("mi-investigate-state");
    if (state) state.textContent = pins.length ? pins.length + " PINS" : "IMAGE";
    if (!pins.length) {
      say("exo-inv-pins", "<p>No case pins yet.</p>");
      return;
    }
    var html = "<ol>";
    pins.slice().reverse().slice(0, 30).forEach(function (row) {
      var where = row.lat != null && row.lon != null ? row.lat.toFixed(4) + ", " + row.lon.toFixed(4) : "no point";
      html += "<li><span>" + esc(row.title || row.kind) + " · " + esc(where) + "</span> " +
        (row.lat != null ? '<button type="button" class="btn exo-inv-fly" data-lat="' + row.lat + '" data-lon="' + row.lon + '">SHOW</button> ' : "") +
        '<button type="button" class="btn exo-inv-drop-pin" data-id="' + esc(row.id) + '">REMOVE</button></li>';
    });
    html += "</ol>";
    say("exo-inv-pins", html);
  }
  function card() {
    var c = document.getElementById("exo-investigate");
    if (c) return c;
    c = document.createElement("div");
    c.id = "exo-investigate";
    c.hidden = true;
    c.setAttribute("role", "region");
    c.setAttribute("aria-label", "Investigate");
    c.innerHTML =
      '<p class="exo-avwx-h"><b>INVESTIGATE</b></p>' +
      '<p class="exo-inv-note">Image files stay on this device. A name check looks up one public GitHub or Wikimedia page and does not track a person.</p>' +
      '<p class="mi-label"><label id="exo-inv-file-label" for="exo-inv-file">IMAGE</label></p>' +
      '<input id="exo-inv-file" type="file" accept="image/jpeg,image/tiff,.jpg,.jpeg,.tif,.tiff">' +
      '<div id="exo-inv-image"></div>' +
      '<p class="mi-label">PUBLIC NAME</p>' +
      '<label class="exo-inv-ethics"><input id="exo-inv-ethics" type="checkbox"' + (ethicsOn() ? " checked" : "") + '> I am checking a public page, not a private account.</label>' +
      '<div class="exo-inv-row"><input id="exo-inv-user" type="text" maxlength="39" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="username" aria-label="Public username">' +
      '<button type="button" class="btn" id="exo-inv-go">CHECK</button></div>' +
      '<div id="exo-inv-social"></div>' +
      '<p class="mi-label">CASE</p>' +
      '<div class="exo-inv-row"><button type="button" class="btn" id="exo-inv-export">EXPORT GEOJSON</button>' +
      '<button type="button" class="btn" id="exo-inv-sitrep">OFFLINE SITREP</button>' +
      '<button type="button" class="btn" id="exo-inv-view">DROP PIN AT VIEW</button></div>' +
      '<div id="exo-inv-pins"></div>' +
      '<p class="exo-avwx-src">GPS stays in this browser. A name check is one public GitHub or Wikimedia page. A plate or a person is not looked up.</p>' +
      '<p class="exo-inv-row"><a href="/investigate/">Open the full page</a> <button type="button" class="btn" id="exo-inv-close">CLOSE</button></p>';
    c.addEventListener("change", onChange);
    c.addEventListener("click", onClick);
    return c;
  }
  function showImage(rec, name) {
    lastImage = { rec: rec, name: name };
    if (!rec || rec.ok === false) {
      say("exo-inv-image", "<p>" + esc(rec && rec.error || "Could not read that file.") + "</p>");
      return;
    }
    var html = "<p>" + esc(window.EXO_IMAGE.summary(rec)) + "</p>";
    if (rec.gps) {
      html += '<p><button type="button" class="btn" id="exo-inv-pin-image">PIN ON CASE</button> ' +
        '<button type="button" class="btn" id="exo-inv-show-image">SHOW ON GLOBE</button></p>';
    }
    say("exo-inv-image", html);
  }
  function onChange(ev) {
    var t = ev.target;
    if (t && t.id === "exo-inv-ethics") setEthics(!!t.checked);
    if (t && t.id === "exo-inv-file" && t.files && t.files[0]) {
      var file = t.files[0];
      var reader = new FileReader();
      reader.onload = function () { showImage(window.EXO_IMAGE.parse(reader.result), file.name); };
      reader.onerror = function () { say("exo-inv-image", "<p>Could not read that file on this device.</p>"); };
      reader.readAsArrayBuffer(file);
    }
  }
  function pinImage() {
    if (!lastImage || !lastImage.rec || !lastImage.rec.gps || !window.EXO_CASE) return;
    var g = lastImage.rec.gps;
    var rec = lastImage.rec;
    window.EXO_CASE.add({
      kind: "image",
      title: lastImage.name || "image",
      lat: g.lat,
      lon: g.lon,
      props: {
        source: "exif",
        make: rec.make,
        model: rec.model,
        takenAtLocal: rec.takenAtLocal,
        gpsUtc: g.utc,
        alt: g.alt,
        filename: lastImage.name || "",
      },
    });
    refreshPins();
  }
  function checkName() {
    var box = document.getElementById("exo-inv-ethics");
    if (!box || !box.checked) {
      say("exo-inv-social", "<p>Confirm that this is a public page before checking.</p>");
      return;
    }
    setEthics(true);
    var raw = document.getElementById("exo-inv-user");
    var got = window.EXO_SOCIAL.username(raw ? raw.value : "");
    if (!got.ok) { say("exo-inv-social", "<p>" + esc(got.error) + "</p>"); return; }
    var req = window.EXO_SOCIAL.path(got.username);
    lastName = got.username;
    say("exo-inv-social", "<p>Checking public pages for " + esc(got.username) + "…</p>");
    fetch(req.path, { credentials: "omit", cache: "no-store" })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); })
      .then(function (res) {
        var body = res.body || {};
        if (!body.ok) { say("exo-inv-social", "<p>" + esc(body.error || "The check did not run.") + "</p>"); return; }
        var html = "<ul>";
        (body.results || []).forEach(function (row) {
          var label = row.status === "public" ? "public page" : row.status === "absent" ? "no public page" : "unavailable";
          html += "<li><span>" + esc(row.service) + " · " + esc(label) + "</span> ";
          if (row.url) html += '<a href="' + esc(row.url) + '" rel="noopener noreferrer">' + esc(row.url) + "</a> ";
          html += '<button type="button" class="btn exo-inv-note-social" data-service="' + esc(row.service) + '" data-status="' + esc(row.status) + '" data-url="' + esc(row.url || "") + '">NOTE ON CASE</button></li>';
        });
        html += "</ul><p>" + esc(body.note || window.EXO_SOCIAL.NOTE) + "</p>";
        say("exo-inv-social", html);
      })
      .catch(function () { say("exo-inv-social", "<p>The public-page check could not be reached. Nothing was saved.</p>"); });
  }
  function noteSocial(btn) {
    if (!window.EXO_CASE) return;
    window.EXO_CASE.add({
      kind: "social",
      title: lastName + " · " + (btn.getAttribute("data-service") || "public"),
      props: {
        username: lastName,
        service: btn.getAttribute("data-service") || "",
        status: btn.getAttribute("data-status") || "",
        url: btn.getAttribute("data-url") || "",
        subjectLocated: false,
      },
    });
    refreshPins();
  }
  function dropView() {
    if (!window.EXO_CASE) return;
    var at = viewCenter();
    if (!at) { say("exo-inv-pins", "<p>The globe view is not ready, so no pin was dropped.</p>"); return; }
    window.EXO_CASE.add({
      kind: "view",
      title: "Map view",
      lat: at.lat,
      lon: at.lon,
      props: { placed: "map-view", subjectLocated: false, note: "Operator placed this at the current map view. It is not a location for a person." },
    });
    refreshPins();
  }
  function exportSitrep() {
    if (!window.EXO_CASE || !window.EXO_CASE.toSitrep) return;
    var text = window.EXO_CASE.toSitrep();
    var blob = new Blob([text], { type: "text/plain" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "exopace-sitrep-" + new Date().toISOString().slice(0, 10) + ".txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function exportCase() {
    if (!window.EXO_CASE) return;
    var fc = window.EXO_CASE.toGeoJSON();
    var blob = new Blob([JSON.stringify(fc, null, 2)], { type: "application/geo+json" });
    var a = document.createElement("a");
    var stamp = new Date().toISOString().slice(0, 10);
    a.href = URL.createObjectURL(blob);
    a.download = "exopace-case-" + stamp + ".geojson";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function onClick(ev) {
    var t = ev.target.closest && ev.target.closest("button");
    if (!t) return;
    if (t.id === "exo-inv-close") { window.EXO_INVESTIGATE.close(); return; }
    if (t.id === "exo-inv-go") { checkName(); return; }
    if (t.id === "exo-inv-pin-image") { pinImage(); return; }
    if (t.id === "exo-inv-show-image" && lastImage && lastImage.rec && lastImage.rec.gps) {
      fly(lastImage.rec.gps.lat, lastImage.rec.gps.lon);
      return;
    }
    if (t.id === "exo-inv-export") { exportCase(); return; }
    if (t.id === "exo-inv-sitrep") { exportSitrep(); return; }
    if (t.id === "exo-inv-view") { dropView(); return; }
    if (t.classList.contains("exo-inv-note-social")) { noteSocial(t); return; }
    if (t.classList.contains("exo-inv-fly")) { fly(Number(t.getAttribute("data-lat")), Number(t.getAttribute("data-lon"))); return; }
    if (t.classList.contains("exo-inv-drop-pin")) {
      window.EXO_CASE.remove(t.getAttribute("data-id"));
      refreshPins();
    }
  }
  function open() {
    var node = card();
    if (window.EXO_MISSION && typeof window.EXO_MISSION.show === "function" && sheetMode()) {
      window.EXO_MISSION.show("investigate");
      return;
    }
    node.hidden = false;
    refreshPins();
  }
  function close() {
    if (sheetMode() && window.EXO_MISSION && typeof window.EXO_MISSION.close === "function") {
      window.EXO_MISSION.close();
      return;
    }
    var node = document.getElementById("exo-investigate");
    if (node) node.hidden = true;
  }
  function boot() {
    if (!window.EXO_IMAGE || !window.EXO_SOCIAL || !window.EXO_CASE) return;
    var standalone = document.body && document.body.getAttribute("data-page") === "investigate";
    var node = card();
    if (standalone) {
      var host = document.getElementById("inv-root") || document.body;
      host.appendChild(node);
      node.hidden = false;
    } else if (!node.parentNode) {
      document.body.appendChild(node);
      function poke() {
        if (window.EXO_MISSION && window.EXO_MISSION.rescan) window.EXO_MISSION.rescan();
      }
      poke();
      setTimeout(poke, 500);
    }
    refreshPins();
  }
  window.EXO_INVESTIGATE = { open: open, close: close, refresh: refreshPins };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
