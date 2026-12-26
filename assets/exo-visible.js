/* Satellite pass prediction (next overhead pass + visible passes) and calendar (.ics) export.
   Supports CelesTrak GP JSON (OMM, including 6-digit NORAD IDs 100000+), live satellite.js SatRec,
   and 2-line TLE.
   Visible = the satellite is in sunlight, the observer's sun is at least 6° below the horizon
   (civil twilight or darker), and the satellite is 10° or more above the horizon.
   Orbit: Celestrak GP JSON / TLE + SGP4 (satellite.js). Sun: the Astronomical Almanac low-precision
   formula (about 0.01°). Shadow: a cylindrical Earth shadow, which can be a few seconds off at the edges. */
import { twoline2satrec, json2satrec } from "./satellite/io.js";
import { propagate, gstime } from "./satellite/propagation.js";
import { eciToEcf, ecfToLookAngles } from "./satellite/transforms.js";

const RE = 6378.137, AU = 149597870.7, D2R = Math.PI / 180, MIN_EL = 10, SUN_MAX = -6;
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (az) => COMPASS[Math.round((((az % 360) + 360) % 360) / 45) % 8];

function toSatrec(row) {
  if (!row || typeof row !== "object") return null;
  if (row.satrec && typeof row.satrec === "object") return row.satrec;
  if (row.rec && typeof row.rec === "object") return row.rec;
  if (row.omm && typeof row.omm === "object") return json2satrec(row.omm);
  if (typeof row.OBJECT_NAME === "string" && typeof row.MEAN_MOTION === "number") return json2satrec(row);
  if (typeof row.l1 === "string" && typeof row.l2 === "string") return twoline2satrec(row.l1, row.l2);
  return null;
}

function sunEci(date) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.46 + 0.9856474 * n) * D2R, g = (357.528 + 0.9856003 * n) * D2R;
  const lam = L + (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
  const eps = (23.439 - 0.0000004 * n) * D2R;
  const r = (1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g)) * AU;
  return { x: r * Math.cos(lam), y: r * Math.cos(eps) * Math.sin(lam), z: r * Math.sin(eps) * Math.sin(lam) };
}
function gd(obs) { return { longitude: obs.lon * D2R, latitude: obs.lat * D2R, height: obs.heightKm || 0 }; }
function sunElevation(date, obs) {
  const s = sunEci(date);
  return ecfToLookAngles(gd(obs), eciToEcf(s, gstime(date))).elevation / D2R;
}
function sunlit(pos, sun) {
  const m = Math.hypot(sun.x, sun.y, sun.z), ux = sun.x / m, uy = sun.y / m, uz = sun.z / m;
  const along = pos.x * ux + pos.y * uy + pos.z * uz;
  if (along > 0) return true;
  return Math.hypot(pos.x - along * ux, pos.y - along * uy, pos.z - along * uz) > RE;
}
function lookAt(satrec, tMs, obsGd) {
  const when = new Date(tMs);
  const pv = propagate(satrec, when);
  if (!pv || !pv.position) return null;
  const look = ecfToLookAngles(obsGd, eciToEcf(pv.position, gstime(when)));
  if (!look || !Number.isFinite(look.elevation) || !Number.isFinite(look.azimuth)) return null;
  return { el: look.elevation / D2R, az: ((look.azimuth / D2R) % 360 + 360) % 360, pos: pv.position, when };
}

/* Next overhead pass (any lighting, el >= minEl) over obs within horizonHours (default 48 h).
   Coarse 60 s scan + 5 s refinement around elevation >= minEl keeps computation under ~5 ms. */
function nextPass(row, obs, start, opts) {
  const satrec = toSatrec(row);
  if (!satrec || !obs || !Number.isFinite(obs.lat) || !Number.isFinite(obs.lon)) return null;
  const o = opts || {};
  const minEl = Number.isFinite(o.minEl) ? o.minEl : MIN_EL;
  const horizonHours = Number.isFinite(o.horizonHours) ? o.horizonHours : 48;
  const coarseStep = Number.isFinite(o.coarseStepMs) ? o.coarseStepMs : 60000;
  const fineStep = Number.isFinite(o.fineStepMs) ? o.fineStepMs : 5000;
  const maxPassMs = 2 * 3600 * 1000;
  const t0 = Number.isFinite(start) ? start : Date.now();
  const endHorizon = t0 + horizonHours * 3600 * 1000;
  const obsGd = gd(obs);

  let hitT = null;
  let inProgress = false;
  const first = lookAt(satrec, t0, obsGd);
  if (first && first.el >= minEl) {
    hitT = t0;
    inProgress = true;
  } else {
    for (let t = t0 + coarseStep; t <= endHorizon; t += coarseStep) {
      const sample = lookAt(satrec, t, obsGd);
      if (sample && sample.el >= minEl) {
        hitT = t;
        break;
      }
    }
  }
  if (hitT == null) return null;

  // Refine AOS backward from hitT (unless already overhead at t0)
  let aosT = hitT;
  let aosLook = lookAt(satrec, hitT, obsGd);
  if (!inProgress) {
    const backFloor = Math.max(t0, hitT - coarseStep);
    for (let t = hitT - fineStep; t >= backFloor; t -= fineStep) {
      const sample = lookAt(satrec, t, obsGd);
      if (sample && sample.el >= minEl) {
        aosT = t;
        aosLook = sample;
      } else {
        break;
      }
    }
  }
  if (!aosLook) return null;

  // Refine forward to peak elevation and LOS
  let maxEl = aosLook.el, maxAt = aosT, maxAz = aosLook.az;
  let losT = aosT, losLook = aosLook;
  let continuous = false;
  const losCap = aosT + maxPassMs;
  for (let t = aosT + fineStep; t <= losCap; t += fineStep) {
    const sample = lookAt(satrec, t, obsGd);
    if (!sample || sample.el < minEl) break;
    losT = t;
    losLook = sample;
    if (sample.el > maxEl) {
      maxEl = sample.el;
      maxAt = t;
      maxAz = sample.az;
    }
    if (t + fineStep > losCap) continuous = true;
  }

  return {
    start: aosT,
    end: losT,
    durationSec: Math.max(0, Math.round((losT - aosT) / 1000)),
    startAz: aosLook.az,
    startEl: aosLook.el,
    startDir: compass(aosLook.az),
    maxEl,
    maxAt,
    maxAz,
    maxDir: compass(maxAz),
    endAz: losLook.az,
    endEl: losLook.el,
    endDir: compass(losLook.az),
    inProgress,
    continuous,
  };
}

function formatCountdown(deltaMs) {
  if (!Number.isFinite(deltaMs)) return "";
  const totalSec = Math.max(0, Math.floor(deltaMs / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (d > 0) return d + "d " + pad(h) + "h " + pad(m) + "m";
  if (h > 0) return h + "h " + pad(m) + "m " + pad(s) + "s";
  if (m > 0) return m + "m " + pad(s) + "s";
  return s + "s";
}

function parseObserverCoords(raw) {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(raw || ""));
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon, heightKm: 0, place: lat.toFixed(2) + ", " + lon.toFixed(2) };
}

/* Visible windows for one TLE or GP JSON OMM row over `days` from `start` (ms). Step 20 s. */
function visiblePasses(row, obs, start, days) {
  const satrec = toSatrec(row);
  if (!satrec) return [];
  const end = start + (days || 7) * 86400000, step = 20000, out = [];
  const obsGd = gd(obs);
  let open = null;
  for (let t = start; t <= end; t += step) {
    const when = new Date(t);
    const pv = propagate(satrec, when);
    if (!pv || !pv.position) { open = close(open, out); continue; }
    const look = ecfToLookAngles(obsGd, eciToEcf(pv.position, gstime(when)));
    const el = look.elevation / D2R, az = look.azimuth / D2R;
    const ok = el >= MIN_EL && sunlit(pv.position, sunEci(when)) && sunElevation(when, obs) <= SUN_MAX;
    if (ok) {
      if (!open) open = { start: t, startAz: az, startEl: el, maxEl: el, maxAt: t, maxAz: az };
      if (el > open.maxEl) { open.maxEl = el; open.maxAt = t; open.maxAz = az; }
      open.end = t; open.endAz = az; open.endEl = el;
    } else open = close(open, out);
  }
  close(open, out);
  return out;
}
function close(open, out) { if (open) out.push(open); return null; }

/* RFC 5545 text: escape, then fold at 75 octets. */
function esc(s) { return String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n"); }
function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = []; let cur = "";
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ch; } else cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}
function utc(ms) { return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); }

function buildIcs(passes, meta) {
  const now = utc(meta.now || Date.now());
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//EXOpace//Visible passes//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:" + esc(meta.name + " visible passes")];
  passes.forEach((p) => {
    const mins = Math.max(1, Math.round((p.end - p.start) / 60000));
    const summary = meta.name + " visible pass (" + Math.round(p.maxEl) + "° " + compass(p.startAz) + " to " + compass(p.endAz) + ")";
    const desc = "Look " + compass(p.startAz) + " at " + Math.round(p.startEl) + "°, rises to " + Math.round(p.maxEl) + "° in the " + compass(p.maxAz) +
      ", fades " + compass(p.endAz) + " (" + mins + " min).\nObserver: " + meta.place + " (" + meta.lat.toFixed(4) + ", " + meta.lon.toFixed(4) + ").\n" + meta.source;
    L.push("BEGIN:VEVENT", "UID:" + meta.norad + "-" + utc(p.start) + "@exopace.net", "DTSTAMP:" + now,
      "DTSTART:" + utc(p.start), "DTEND:" + utc(p.end), "SUMMARY:" + esc(summary), "DESCRIPTION:" + esc(desc),
      "LOCATION:" + esc(meta.place), "BEGIN:VALARM", "ACTION:DISPLAY",
      "DESCRIPTION:" + esc(meta.name + " visible pass in 10 min (" + Math.round(p.maxEl) + "°)"),
      "TRIGGER:-PT10M", "END:VALARM", "END:VEVENT");
  });
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

export { toSatrec, nextPass, formatCountdown, parseObserverCoords, visiblePasses, buildIcs, sunElevation, compass, MIN_EL, SUN_MAX };