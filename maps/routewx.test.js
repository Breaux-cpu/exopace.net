const assert = require("assert");
const wx = require("./routewx.js");

assert.strictEqual(wx.windMph("10 mph"), 10);
assert.strictEqual(wx.windMph("5 to 15 mph"), 15);
assert.strictEqual(wx.windMph(""), null);

const now = Date.parse("2026-12-13T19:00:00Z");
const hour = (h, t, wind, pop, words) => ({
  startTime: new Date(now + h * 3600e3).toISOString(),
  endTime: new Date(now + (h + 1) * 3600e3).toISOString(),
  temperature: t, temperatureUnit: "F", windSpeed: wind,
  probabilityOfPrecipitation: { unitCode: "wmoUnit:percent", value: pop }, shortForecast: words,
});
const periods = [hour(-2, 10, "40 mph", 99, "Old"), hour(0, 30, "5 mph", 0, "Sunny"), hour(1, 34, "5 to 20 mph", 40, "Snow"), hour(2, 28, "10 mph", null, "Cloudy")];
const s = wx.summarize(periods, 12, now);
assert.strictEqual(s.hours, 3, "periods that already ended are dropped");
assert.strictEqual(s.lo, 28);
assert.strictEqual(s.hi, 34);
assert.strictEqual(s.wind, 20);
assert.strictEqual(s.pop, 40);
assert.strictEqual(s.words, "Sunny");
assert.strictEqual(wx.summarize([], 12, now), null);
assert.strictEqual(wx.format(s, "imperial"), "28°F to 34°F · wind up to 20 mph · rain or snow chance up to 40% · first hour sunny");
assert.strictEqual(wx.format(s, "metric"), "-2°C to 1°C · wind up to 32 km/h · rain or snow chance up to 40% · first hour sunny");

(async () => {
  const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  let asked = 0;
  const outside = await wx.forecastAt(51.5, -0.12, async () => { asked += 1; return res(404, {}); }, now);
  assert.strictEqual(outside.kind, "outside");
  assert.strictEqual(asked, 0, "London is not sent to NWS");
  assert.ok(wx.covered(61.2, -149.9) && wx.covered(21.3, -157.8) && wx.covered(18.4, -66.1), "Alaska, Hawaii, Puerto Rico covered");
  const edge = await wx.forecastAt(45.5, -73.6, async () => res(404, {}), now);
  assert.strictEqual(edge.kind, "outside", "a 404 inside the box (Montreal) still reads as outside");
  const down = await wx.forecastAt(40, -105, async () => res(503, {}), now);
  assert.deepStrictEqual(down, { kind: "down", status: 503 });
  const calls = [];
  const ok = await wx.forecastAt(40.3772, -105.5217, async (url) => {
    calls.push(url);
    if (url.includes("/points/")) return res(200, { properties: { forecastHourly: "https://api.weather.gov/gridpoints/BOU/1,2/forecast/hourly", relativeLocation: { properties: { city: "Estes Park", state: "CO" } } } });
    return res(200, { properties: { updateTime: "2026-12-13T18:30:00+00:00", periods } });
  }, now);
  assert.strictEqual(calls[0], "https://api.weather.gov/points/40.3772,-105.5217");
  assert.strictEqual(ok.kind, "ok");
  assert.strictEqual(ok.place, "Estes Park, CO");
  assert.strictEqual(ok.updated, "2026-12-13T18:30:00+00:00");
  assert.ok(ok.link.startsWith("https://forecast.weather.gov/MapClick.php?lat=40.3772&lon=-105.5217"));
})();
