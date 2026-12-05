/* Visible satellite passes and a calendar (.ics) of them.
   Visible = the satellite is in sunlight, the observer's sun is at least 6° below the horizon
   (civil twilight or darker), and the satellite is 10° or more above the horizon.
   Orbit: Celestrak TLE + SGP4 (satellite.js). Sun: the Astronomical Almanac low-precision formula
   (about 0.01°). Shadow: a cylindrical Earth shadow, which can be a few seconds off at the edges. */
import { twoline2satrec } from "./satellite/io.js";
import { propagate, gstime } from "./satellite/propagation.js";
import { eciToEcf, ecfToLookAngles } from "./satellite/transforms.js";

const RE = 6378.137, AU = 149597870.7, D2R = Math.PI / 180, MIN_EL = 10, SUN_MAX = -6;
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (az) => COMPASS[Math.round((((az % 360) + 360) % 360) / 45) % 8];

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

/* Visible windows for one TLE row over `days` from `start` (ms). Step 20 s. */
function visiblePasses(row, obs, start, days) {
  const satrec = twoline2satrec(row.l1, row.l2);
  const end = start + (days || 7) * 86400000, step = 20000, out = [];
  let open = null;
  for (let t = start; t <= end; t += step) {
    const when = new Date(t);
    const pv = propagate(satrec, when);
    if (!pv || !pv.position) { open = close(open, out); continue; }
    const look = ecfToLookAngles(gd(obs), eciToEcf(pv.position, gstime(when)));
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
    const dir = "rises in the " + compass(p.startAz) + " at " + Math.round(p.startEl) + "°, highest " + Math.round(p.maxEl) + "° in the " + compass(p.maxAz) + ", fades or sets in the " + compass(p.endAz) + " at " + Math.round(p.endEl) + "°";
    L.push("BEGIN:VEVENT",
      "UID:" + meta.norad + "-" + utc(p.start) + "@exopace.net",
      "DTSTAMP:" + now,
      "DTSTART:" + utc(p.start),
      "DTEND:" + utc(p.end + 20000),
      "SUMMARY:" + esc(meta.name + " visible · up to " + Math.round(p.maxEl) + "° · " + compass(p.startAz) + " to " + compass(p.endAz)),
      "DESCRIPTION:" + esc(meta.name + " " + dir + ". Look for a steady, bright moving point. For " + meta.place + ". " + meta.source),
      "LOCATION:" + esc(meta.place),
      "GEO:" + meta.lat.toFixed(4) + ";" + meta.lon.toFixed(4),
      "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT10M", "DESCRIPTION:" + esc(meta.name + " visible pass in 10 minutes"), "END:VALARM",
      "END:VEVENT");
  });
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

export { sunEci, sunElevation, sunlit, visiblePasses, buildIcs, compass, MIN_EL, SUN_MAX };
