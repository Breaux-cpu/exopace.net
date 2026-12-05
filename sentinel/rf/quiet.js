/*
 * EXOpace RF scan — safe places and battery notes.
 * Copyright © 2026 EXOpace contributors. GPL-3.0-or-later, see sentinel/rf/LICENSE.
 *
 * A safe place is a spot you mark (home, work). Inside its radius, alerts stay
 * quiet but detections are still logged, so your own devices do not keep
 * alarming. Places stay in this browser's IndexedDB settings.
 */
export const SAFE_RADIUS_M = 150;

export function meters(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* The safe place you are in, or null. A fix worse than the radius never counts as inside. */
export function insideSafe(places, fix) {
  if (!fix || !Array.isArray(places) || !places.length) return null;
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return null;
  const acc = Number.isFinite(fix.accuracy) ? fix.accuracy : 0;
  let best = null;
  for (const p of places) {
    const r = p.radius || SAFE_RADIUS_M;
    if (acc > r) continue;
    const d = meters(p, fix);
    if (d <= r && (!best || d < best.d)) best = { place: p, d };
  }
  return best ? best.place : null;
}

export function nextName(places) {
  const used = new Set((places || []).map((p) => p.name));
  for (let i = 1; ; i++) { const n = "Safe place " + i; if (!used.has(n)) return n; }
}

/* Plain battery line for a running scan, or "" when the browser gives no battery info. */
export function batteryLine(b, scanning) {
  if (!b || !Number.isFinite(b.level)) return "";
  const pct = Math.round(b.level * 100);
  if (b.charging) return "Battery " + pct + "%, charging.";
  if (scanning && pct <= 15) return "Battery " + pct + "%. A Bluetooth scan keeps the radio busy; stop it or plug in.";
  if (scanning) return "Battery " + pct + "%. A scan keeps Bluetooth busy and uses more battery; Stop when you are done, or set auto-stop.";
  return "Battery " + pct + "%.";
}
