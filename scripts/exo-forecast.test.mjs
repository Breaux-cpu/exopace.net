import test from "node:test";
import assert from "node:assert/strict";
import forecast from "../assets/exo-forecast.js";
import { onRequest } from "../functions/api/forecast.js";

test("parseWindSpeedMph handles single values, ranges, and decimals", () => {
  assert.equal(forecast.parseWindSpeedMph("5 mph"), 5);
  assert.equal(forecast.parseWindSpeedMph("10 to 15 mph"), 15);
  assert.equal(forecast.parseWindSpeedMph("12.5 mph"), 12.5);
  assert.equal(forecast.parseWindSpeedMph("calm"), null);
  assert.equal(forecast.parseWindSpeedMph(null), null);
});

test("extractPeriods caps at 12 periods and summarize12h computes tactical summary", () => {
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
  assert.equal(periods[3].windMph, 18);

  const summary = forecast.summarize12h(periods);
  assert.equal(summary.tempMinF, 50);
  assert.equal(summary.tempMaxF, 61);
  assert.equal(summary.peakWindMph, 18);
  assert.equal(summary.peakWindDir, "SSE");
  assert.equal(summary.peakPrecipPct, 35);
  assert.equal(summary.headline, "Mostly Clear → Partly Sunny");
});

test("/api/forecast handles US 2-hop, London 404, offshore null/500, and invalid params", async () => {
  // 1. US 2-hop success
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
            probabilityOfPrecipitation: { value: 0 },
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
  assert.equal(jUs.location, "Houston, TX");
  assert.equal(jUs.summary.peakWindMph, 10);

  // 2. London 404 -> HTTP 200 unsupported
  const rLon = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=51.5074&lon=-0.1278"),
    fetchImpl: async () => new Response(JSON.stringify({ status: 404 }), { status: 404 }),
  });
  assert.equal(rLon.status, 200);
  const jLon = await rLon.json();
  assert.equal(jLon.status, "unsupported");
  assert.match(jLon.note, /US & territories only/);

  // 3. Offshore 200 with null forecastHourly -> HTTP 200 unsupported
  const rOffNull = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=25.0&lon=-90.0"),
    fetchImpl: async () => new Response(JSON.stringify({ properties: { forecastHourly: null } }), { status: 200 }),
  });
  assert.equal(rOffNull.status, 200);
  assert.equal((await rOffNull.json()).status, "unsupported");

  // 4. Offshore 500 -> HTTP 200 unsupported
  const rOff500 = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=27.8&lon=-94.0"),
    fetchImpl: async () => new Response("error", { status: 500 }),
  });
  assert.equal(rOff500.status, 200);
  assert.equal((await rOff500.json()).status, "unsupported");

  // 5. Invalid params -> 400
  const rBad = await onRequest({
    request: new Request("https://exopace.net/api/forecast?lat=999&lon=0"),
  });
  assert.equal(rBad.status, 400);
});
