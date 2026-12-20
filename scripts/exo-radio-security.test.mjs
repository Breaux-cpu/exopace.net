import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const radioHtml = readFileSync(new URL("../radio/index.html", import.meta.url), "utf8");

test("Radio esc() neutralizes HTML and attribute XSS payloads", () => {
  const m = radioHtml.match(/^const esc=(.+);$/m);
  assert.ok(m, "esc() helper exists in radio/index.html");
  const esc = vm.runInNewContext("(" + m[1] + ")");
  const payload = `<img src=x onerror="alert('xss')">&`;
  const out = esc(payload);
  assert.equal(out.includes("<"), false);
  assert.equal(out.includes(">"), false);
  assert.equal(out.includes('"'), false);
  assert.equal(out.includes("'"), false);
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
});

test("Radio innerHTML sinks escape s.host, s.agent, t.name, a.ssid, x.name, and d.error", () => {
  assert.equal(/\$\{s\.host\}/.test(radioHtml), false, "s.host must be escaped");
  assert.equal(/\$\{s\.agent\}/.test(radioHtml), false, "s.agent must be escaped");
  assert.equal(/\$\{t\.name\}/.test(radioHtml), false, "t.name must be escaped");
  assert.equal(/\$\{a\.ssid/.test(radioHtml), false, "a.ssid must be escaped");
  assert.equal(/\$\{x\.name/.test(radioHtml), false, "x.name must be escaped");
  assert.equal(/\+d\.error\+/.test(radioHtml), false, "d.error must be escaped");
  assert.match(radioHtml, /\$\{esc\(s\.host\)\}/);
  assert.match(radioHtml, /\$\{esc\(s\.agent\)\}/);
  assert.match(radioHtml, /\$\{esc\(t\.name\)\}/);
});

test("Radio camera token is never placed in URL query strings and uses Authorization Bearer + sessionStorage", () => {
  assert.equal(radioHtml.includes("&cam="), false, "no &cam= token in query string");
  assert.equal(radioHtml.includes("?cam="), false, "no ?cam= token in query string");
  assert.ok(radioHtml.includes("Authorization:'Bearer '+camTok"), "uses Authorization Bearer header");
  assert.ok(radioHtml.includes("sessionStorage.getItem('sdrctok')"), "uses sessionStorage");
  assert.ok(radioHtml.includes("localStorage.removeItem('sdrctok')"), "clears legacy localStorage key");
});
