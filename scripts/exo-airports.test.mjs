import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import airports from "../assets/exo-airports.js";
import { onRequest } from "../functions/api/airport-events.js";

const SAMPLE_JSON = [
  {
    airportId: "HNL",
    airportLongName: "Honolulu International",
    latitude: "21.3325",
    longitude: "-157.9196",
    groundStop: null,
    groundDelay: null,
    airportClosure: null,
    freeForm: {
      simpleText: "!HNL 11/428 HNL AD AP CLSD TO F-35 VTOL 2611261248-2712291800",
      text: "TO F-35 VTOL",
      notamNumber: 428,
      endTime: "2027-12-29T18:00:00Z",
    },
    arrivalDelay: null,
    departureDelay: null,
    airportConfig: null,
    deicing: null,
  },
  {
    airportId: "BUF",
    airportLongName: "Buffalo Niagara International",
    latitude: "42.9397",
    longitude: "-78.7296",
    groundStop: null,
    groundDelay: null,
    airportClosure: null,
    freeForm: null,
    arrivalDelay: null,
    departureDelay: null,
    airportConfig: null,
    deicing: { expTime: "2026-12-26T07:59:59Z" },
  },
  {
    airportId: "EWR",
    airportLongName: "Newark Liberty International",
    latitude: "40.6895",
    longitude: "-74.1745",
    groundStop: { impactingCondition: "LOW CEILINGS", endTime: "2026-12-26T06:00:00Z" },
    groundDelay: { avgDelay: 45, impactingCondition: "WIND" },
    airportClosure: null,
    freeForm: null,
    arrivalDelay: null,
    departureDelay: null,
    airportConfig: { arrivalRate: 32 },
    deicing: null,
  },
];

const SAMPLE_XML = `<AIRPORT_STATUS_INFORMATION><Delay_type><Name>Airport Closures</Name><Airport_Closure_List>
<Airport><ARPT>HNL</ARPT><Reason>!HNL 11/427 HNL AD AP CLSD TO V-22 VTOL 2611261248-2712291800</Reason><Start>Nov 26</Start><Reopen>Dec 29</Reopen></Airport>
<Airport><ARPT>HNL</ARPT><Reason>!HNL 11/428 HNL AD AP CLSD TO F-35 VTOL 2611261248-2712291800</Reason><Start>Nov 26</Start><Reopen>Dec 29</Reopen></Airport>
</Airport_Closure_List></Delay_type></AIRPORT_STATUS_INFORMATION>`;

test("classifyNotam labels freeForm CLSD TO honestly as RESTRICTION and never bare CLOSED", () => {
  const c1 = airports.classifyNotam("!HNL 11/428 HNL AD AP CLSD TO F-35 VTOL 2611261248-2712291800");
  assert.equal(c1.kind, "RESTRICTION");
  assert.equal(c1.badge, "RESTR");
  assert.equal(c1.label, "RESTRICTION: closed to F-35 VTOL");

  const c2 = airports.classifyNotam("!XYZ 01/001 XYZ AD AP CLSD 2612260000-2612261200");
  assert.equal(c2.kind, "CLOSURE_NOTAM");
  assert.equal(c2.label, "CLOSURE (see NOTAM)");
});

test("parseAirportEvents parses ground stops, GDPs, restrictions, deicing, and merges extra XML NOTAMs without duplicates", () => {
  const events = airports.parseAirportEvents(SAMPLE_JSON, SAMPLE_XML);
  // EWR GS + EWR GDP + HNL F-35 (JSON) + HNL V-22 (XML) + BUF DEICE = 5
  assert.equal(events.length, 5);
  assert.equal(events[0].kind, "GROUND_STOP");
  assert.equal(events[0].airportId, "EWR");
  assert.equal(events[1].kind, "GROUND_DELAY");
  const hnlEvents = events.filter((e) => e.airportId === "HNL");
  assert.equal(hnlEvents.length, 2);
  assert.ok(hnlEvents.some((e) => e.label.includes("F-35 VTOL")));
  assert.ok(hnlEvents.some((e) => e.label.includes("V-22 VTOL")));
  // XML-merged HNL event inherits lat/lon from JSON airport metadata
  assert.equal(hnlEvents[1].lat, 21.3325);
  assert.equal(hnlEvents[1].lon, -157.9196);
});

test("describe handles urgent, quiet, and unavailable states", () => {
  const events = airports.parseAirportEvents(SAMPLE_JSON, SAMPLE_XML);
  const dUrgent = airports.describe({ status: "ok", events });
  assert.equal(dUrgent.level, "urgent");
  assert.equal(dUrgent.pill, "NAS STOP 1");

  const dQuiet = airports.describe({ status: "ok", events: [] });
  assert.equal(dQuiet.level, "quiet");
  assert.equal(dQuiet.pill, "NAS 0");

  const dUnavail = airports.describe(null);
  assert.equal(dUnavail.level, "unavailable");
  assert.equal(dUnavail.pill, "NAS —");
});

test("/api/airport-events proxies FAA NAS JSON+XML, handles XML failure, and supports KV stale fallback", async () => {
  const store = new Map();
  const mockKv = {
    async get(k) { return store.has(k) ? JSON.parse(store.get(k)) : null; },
    async put(k, v) { store.set(k, v); },
  };

  const r1 = await onRequest({
    request: new Request("https://exopace.net/api/airport-events"),
    env: { TLE_KV: mockKv },
    waitUntil: (p) => p,
    fetchImpl: async (url) => {
      if (url.includes("airport-events")) return new Response(JSON.stringify(SAMPLE_JSON), { status: 200 });
      return new Response(SAMPLE_XML, { status: 200 });
    },
  });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.status, "ok");
  assert.equal(j1.events.length, 5);
  assert.equal(j1.counts.stops, 1);
  assert.equal(j1.counts.restrictions, 2);

  // Upstream failure -> kv-stale
  const rStale = await onRequest({
    request: new Request("https://exopace.net/api/airport-events"),
    env: { TLE_KV: mockKv },
    fetchImpl: async () => new Response("fail", { status: 503 }),
  });
  const jStale = await rStale.json();
  assert.equal(jStale.status, "ok");
  assert.equal(jStale.source, "kv-stale");

  // HEAD request
  const rHead = await onRequest({
    request: new Request("https://exopace.net/api/airport-events", { method: "HEAD" }),
    env: { TLE_KV: mockKv },
    fetchImpl: async () => new Response("fail", { status: 503 }),
  });
  assert.equal(rHead.status, 200);
  assert.equal(await rHead.text(), "");
});

test("sw.js and mission/index.html wire Wave 12 (exopace-moc-v179)", () => {
  const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /exopace-moc-v179/);
  assert.match(sw, /\/api\/airport-events/);
  assert.match(sw, /\/api\/hydro/);
  assert.match(sw, /\/api\/forecast/);

  const html = fs.readFileSync(new URL("../mission/index.html", import.meta.url), "utf8");
  assert.match(html, /id="exo-nas"/);
  assert.match(html, /id="exo-nas-panel"/);
  assert.match(html, /\/assets\/exo-airports\.js/);
  assert.match(html, /\/assets\/exo-airports-ui\.js/);
});
