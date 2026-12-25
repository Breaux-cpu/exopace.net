import { BLE, FEEDS } from "../assets/exo-config.js";
import { pull } from "../assets/exo-feeds.js";
import { decide } from "../assets/exo-decide.js";
import {
  epochAgeDays, feedState, findAircraft, findBird, findShip, insideFence, rankText, validWatch,
} from "../assets/exo-watch.js";

const statusEl = document.getElementById("sn-status");
const feedEl = document.getElementById("sn-feed");
let lane = "all";
let fix = null;
let ble = "No EXOpace node paired";
let busy = false;
let last = null;
let hold = null; // a button's answer that the next check must not overwrite

function say(text) { if (statusEl) statusEl.textContent = text; }

function agePlain(days) {
  if (days == null || !Number.isFinite(days) || days < 0) return "orbit data age unknown";
  const stale = days > 7 ? " · out of date, pass times may be off by minutes" : "";
  if (days < 1) {
    const hours = Math.max(1, Math.round(days * 24));
    return "orbit data " + hours + " h old" + stale;
  }
  const n = days < 10 ? days.toFixed(1) : String(Math.round(days));
  return "orbit data " + n + " days old" + stale;
}
// A button's answer: if a feed check is still running, it must not overwrite this.
function answer(text) { if (busy) hold = text; say(text); }

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("exo-sentinel", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      ["watches", "fences", "acks", "queue"].forEach((name) => {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
      });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function allRows(store) {
  const db = await openDb();
  const tx = db.transaction(store, "readonly");
  const out = await new Promise((resolve, reject) => {
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return out;
}

async function putRow(store, row) {
  const db = await openDb();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(row);
  await txDone(tx);
  db.close();
}

async function deleteRow(store, id) {
  const db = await openDb();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).delete(id);
  await txDone(tx);
  db.close();
}

function id() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function remember(row) {
  return putRow("queue", row);
}

// The orbit math (about 20 small modules) loads on the first check, after the page has painted.
let orbitLib = null;
function loadOrbit() {
  if (!orbitLib) {
    orbitLib = Promise.all([import("../assets/exo-orbit.js"), import("../assets/satellite/io.js"), import("../assets/exo-tle.js")])
      .then(([orbit, io]) => ({ observe: orbit.observe, parseTle: orbit.parseTle, twoline2satrec: io.twoline2satrec, json2satrec: io.json2satrec }))
      .catch((err) => { orbitLib = null; throw err; });
  }
  return orbitLib;
}

async function loadTle() {
  const birds = [];
  const notes = [];
  let orbit;
  try { orbit = await loadOrbit(); } catch (err) { return { birds, notes: ["Unavailable"], orbit: null }; }
  const { parseTle } = orbit;
  for (const path of FEEDS.tle) {
    try {
      // /api/tle first, the committed snapshot if that fails (assets/exo-tle.js). Ages come from the epochs in the text.
      const group = globalThis.EXO_TLE && globalThis.EXO_TLE.groupOf(path);
      if (group) {
        if (globalThis.EXO_TLE.fetchGroupJson) {
          try {
            const got = await globalThis.EXO_TLE.fetchGroupJson(group);
            birds.push(...globalThis.EXO_TLE.rowsFromGpJson(got.rows));
            continue;
          } catch {}
        }
        birds.push(...parseTle((await globalThis.EXO_TLE.fetchGroup(group)).text));
        continue;
      }
      const res = await fetch(path, { cache: "no-store" });
      if (!res.ok) { notes.push("Unavailable"); continue; }
      birds.push(...parseTle(await res.text()));
    } catch (err) {
      notes.push("Unavailable");
    }
  }
  // The three lists share a few satellites; count each NORAD id once (Mission does too).
  const seen = new Set();
  const unique = birds.filter((bird) => {
    const norad = bird.norad || String(bird.l1 || "").slice(2, 7).trim();
    if (!norad || seen.has(norad)) return !norad;
    seen.add(norad);
    return true;
  });
  return { birds: unique, notes, orbit };
}

function card(title, body, extra) {
  const node = document.createElement("article");
  node.className = "sn-card";
  const h = document.createElement("h2");
  h.textContent = title;
  const p = document.createElement("p");
  p.textContent = body;
  node.append(h, p);
  if (extra) node.append(extra);
  return node;
}

function ackButton(hit) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "ACK";
  btn.style.minHeight = "44px";
  btn.style.marginTop = "8px";
  btn.addEventListener("click", async () => {
    await putRow("acks", { id: id(), hit: hit.title, at: new Date().toISOString(), note: "LOCAL ONLY" });
    btn.textContent = "LOCAL ONLY";
    btn.disabled = true;
    btn.title = "Acknowledged locally on this device";
    btn.setAttribute("aria-label", "Acknowledged locally on this device");
  });
  return btn;
}

function show(hits, notes) {
  feedEl.replaceChildren();
  const visible = hits.filter((hit) => lane === "all" || lane === "active" || hit.lane === lane);
  const laneNotes = notes.filter((note) => lane === "all" || note.lane === lane || (lane === "active" && note.lane === "active"));
  laneNotes.forEach((note) => feedEl.append(card(note.title, note.body)));
  visible.forEach((hit) => feedEl.append(card(hit.title, hit.body, ackButton(hit))));
  if (!visible.length && !laneNotes.length) {
    feedEl.append(card(lane === "active" ? "In view" : "This lane", lane === "active" ? "No hits · nothing you watch is in view" : "Nothing to show in this lane."));
  }
}

async function evaluate() {
  if (busy) return;
  busy = true;
  say("Checking feeds…");
  const hits = [];
  const notes = [];
  const watches = await allRows("watches");
  const fences = (await allRows("fences")).filter((row) => row.armed);
  const queue = await allRows("queue");
  const armed = watches.filter((row) => row.armed);

  const needAir = armed.some((row) => row.kind === "icao") || fences.length > 0;
  const needSea = armed.some((row) => row.kind === "mmsi") || fences.length > 0;
  const air = needAir ? await pull(FEEDS.air, remember) : { data: { aircraft: [] } };
  const sea = needSea ? await pull(FEEDS.sea, remember) : { data: { ships: [] } };
  const tle = await loadTle();
  const aircraft = air.data && Array.isArray(air.data.aircraft) ? air.data.aircraft : [];
  const ships = sea.data && Array.isArray(sea.data.ships) ? sea.data.ships : [];

  if (!needAir) notes.push({ lane: "air", title: "Air", body: "Not watching · add an ICAO hex or a geofence" });
  else if (air.error) notes.push({ lane: "air", title: "Air", body: "Aircraft feed did not load. Press Check feeds to try again." });
  else notes.push({ lane: "air", title: "Air", body: aircraft.length ? aircraft.length + " aircraft in the feed" : "No aircraft in the feed right now" });

  if (!needSea) notes.push({ lane: "sea", title: "Sea", body: "Not watching · add an MMSI or a geofence" });
  else if (sea.error) notes.push({ lane: "sea", title: "Sea", body: "Ship feed did not load. Press Check feeds to try again." });
  else notes.push({ lane: "sea", title: "Sea", body: ships.length ? ships.length + " ships" + (sea.data.region ? " · " + String(sea.data.region) + " sea only · Finnish Digitraffic AIS" : "") : "No ships in the feed right now" });

  const ages = tle.birds.map((bird) => epochAgeDays(bird.omm ? bird.omm.EPOCH : bird.l1)).filter((age) => age != null);
  const catalogAge = ages.length ? Math.min(...ages) : null;
  const catalogState = tle.notes.length && !tle.birds.length ? "ERROR" : feedState(catalogAge);
  if (!tle.birds.length) notes.push({ lane: "orbital", title: "Orbit", body: catalogState === "ERROR" ? "Satellite catalog did not load. Refresh the page." : catalogState });
  else notes.push({ lane: "orbital", title: "Orbit", body: tle.birds.length + " satellites in the catalog" + (catalogAge != null ? " · " + agePlain(catalogAge) : "") + (fix ? "" : " · press Use my location for pass times") });

  notes.push({ lane: "rf", title: "RF", body: "Bluetooth scan is in RF Scan above. Wi-Fi and cell need hardware. " + ble + "." });
  notes.push({ lane: "geofences", title: "Geofences", body: fences.length ? fences.length + " armed" : "None · add one under Geofence" });
  if (queue.length) notes.push({ lane: "all", title: "Queue", body: queue.length + " queued on this device only" });

  armed.forEach((watch) => {
    if (watch.kind === "rf") {
      notes.push({ lane: "rf", title: "RF " + watch.value, body: "This browser cannot scan Wi-Fi or cell. Use an ESP32 over USB or the RF Sentinel Android app." });
      return;
    }
    if (watch.kind === "icao") {
      if (air.error) notes.push({ lane: "air", title: "Aircraft " + watch.value, body: "Aircraft feed did not load. Press Check feeds to try again." });
      else {
        const hit = findAircraft(aircraft, watch.value);
        if (hit) hits.push({ lane: "air", title: hit.call || hit.id, body: (hit.call ? hit.id : "no call sign") + " · " + hit.lat.toFixed(3) + "," + hit.lon.toFixed(3) });
        else notes.push({ lane: "air", title: "Aircraft " + watch.value, body: "Not in the current aircraft feed" });
      }
    }
    if (watch.kind === "mmsi") {
      if (sea.error) notes.push({ lane: "sea", title: "Ship " + watch.value, body: "Ship feed did not load. Press Check feeds to try again." });
      else {
        const hit = findShip(ships, watch.value);
        if (hit) hits.push({ lane: "sea", title: "Ship " + hit.id, body: hit.lat.toFixed(3) + "," + hit.lon.toFixed(3) });
        else notes.push({ lane: "sea", title: "Ship " + watch.value, body: "Not in the current ship feed" });
      }
    }
    if (watch.kind === "norad") {
      const bird = findBird(tle.birds, watch.value);
      if (!bird) {
        notes.push({ lane: "orbital", title: "NORAD " + watch.value, body: "Not in the satellite catalog" });
        return;
      }
      const age = epochAgeDays(bird.omm ? bird.omm.EPOCH : bird.l1);
      const ageText = agePlain(age);
      if (!fix) {
        notes.push({ lane: "orbital", title: bird.name, body: ageText + " · press Use my location for pass times" });
        return;
      }
      try {
        const satrec = bird.omm && tle.orbit.json2satrec ? tle.orbit.json2satrec(bird.omm) : tle.orbit.twoline2satrec(bird.l1, bird.l2);
        const now = tle.orbit.observe(satrec, new Date(), fix);
        if (!now) notes.push({ lane: "orbital", title: bird.name, body: "Could not compute this pass" });
        else if (now.el > 0) hits.push({ lane: "orbital", title: bird.name, body: now.el.toFixed(1) + "° above the horizon · " + ageText });
        else notes.push({ lane: "orbital", title: bird.name, body: "Below the horizon · " + ageText });
      } catch (err) {
        notes.push({ lane: "orbital", title: bird.name, body: "Orbit data was rejected" });
      }
    }
  });

  const cameraWatches = armed.filter((row) => row.kind === "camera");
  if (!cameraWatches.length && !fences.length) notes.push({ lane: "cameras", title: "Cameras", body: "Not watching · add a camera ID" });
  for (const watch of cameraWatches) {
    const cam = await pull(FEEDS.cameras + "?id=" + encodeURIComponent(watch.value), remember);
    const features = cam.data && Array.isArray(cam.data.features) ? cam.data.features : [];
    if (cam.error) notes.push({ lane: "cameras", title: "Camera " + watch.value, body: "Camera feed did not load. Press Check feeds to try again." });
    else if (!features.length) notes.push({ lane: "cameras", title: "Camera " + watch.value, body: "No location in the camera catalog" });
    else {
      const feature = features[0];
      const coords = feature.geometry && feature.geometry.coordinates;
      notes.push({
        lane: "cameras",
        title: "Camera " + watch.value,
        body: "In the camera catalog" + (coords ? " · " + Number(coords[1]).toFixed(3) + "," + Number(coords[0]).toFixed(3) : ""),
      });
    }
  }

  fences.forEach((fence) => {
    const center = { lat: fence.lat, lon: fence.lon };
    aircraft.forEach((row) => {
      if (air.error || !Number.isFinite(row.lat)) return;
      if (insideFence(fence, row)) {
        hits.push({ lane: "geofences", title: fence.name + " · air", body: (row.call || row.id || "aircraft") + " is inside the fence" });
      }
    });
    ships.forEach((row) => {
      if (sea.error) return;
      if (insideFence(fence, row)) hits.push({ lane: "geofences", title: fence.name + " · sea", body: row.id + " is inside the fence" });
    });
  });

  hits.sort((a, b) => rankText(b.body + " " + b.title) - rankText(a.body + " " + a.title));
  const activeCount = hits.length;
  const checked = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  say(hold || (activeCount ? activeCount + (activeCount === 1 ? " hit" : " hits") : "No hits") + " · checked " + checked);
  hold = null;
  last = { hits, notes };
  show(hits, notes);
  busy = false;
}

document.querySelectorAll(".sn-tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    lane = btn.dataset.lane;
    document.querySelectorAll(".sn-tabs button").forEach((peer) => {
      peer.setAttribute("aria-selected", peer === btn ? "true" : "false");
    });
    // Switch at once from the last check; the fresh check follows.
    if (last) show(last.hits, last.notes);
    evaluate();
  });
});

document.getElementById("sn-add").addEventListener("click", async () => {
  const kind = document.getElementById("sn-kind").value;
  const value = document.getElementById("sn-value").value.trim();
  if (!validWatch(kind, value)) { answer("ENTER A VALID " + (document.getElementById("sn-kind").selectedOptions[0] || {}).textContent); return; }
  await putRow("watches", { id: id(), kind, value, armed: true });
  evaluate();
});

document.getElementById("sn-fence").addEventListener("click", async () => {
  const raw = ["sn-flat", "sn-flon", "sn-frad"].map((k) => document.getElementById(k).value.trim());
  const [lat, lon, radiusM] = raw.map(Number);
  const name = document.getElementById("sn-fname").value.trim() || "FENCE";
  if (raw.some((v) => v === "") || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(radiusM)
    || Math.abs(lat) > 90 || Math.abs(lon) > 180 || radiusM <= 0) {
    answer("ENTER LAT, LON AND RADIUS");
    return;
  }
  const gate = await decide("noul", { name });
  const spam = gate && gate.answers && gate.answers.spam;
  if (spam && spam.noul >= 0.8) { say("Please wait"); return; }
  await putRow("fences", { id: id(), name, lat, lon, radiusM, armed: true });
  evaluate();
});

document.getElementById("sn-fix").addEventListener("click", () => {
  if (!navigator.geolocation) { answer("This browser cannot share location"); return; }
  navigator.geolocation.getCurrentPosition((pos) => {
    fix = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    say("Location set");
    evaluate();
  }, () => answer("Location was blocked or unavailable"), { enableHighAccuracy: true, timeout: 8000 });
});

document.getElementById("sn-refresh").addEventListener("click", evaluate);

document.getElementById("sn-ble").addEventListener("click", async () => {
  if (!navigator.bluetooth || !navigator.bluetooth.requestDevice) {
    ble = "This browser cannot pair Bluetooth · use Chrome or Edge";
    hold = ble;
    say(ble);
    evaluate();
    return;
  }
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: BLE.namePrefix, services: [BLE.uart] }],
      optionalServices: [BLE.uart],
    });
    ble = device && device.name ? "paired " + device.name : "node paired";
    say(ble);
  } catch (err) {
    ble = "No EXOpace node picked";
  }
  hold = ble;
  say(ble);
  evaluate();
});

say("Checking feeds…");
// First check waits until the page has painted, so feeds and orbit math do not delay the first view.
function firstCheck() {
  const go = () => evaluate();
  if ("requestIdleCallback" in window) requestIdleCallback(go, { timeout: 1500 });
  else setTimeout(go, 200);
}
if (document.readyState === "complete") firstCheck();
else addEventListener("load", firstCheck, { once: true });
