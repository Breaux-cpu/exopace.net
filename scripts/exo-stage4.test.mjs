import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { proxyToCams } from "../functions/_shared/cams-proxy.js";

test("D-07: Mission and Sentinel wire aria-describedby and title for disabled controls", () => {
  const mission = readFileSync(new URL("../mission/index.html", import.meta.url), "utf8");
  const rfUi = readFileSync(new URL("../sentinel/rf/ui.js", import.meta.url), "utf8");
  assert.ok(mission.includes('id="exo-hint-needs-lock"'));
  assert.ok(mission.includes('id="exo-hint-needs-rf"'));
  assert.ok(mission.includes('setAttribute("aria-describedby", "exo-hint-needs-lock")'));
  assert.ok(rfUi.includes("function explainDisabled("));
  assert.ok(rfUi.includes('setAttribute("aria-describedby"'));
});

test("D-08: Radio includes .exo-cmdbtn and current exo-cmd.js?v=4", () => {
  const radio = readFileSync(new URL("../radio/index.html", import.meta.url), "utf8");
  assert.ok(radio.includes('class="exo-cmdbtn"'));
  assert.ok(radio.includes("exo-cmd.js?v=4"));
});

test("D-10: _redirects permanently redirects /cams and /cams/ to /cameras/", () => {
  const redir = readFileSync(new URL("../_redirects", import.meta.url), "utf8");
  assert.match(redir, /^\/cams\s+\/cameras\/\s+301/m);
  assert.match(redir, /^\/cams\/\s+\/cameras\/\s+301/m);
});

test("D-11: shared proxy handles CORS preflight, auth forwarding, and 502 offline fallback", async () => {
  const pre = await proxyToCams({
    request: new Request("https://exopace.net/api/cams/health", {
      method: "OPTIONS",
      headers: { origin: "https://exopace.net" },
    }),
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "https://exopace.net");

  const disallowed = await proxyToCams({
    request: new Request("https://exopace.net/api/cams/health", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    }),
  });
  assert.equal(disallowed.headers.get("access-control-allow-origin"), null);

  let seenUrl = "", seenAuth = "";
  const ok = await proxyToCams(
    {
      request: new Request("https://exopace.net/api/sentinel/ping?x=1", {
        method: "GET",
        headers: { origin: "https://exopace.net", authorization: "Bearer test-tok" },
      }),
    },
    async (url, init) => {
      seenUrl = url;
      seenAuth = init.headers.get("authorization");
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
  );
  assert.equal(ok.status, 200);
  assert.equal(seenUrl, "https://cams.exopace.net/api/sentinel/ping?x=1");
  assert.equal(seenAuth, "Bearer test-tok");
  assert.equal(ok.headers.get("cache-control"), "private, no-store");

  const down = await proxyToCams(
    { request: new Request("https://exopace.net/api/cams/health") },
    async () => { throw new Error("ECONNREFUSED"); }
  );
  assert.equal(down.status, 502);
  const body = await down.json();
  assert.equal(body.error, "OFFLINE");
});
