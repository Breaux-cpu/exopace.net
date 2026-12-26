import test from "node:test";
import assert from "node:assert/strict";
import forecast from "../assets/exo-forecast.js";
import { onRequest } from "../functions/api/forecast.js";

function makeMetNoSample(tempC, windMs, windDir, precipMm, symbol) {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [-0.1278, 51.5074, 8] },
    properties: {
      meta: { updated_at: "2026-12-26T01:16:00Z" },
      timeseries: Array.from({ length: 16 }, (_, i) => ({
        time: "2026-12-26T" + String(i).padStart(2, "0") + ":00:00Z",
        data: {
          instant: {
            details: {
              air_temperature: tempC + (i % 3),
              wind_speed: windMs + (i === 2 ? 1.5 : 0),
              wind_from_direction: windDir,
              cloud_area_fraction: 85,
              air_pressure_at_sea_level: 1025.7,
            },
          },
          next_1_hours: {
            summary: { symbol_code: i === 0 ? symbol : "lightrain" },
            details: { precipitation_amount: i === 1 ? precipMm : 0.0 },
          },
        },
      })),
    },
  };
}

test("parseWindSpeedMph handles single values, ranges, and decimals", () => {
  assert.equal(forecast.parseWindSpeedMph("5 mph"), 5);
  assert.equal(forecast.parseWindSpeedMph("10 to 15 mph"), 15);
  assert.equal(forecast.parseWindSpeedMph("12.5 mph"), 12.5);
  assert.equal(forecast.parseWindSpeedMph("calm"), null);
  assert.equal(forecast.parseWindSpeedMph(null), null);
});

test("extractPeriods caps at 12 periods and summarize12h computes NWS tactical summary", () => {
  const samplePeriods = Array.from({ length: 20 }, (_, i) => ({
    startTime: "2026-12-26T" + String(i).padStart(2, "0") + ":00:00-06:00",
    endTime: "2026-12-26T" + String(i + 1).padStart(2, "0") + ":00:00-06:00",
    isDaytime: i >= 7 && i <= 17,
    temperature: 50 + i,
    temperatureUnit: "F",
    probabilityOfPrecipitation: { value: i === 5 ? 35 : 10 },
    windSpeed: i === 3 ? "10 to 18 mph" : "6 mph",
    windDirection: i === 3 ? "SSE" : "S",
    shortForecast: i === 0 ? "Mostly Clear" : "Partly Sunny",
  }));
  const periods = forecast.extractPeriods({ properties: { periods: samplePeriods } }, 12);
  assert.equal(periods.length, 12);
  assert.equal(periods[0].tempF, 50);
  assert.equal(periods[0].tempC, 10);
  assert.equal(periods[0].precipMm, null);
  assert.equal(periods[3].windMph, 18);

  const summary = forecast.summarize12h(periods, "nws");
  assert.equal(summary.tempMinF, 50);
  assert.equal(summary.tempMaxF, 61);
  assert.equal(summary.peakWindMph, 18);
  assert.equal(summary.peakWindDir, "SSE");
  assert.equal(summary.peakPrecipPct, 35);
  assert.equal(summary.totalPrecipMm, null);
  assert.equal(summary.precipUnit, "%");
  assert.equal(summary.headline, "Mostly Clear → Partly Sunny");
});

test("extractMetNoPeriods & formatForecastLine keep mm separate from %, include attribution, and never invent gusts", () => {
  const sample = makeMetNoSample(12.2, 5.4, 216.1, 0.4, "cloudy");
  const periods = forecast.extractMetNoPeriods(sample, 12);
  assert.equal(periods.length, 12);
  assert.equal(periods[0].precipPct, null);
  assert.equal(periods[1].precipMm, 0.4);
  assert.equal(periods[0].windDir, "SW");
  assert.equal("windGustMph" in periods[0], false);

  const summary = forecast.summarize12h(periods, "metno");
  assert.equal(summary.precipUnit, "mm");
  assert.equal(summary.peakPrecipPct, null);
  assert.equal(summary.totalPrecipMm, 0.4);
  assert.equal(summary.peakPrecipMm, 0.4);
  assert.equal(summary.headline, "Cloudy → Light Rain");

  const line = forecast.formatForecastLine({
    status: "ok",
    provider: "metno",
    attribution: "Data from MET Norway",
    summary,
    periods,
  });
  assert.match(line, /Precip 0.4 mm/);
  assert.doesNotMatch(line, /%/);
  assert.match(line, /Data from MET Norway/);
});

test("/api/forecast uses NWS for US and falls back to MET Norway for London, Tokyo, offshore, and McMurdo", async () => {
  // 1. US 2-hop success -> provider: nws
  let seenUA = "";
  const usFetch = async (url, opts) => {
    seenUA = opts && opts.headers ? opts.headers["user-agent"] : "";
    if (url.includes("/points/")) {
      return new Response(JSON.stringify({
        properties: {
          gridId: "HGX",
          gridX: 63,
          gridY: 95,
          forecastHourly: "https://api.weather.gov/gridpoints/HGX/63,95/forecast/hourly",
          relativeLocation: { properties: { city: "Houston", state: "TX" } },
        },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      properties: {
        updateTime: "2026-12-26T03:00:00Z",
        periods: [
          {
            startTime: "2026-12-25T22:00:00-06:00",
            isDaytime: false,
            temperature: 49,
            temperatureUnit: "F",
            probabilityOfPrecipitation: { value: 20 },
            windSpeed: "5 to 10 mph",
            windDirection: "SE",
            shortForecast: "Mostly Clear",
          },
        ],
      },
    }), { status: 200 });
  };
  const rUs = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=29.7604&lon=-95.3698"),
    fetchImpl: usFetch,
  });
  assert.equal(rUs.status, 200);
  assert.equal(seenUA, "EXOpace/1.0 (https://exopace.net)");
  const jUs = await rUs.json();
  assert.equal(jUs.status, "ok");
  assert.equal(jUs.provider, "nws");
  assert.equal(jUs.location, "Houston, TX");
  assert.equal(jUs.summary.peakWindMph, 10);
  assert.equal(jUs.summary.precipUnit, "%");

  // 2. London 404 -> MET Norway fallback with 4-decimal coords and identifying UA
  let seenMetUrl = "";
  let seenMetUA = "";
  const rLon = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=51.507412345&lon=-0.127898765"),
    fetchImpl: async (url, opts) => {
      if (url.includes("api.weather.gov")) return new Response(JSON.stringify({ status: 404 }), { status: 404 });
      seenMetUrl = url;
      seenMetUA = opts && opts.headers ? opts.headers["user-agent"] : "";
      return new Response(JSON.stringify(makeMetNoSample(12.2, 5.4, 216.1, 0.4, "cloudy")), {
        status: 200,
        headers: {
          "last-modified": "Sat, 26 Dec 2026 03:36:31 GMT",
          "expires": new Date(Date.now() + 1800 * 1000).toUTCString(),
        },
      });
    },
  });
  assert.equal(rLon.status, 200);
  assert.equal(seenMetUrl, "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=51.5074&lon=-0.1279");
  assert.equal(seenMetUA, "EXOpace/1.0 (https://exopace.net)");
  assert.doesNotMatch(seenMetUA, /Dalvik/i);
  const jLon = await rLon.json();
  assert.equal(jLon.status, "ok");
  assert.equal(jLon.provider, "metno");
  assert.equal(jLon.attribution, "Data from MET Norway");
  assert.equal(jLon.summary.precipUnit, "mm");
  assert.equal(jLon.summary.peakPrecipPct, null);
  assert.equal(jLon.summary.totalPrecipMm, 0.4);

  // 3. Offshore 200 with null forecastHourly -> MET Norway fallback
  const rOffNull = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=25.0&lon=-90.0"),
    fetchImpl: async (url) => {
      if (url.includes("api.weather.gov")) return new Response(JSON.stringify({ properties: { forecastHourly: null } }), { status: 200 });
      return new Response(JSON.stringify(makeMetNoSample(22.0, 7.0, 120, 0.0, "fair_day")), { status: 200 });
    },
  });
  const jOff = await rOffNull.json();
  assert.equal(jOff.status, "ok");
  assert.equal(jOff.provider, "metno");

  // 4. Offshore 500 -> MET Norway fallback
  const rOff500 = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=27.8&lon=-94.0"),
    fetchImpl: async (url) => {
      if (url.includes("api.weather.gov")) return new Response("error", { status: 500 });
      return new Response(JSON.stringify(makeMetNoSample(18.5, 6.2, 90, 1.2, "rain")), { status: 200 });
    },
  });
  const jOff500 = await rOff500.json();
  assert.equal(jOff500.status, "ok");
  assert.equal(jOff500.provider, "metno");
  assert.equal(jOff500.summary.totalPrecipMm, 1.2);

  // 5. Invalid params -> 400
  const rBad = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=999&lon=0"),
  });
  assert.equal(rBad.status, 400);
});

test("/api/forecast MET Norway honors If-Modified-Since (304) and KV stale fallback on 429", async () => {
  const store = new Map();
  const mockKv = {
    async get(k) { return store.has(k) ? JSON.parse(store.get(k)) : null; },
    async put(k, v) { store.set(k, v); },
  };
  const gridKey = forecast.roundGridKey(35.6762, 139.6503);
  const kvKey = "forecast:metno:v1:" + gridKey;
  const cachedPayload = {
    status: "ok",
    provider: "metno",
    source: "live",
    attribution: "Data from MET Norway",
    lat: 35.6762,
    lon: 139.6503,
    summary: { tempMinF: 41, tempMaxF: 46, tempMinC: 5, tempMaxC: 8, peakWindMph: 9, peakWindDir: "N", peakPrecipPct: null, totalPrecipMm: 0, peakPrecipMm: 0, precipUnit: "mm", headline: "Clear Sky" },
    periods: [{ startTime: "2026-12-26T03:00:00Z", tempF: 41, tempC: 5, windMph: 9, windDir: "N", precipPct: null, precipMm: 0, shortForecast: "Clear Sky" }],
  };
  // Seed expired entry with Last-Modified
  store.set(kvKey, JSON.stringify({
    payload: cachedPayload,
    lastModified: "Sat, 26 Dec 2026 03:00:00 GMT",
    expiresAt: Date.now() - 60000,
  }));

  let seenIms = "";
  const r304 = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=35.6762&lon=139.6503"),
    env: { TLE_KV: mockKv },
    waitUntil: (p) => p,
    fetchImpl: async (url, opts) => {
      if (url.includes("api.weather.gov")) return new Response("not found", { status: 404 });
      seenIms = opts && opts.headers ? opts.headers["if-modified-since"] : "";
      return new Response(null, {
        status: 304,
        headers: { expires: new Date(Date.now() + 1800 * 1000).toUTCString() },
      });
    },
  });
  assert.equal(seenIms, "Sat, 26 Dec 2026 03:00:00 GMT");
  const j304 = await r304.json();
  assert.equal(j304.status, "ok");
  assert.equal(j304.provider, "metno");
  assert.equal(j304.source, "not-modified");

  // Expire again and simulate 429 throttle -> kv-stale
  store.set(kvKey, JSON.stringify({
    payload: cachedPayload,
    lastModified: "Sat, 26 Dec 2026 03:00:00 GMT",
    expiresAt: Date.now() - 60000,
  }));
  const r429 = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=35.6762&lon=139.6503"),
    env: { TLE_KV: mockKv },
    fetchImpl: async (url) => {
      if (url.includes("api.weather.gov")) return new Response("not found", { status: 404 });
      return new Response("throttled", { status: 429 });
    },
  });
  const j429 = await r429.json();
  assert.equal(j429.status, "ok");
  assert.equal(j429.source, "kv-stale");
});
