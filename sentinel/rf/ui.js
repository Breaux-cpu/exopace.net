/*
 * EXOpace RF scan — Sentinel deck UI.
 * Copyright © 2026 CIS-C0 (original signatures) and EXOpace contributors.
 * Licensed under GNU GPL-3.0-or-later. See sentinel/rf/LICENSE.
 */
import { CATEGORIES, classify, isAlertable, loadPresetEntries } from "./matcher.js";
import { capabilityReport, createScanner } from "./scan.js";
import { SAFE_RADIUS_M, batteryLine, insideSafe, nextName } from "./quiet.js";
import {
  allDetections, clearDetections, loadSettings, saveSettings, shareOrDownload, upsertDetection,
} from "./store.js";

const root = document.getElementById("rf-deck");
if (!root) {
  throw new Error("RF deck markup is missing");
}

const els = {
  caps: document.getElementById("rf-caps"),
  status: document.getElementById("rf-status"),
  alerts: document.getElementById("rf-alerts"),
  devices: document.getElementById("rf-devices"),
  count: document.getElementById("rf-count"),
  filters: document.getElementById("rf-filters"),
  start: document.getElementById("rf-start"),
  pick: document.getElementById("rf-pick"),
  stop: document.getElementById("rf-stop"),
  serial: document.getElementById("rf-serial"),
  exportJson: document.getElementById("rf-export-json"),
  exportCsv: document.getElementById("rf-export-csv"),
  clear: document.getElementById("rf-clear"),
  quiet: document.getElementById("rf-quiet-status"),
  safeList: document.getElementById("rf-safe-list"),
  safeAdd: document.getElementById("rf-safe-add"),
  autoStop: document.getElementById("rf-autostop"),
  battery: document.getElementById("rf-battery"),
};

let settings = null;
let entries = [];
let rows = [];
let categoryFilter = "all";
const seenAlerts = new Set();
const report = capabilityReport();

function say(text) {
  if (els.status) els.status.textContent = text;
}

/* Messages from the buttons on this screen also show right under them. The status line sits higher up the page
   and is often scrolled out of view, so a tap on Export or Mark safe looked like it did nothing. */
function sayHere(text) {
  say(text);
  const n = document.getElementById("rf-action-note");
  if (n) { n.textContent = text; n.hidden = !text; }
}

function deviceKey(advert) {
  if (advert.mac) return "mac:" + advert.mac.toLowerCase();
  if (advert.id) return "id:" + advert.id;
  if (advert.name) return "name:" + advert.name.toLowerCase();
  return "anon:" + (advert.receivedAt || Date.now());
}

function enabledCategories() {
  if (settings && settings.enabledCategories) return settings.enabledCategories;
  const defaults = {};
  for (const [id, meta] of Object.entries(CATEGORIES)) defaults[id] = meta.defaultEnabled;
  return defaults;
}

function visibleHits(hits) {
  const enabled = enabledCategories();
  return (hits || []).filter((hit) => enabled[hit.category] !== false);
}

function paintCaps() {
  if (!els.caps) return;
  els.caps.replaceChildren();
  for (const row of report.rows) {
    const card = document.createElement("article");
    card.className = "exo-slab rf-cap";
    card.dataset.state = row.state;
    const h = document.createElement("span");
    h.className = "exo-k";
    h.textContent = row.title;
    const p = document.createElement("p");
    p.textContent = row.detail;
    card.append(h, p);
    els.caps.append(card);
  }
}

function paintFilters() {
  if (!els.filters) return;
  const enabled = enabledCategories();
  const present = new Set(rows.flatMap((row) => (row.hits || []).map((hit) => hit.category)));
  const cats = [["all", "All"], ...Object.keys(CATEGORIES)
    .filter((id) => enabled[id] || present.has(id))
    .map((id) => [id, CATEGORIES[id].tag])];
  els.filters.replaceChildren();
  for (const [id, label] of cats) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.cat = id;
    btn.setAttribute("aria-pressed", categoryFilter === id ? "true" : "false");
    btn.textContent = label;
    btn.addEventListener("click", () => {
      categoryFilter = id;
      paintFilters();
      paintDevices();
    });
    els.filters.append(btn);
  }
}

function paintDevices() {
  if (!els.devices) return;
  const visible = rows.filter((row) => {
    if (!row.hits || !row.hits.length) return categoryFilter === "all";
    if (categoryFilter === "all") return true;
    return row.hits.some((hit) => hit.category === categoryFilter);
  });
  if (els.count) els.count.textContent = String(visible.length);
  els.devices.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "rf-empty";
    empty.textContent = rows.length
      ? "No detections in this category."
      : "No detections yet.";
    els.devices.append(empty);
    return;
  }
  for (const row of visible) {
    const best = (row.hits && row.hits[0]) || null;
    const article = document.createElement("article");
    article.className = "rf-device";
    article.dataset.tier = best ? best.tier : "none";
    const h = document.createElement("h2");
    h.textContent = (best && best.label) || row.name || "UNNAMED DEVICE";
    const chips = document.createElement("div");
    for (const hit of row.hits || []) {
      const chip = document.createElement("span");
      chip.className = "rf-chip";
      chip.textContent = `${(CATEGORIES[hit.category] || {}).tag || hit.category} · ${hit.tier} · ${hit.confidence}`;
      chips.append(chip);
    }
    const p = document.createElement("p");
    p.textContent = best ? best.evidence : (row.note || "Heard, but no signature matched.");
    const dl = document.createElement("dl");
    const facts = [
      ["NAME", row.name || "—"],
      ["ADDR", row.mac || "HIDDEN BY BROWSER"],
      ["RSSI", row.rssi == null ? "—" : String(row.rssi)],
      ["COUNT", String(row.count || 1)],
      ["LAST", row.lastSeen ? row.lastSeen.replace("T", " ").replace("Z", " UTC") : "—"],
      ["VIA", row.transport || "—"],
      ["SOURCE", best ? best.source : "—"],
    ];
    for (const [k, v] of facts) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
    article.append(h, chips, p, dl);
    els.devices.append(article);
  }
}

function pushAlert(row, hits) {
  const alertable = hits.filter((hit) => isAlertable(hit, settings.threshold));
  if (!alertable.length || !els.alerts) return;
  if (quietHere) { quietMuted++; paintQuiet(); return; }
  const key = row.id + ":" + alertable[0].label;
  if (seenAlerts.has(key)) return;
  seenAlerts.add(key);
  const note = document.createElement("div");
  note.className = "rf-alert";
  note.setAttribute("role", "status");
  const strong = document.createElement("strong");
  strong.textContent = "ALERT · " + alertable[0].label;
  const p = document.createElement("p");
  p.textContent = alertable[0].evidence;
  note.append(strong, p);
  els.alerts.prepend(note);
  while (els.alerts.children.length > 5) els.alerts.lastChild.remove();
}

async function remember(advert) {
  const hits = visibleHits(classify(advert, { entries }));
  const row = {
    id: deviceKey(advert),
    name: advert.name || "",
    mac: advert.mac || "",
    transport: advert.transport || "",
    rssi: advert.rssi,
    hits,
    bestCategory: hits[0] ? hits[0].category : "",
    note: advert.note || "",
    updatedAt: advert.receivedAt || new Date().toISOString(),
    lastSeen: advert.receivedAt || new Date().toISOString(),
  };
  const saved = await upsertDetection(row);
  rows = rows.filter((item) => item.id !== saved.id);
  rows.unshift(saved);
  pushAlert(saved, hits);
  paintFilters();
  paintDevices();
  if (hits.length) say((hits[0].tier === "strong" ? "HIT " : "FLAG ") + hits[0].label);
  else say("Heard a signal, no matching signature");
}

async function refreshRows() {
  rows = await allDetections();
  paintFilters();
  paintDevices();
}

/* Safe places: alerts stay quiet inside one; detections are still logged. */
let fix = null;
let quietHere = null;
let quietMuted = 0;
let geoWatch = null;
let geoDenied = false;
let scanning = false;
let stopTimer = 0;
let battery = null;

function placesNow() { return (settings && Array.isArray(settings.safePlaces)) ? settings.safePlaces : []; }

function paintQuiet() {
  const places = placesNow();
  if (els.safeList) {
    els.safeList.replaceChildren();
    for (const p of places) {
      const li = document.createElement("li");
      li.dataset.here = quietHere && quietHere.id === p.id ? "true" : "false";
      const span = document.createElement("span");
      span.textContent = p.name + " · " + (p.radius || SAFE_RADIUS_M) + " m" + (li.dataset.here === "true" ? " · you are here" : "");
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "rf-ghost";
      rm.textContent = "Remove";
      rm.setAttribute("aria-label", "Remove " + p.name);
      rm.addEventListener("click", async () => {
        settings.safePlaces = placesNow().filter((x) => x.id !== p.id);
        await saveSettings(settings);
        quietHere = insideSafe(settings.safePlaces, fix);
        paintQuiet();
      });
      li.append(span, rm);
      els.safeList.append(li);
    }
  }
  if (!els.quiet) return;
  let text;
  if (!places.length) {
    text = "No safe places. Mark this place safe to mute alerts within " + SAFE_RADIUS_M + " m of it. Detections are still logged.";
  } else if (geoDenied) {
    text = "Location is off for this page, so safe places cannot quiet alerts. Alerts stay on everywhere.";
  } else if (quietHere) {
    text = "Inside " + quietHere.name + ": alerts are quiet, detections are still logged" + (quietMuted ? " (" + quietMuted + " quieted so far)." : ".");
  } else if (!scanning) {
    text = places.length + (places.length === 1 ? " safe place" : " safe places") + ". Your location is checked only while a scan runs.";
  } else if (!fix) {
    text = "Checking your location against " + places.length + (places.length === 1 ? " safe place" : " safe places") + "…";
  } else {
    text = "Outside your safe places: alerts are on.";
  }
  els.quiet.textContent = text;
}

function onFix(pos) {
  fix = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
  geoDenied = false;
  const was = quietHere;
  quietHere = insideSafe(placesNow(), fix);
  if (!was && quietHere) quietMuted = 0;
  paintQuiet();
}

function watchPlaces(on) {
  if (!navigator.geolocation) return;
  if (on && placesNow().length && geoWatch == null) {
    geoWatch = navigator.geolocation.watchPosition(onFix, (err) => {
      if (err && err.code === 1) { geoDenied = true; quietHere = null; paintQuiet(); }
    }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 30000 });
  } else if (!on && geoWatch != null) {
    navigator.geolocation.clearWatch(geoWatch);
    geoWatch = null;
    quietHere = null;
  }
}

function paintBattery() {
  if (!els.battery) return;
  const line = batteryLine(battery, scanning);
  els.battery.hidden = !line;
  els.battery.textContent = line;
}

function scanState(on) {
  scanning = on;
  clearTimeout(stopTimer);
  const mins = Number(settings && settings.autoStopMin) || 0;
  if (on && mins > 0) {
    stopTimer = setTimeout(() => {
      onStop().then(() => say("Scan stopped after " + mins + " min (auto-stop). Start it again when you need it."));
    }, mins * 60000);
  }
  watchPlaces(on);
  paintQuiet();
  paintBattery();
}

async function markSafe() {
  if (!navigator.geolocation) { sayHere("This browser cannot share location, so a safe place cannot be marked."); return; }
  sayHere("Finding your location…");
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const here = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
    if (here.accuracy > SAFE_RADIUS_M) {
      sayHere("Location is only good to " + Math.round(here.accuracy) + " m here, wider than a safe place. Try again outdoors or with Wi-Fi on.");
      return;
    }
    const places = placesNow().slice();
    const place = { id: "safe" + Date.now(), name: nextName(places), lat: +here.lat.toFixed(5), lon: +here.lon.toFixed(5), radius: SAFE_RADIUS_M };
    places.push(place);
    settings.safePlaces = places;
    await saveSettings(settings);
    fix = here;
    geoDenied = false;
    quietHere = insideSafe(places, fix);
    if (scanning) watchPlaces(true);
    paintQuiet();
    sayHere("Marked " + place.name + ". Alerts stay quiet within " + SAFE_RADIUS_M + " m of here.");
  }, (err) => {
    if (err && err.code === 1) { geoDenied = true; paintQuiet(); sayHere("Location permission denied, so no safe place was marked."); }
    else sayHere("Could not get a location. Try again.");
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}

const scanner = createScanner({
  advert: (advert) => { remember(advert).catch((err) => say(String(err.message || err))); },
  status: (info) => say(info.text),
  error: (err) => say(String(err.message || err)),
  "serial-info": (info) => say(info.firmware ? "USB · " + info.firmware : info.detail),
});

function bindLane() {
  document.querySelectorAll(".sn-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      root.classList.toggle("rf-lane-on", btn.dataset.lane === "rf");
    });
  });
}

function ensureHint(id, text) {
  let node = document.getElementById(id);
  if (!node && root) {
    node = document.createElement("p");
    node.id = id;
    node.className = "rf-disabled-hint";
    node.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0";
    root.appendChild(node);
  }
  if (node) node.textContent = text;
  return id;
}

function explainDisabled(btn, isDisabled, hintId, reason) {
  if (!btn) return;
  btn.disabled = isDisabled;
  if (isDisabled) {
    btn.title = reason;
    btn.setAttribute("aria-describedby", ensureHint(hintId, reason));
  } else {
    btn.removeAttribute("title");
    btn.removeAttribute("aria-describedby");
  }
}

function setBusy(busy) {
  const noBtReason = report.cap.ios ? "Web Bluetooth is unavailable in iOS Safari; use desktop Chrome or Android." : "Web Bluetooth is not supported in this browser.";
  const startDis = busy && report.cap.requestLEScan ? true : !report.cap.requestLEScan && !report.cap.requestDevice ? true : busy;
  explainDisabled(els.start, startDis, "rf-hint-start", busy ? "Scan already running." : noBtReason);
  explainDisabled(els.pick, !report.cap.requestDevice || (busy && !report.cap.requestDevice), "rf-hint-pick", noBtReason);
  explainDisabled(els.serial, !report.cap.serial, "rf-hint-serial", "Web Serial is not supported in this browser (use desktop Chrome or Edge with a USB scanner).");
  explainDisabled(els.stop, !busy, "rf-hint-stop", "Start a scan before stopping.");
}

async function onStart() {
  try {
    if (report.cap.requestLEScan) {
      setBusy(true);
      await scanner.startLEScan();
      scanState(true);
    } else if (report.cap.requestDevice) {
      setBusy(true);
      await scanner.pickDevice();
    } else {
      say(report.cap.ios ? "Needs the Android app or desktop Chrome" : "Bluetooth unavailable");
    }
  } catch (err) {
    setBusy(false);
    const name = err && err.name;
    if (name === "NotFoundError") say("No device selected");
    else if (name === "SecurityError" || name === "NotAllowedError") say("Bluetooth permission denied");
    else say(String((err && err.message) || err));
  }
}

async function onPick() {
  try {
    setBusy(true);
    await scanner.pickDevice();
  } catch (err) {
    const name = err && err.name;
    if (name === "NotFoundError") say("No device selected");
    else if (name === "NotAllowedError" || name === "SecurityError") say("Bluetooth permission denied");
    else say(String((err && err.message) || err));
    setBusy(false);
  }
}

async function onStop() {
  await scanner.stopAll();
  setBusy(false);
  scanState(false);
  say("Ready");
}

async function onSerial() {
  try {
    setBusy(true);
    await scanner.connectSerial();
  } catch (err) {
    setBusy(false);
    const name = err && err.name;
    if (name === "NotFoundError") say("No USB device selected");
    else if (name === "NotAllowedError" || name === "SecurityError") say("USB serial permission denied");
    else say(String((err && err.message) || err));
  }
}

paintCaps();
setBusy(false);
if (!report.cap.requestLEScan && els.start) {
  els.start.textContent = report.cap.requestDevice ? "Pick a device" : "Bluetooth unavailable";
  if (!report.cap.requestDevice) els.start.disabled = true;
}
if (els.start) els.start.addEventListener("click", onStart);
if (els.pick) els.pick.addEventListener("click", onPick);
if (els.stop) els.stop.addEventListener("click", onStop);
if (els.serial) els.serial.addEventListener("click", onSerial);
async function exportLog(kind) {
  const saved = await allDetections();
  if (!saved.length) {
    sayHere("NOTHING TO EXPORT YET · NO DETECTIONS ON THIS DEVICE");
    return;
  }
  await shareOrDownload(kind);
  sayHere(`EXPORTED ${saved.length} ${saved.length === 1 ? "DETECTION" : "DETECTIONS"} · ${kind.toUpperCase()}`);
}
if (els.exportJson) els.exportJson.addEventListener("click", () => exportLog("json").catch((err) => sayHere(String(err.message || err))));
if (els.exportCsv) els.exportCsv.addEventListener("click", () => exportLog("csv").catch((err) => sayHere(String(err.message || err))));
if (els.clear) {
  els.clear.addEventListener("click", async () => {
    await clearDetections();
    rows = [];
    seenAlerts.clear();
    if (els.alerts) els.alerts.replaceChildren();
    paintFilters();
    paintDevices();
    sayHere("LOG CLEARED · LOCAL ONLY");
  });
}
bindLane();

settings = await loadSettings();
try {
  entries = await loadPresetEntries(settings.presets || ["global"]);
  if (settings.customEntries && settings.customEntries.length) entries = entries.concat(settings.customEntries);
  say("Ready · " + entries.length + " signatures loaded");
} catch (err) {
  say("Signature list did not load. Refresh the page.");
}
if (!Array.isArray(settings.safePlaces)) settings.safePlaces = [];
if (els.autoStop) {
  els.autoStop.value = String(Number(settings.autoStopMin) || 0);
  els.autoStop.addEventListener("change", async () => {
    settings.autoStopMin = Number(els.autoStop.value) || 0;
    await saveSettings(settings);
    if (scanning) scanState(true);
    sayHere(settings.autoStopMin ? "A scan now stops itself after " + settings.autoStopMin + " min." : "Scans run until you tap Stop.");
  });
}
if (els.safeAdd) els.safeAdd.addEventListener("click", () => { markSafe().catch((err) => sayHere(String(err.message || err))); });
if (navigator.getBattery) {
  navigator.getBattery().then((b) => {
    battery = b;
    const up = () => paintBattery();
    b.addEventListener("levelchange", up);
    b.addEventListener("chargingchange", up);
    paintBattery();
  }).catch(() => {});
}
paintQuiet();
await refreshRows();
await saveSettings(settings);
