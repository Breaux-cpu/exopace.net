import test from "node:test";
import assert from "node:assert/strict";
import { trimSondes, onRequestGet } from "../functions/api/weather/sondes.js";

test("trimSondes keeps fresh balloons and drops receiver details", () => {
  const now = Date.parse("2026-12-13T14:00:00Z");
  const out = trimSondes({
    A1: { lat: 38.3, lon: -97.4, alt: 622.7, vel_v: -3.1, vel_h: 4.3, temp: 1.7, humidity: 49.7, datetime: "2026-12-13T13:54:30Z", subtype: "RS41-NG", manufacturer: "Vaisala", uploader_callsign: "N0XXX", uploader_position: "38,-98" },
    OLD: { lat: 1, lon: 1, datetime: "2026-12-13T11:00:00Z" },
    BAD: { lat: "x", lon: 2, datetime: "2026-12-13T13:59:00Z" },
  }, now);
  assert.equal(out.length, 1);
  assert.equal(out[0].serial, "A1");
  assert.equal(out[0].type, "RS41-NG");
  assert.ok(!("uploader_callsign" in out[0]) && !JSON.stringify(out).includes("N0XXX"));
});

test("trimSondes handles empty input", () => {
  assert.deepEqual(trimSondes({}, Date.now()), []);
  assert.deepEqual(trimSondes(null, Date.now()), []);
});

test("onRequestGet: one upstream call serves later clients, failures cool down", async () => {
  const store = new Map();
  globalThis.caches = { default: {
    async match(req) { const v = store.get(req.url); return v ? v.clone() : undefined; },
    async put(req, res) { store.set(req.url, res.clone()); },
  } };
  const waits = [];
  const waitUntil = (p) => waits.push(p);
  let calls = 0;
  let mode = "ok";
  globalThis.fetch = async () => {
    calls++;
    if (mode === "429") return new Response("Blocked", { status: 429 });
    return new Response(JSON.stringify({ A1: { lat: 1, lon: 2, datetime: new Date().toISOString(), uploader_callsign: "N0XXX" } }), { status: 200 });
  };
  const r1 = await onRequestGet({ waitUntil }); await Promise.all(waits);
  const r2 = await onRequestGet({ waitUntil }); await Promise.all(waits);
  assert.equal(r1.status, 200); assert.equal(r2.status, 200); assert.equal(calls, 1);
  assert.ok(!JSON.stringify(await r2.json()).includes("N0XXX"));
  // age the good copy past 5 min and make upstream fail with 429
  const dk = "https://exopace.net/api/weather/sondes#v2-data";
  const good = await store.get(dk).json(); good.fetched -= 6 * 60 * 1000;
  store.set(dk, new Response(JSON.stringify(good)));
  mode = "429";
  const r3 = await onRequestGet({ waitUntil }); await Promise.all(waits);
  const b3 = await r3.json();
  assert.equal(calls, 2); assert.equal(r3.status, 200); assert.equal(b3.stale, true);
  const r4 = await onRequestGet({ waitUntil }); await Promise.all(waits);
  assert.equal(calls, 2, "cooldown blocks upstream");
  assert.equal((await r4.json()).stale, true);
  // no good copy at all -> error with retry time, still no upstream call during cooldown
  store.delete(dk);
  const r5 = await onRequestGet({ waitUntil }); await Promise.all(waits);
  const b5 = await r5.json();
  assert.equal(calls, 2); assert.equal(r5.status, 503); assert.ok(b5.retryAt > Date.now());
  assert.match(b5.error, /limiting/);
});
