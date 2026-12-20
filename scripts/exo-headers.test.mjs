import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const headersText = readFileSync(new URL("../_headers", import.meta.url), "utf8");

function parseHeaders(text) {
  const blocks = new Map();
  let cur = null;
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (!line || line.trim().startsWith("#")) continue;
    if (!line.startsWith(" ") && !line.startsWith("\t")) {
      cur = line.trim();
      if (!blocks.has(cur)) blocks.set(cur, []);
    } else if (cur) {
      blocks.get(cur).push(line.trim());
    }
  }
  return blocks;
}

const blocks = parseHeaders(headersText);

test("/* sets HSTS, XCTO, Referrer-Policy, COOP, Permissions-Policy, CSP, and CSP-Report-Only", () => {
  const globalHdrs = blocks.get("/*") || [];
  const get = (name) => globalHdrs.find((h) => h.toLowerCase().startsWith(name.toLowerCase() + ":"));
  assert.match(get("Strict-Transport-Security") || "", /max-age=31536000/);
  assert.match(get("X-Content-Type-Options") || "", /nosniff/);
  assert.match(get("Referrer-Policy") || "", /strict-origin-when-cross-origin/);
  assert.match(get("Cross-Origin-Opener-Policy") || "", /same-origin-allow-popups/);
  assert.ok(get("Permissions-Policy"), "Permissions-Policy present");
  assert.match(get("Content-Security-Policy") || "", /frame-ancestors 'self'/);

  const cspRo = get("Content-Security-Policy-Report-Only") || "";
  for (const dir of [
    "default-src",
    "script-src",
    "style-src",
    "img-src",
    "connect-src",
    "frame-src",
    "worker-src",
    "object-src",
    "base-uri",
    "frame-ancestors",
  ]) {
    assert.ok(cspRo.includes(dir), `CSP-Report-Only missing ${dir}`);
  }
});

test("HTML and authentication routes strip wildcard Access-Control-Allow-Origin", () => {
  for (const route of ["/", "/index.html", "/signin/*", "/mission/", "/radio/", "/mesh/", "/maps/", "/cameras/", "/sentinel/", "/system/"]) {
    const hdrs = blocks.get(route) || [];
    assert.ok(hdrs.includes("! Access-Control-Allow-Origin"), `${route} should strip wildcard ACAO`);
  }
});

import { onRequest as stripHtmlWildcardCors } from "../functions/_middleware.js";

test("middleware strips wildcard Access-Control-Allow-Origin on HTML responses only", async () => {
  const htmlRes = await stripHtmlWildcardCors({
    next: async () => new Response("<html></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "access-control-allow-origin": "*" },
    }),
  });
  assert.equal(htmlRes.headers.get("access-control-allow-origin"), null);

  const jsonRes = await stripHtmlWildcardCors({
    next: async () => new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    }),
  });
  assert.equal(jsonRes.headers.get("access-control-allow-origin"), "*");
});
