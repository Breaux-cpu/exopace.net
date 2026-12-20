import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { onRequest, LIMITS, _resetRoomState, _roomCount } from "../functions/api/room/[code].js";

const ctx = { crypto: globalThis.crypto, TextEncoder: TextEncoder, TextDecoder: TextDecoder, btoa: btoa, atob: atob };
ctx.globalThis = ctx;
ctx.window = ctx;
vm.runInNewContext(readFileSync(new URL("../assets/exo-room.js", import.meta.url), "utf8"), ctx);

test("aes-gcm round trip keeps the coordinate", async function () {
  const packet = await ctx.EXO.room.encrypt("field-key", { lat: 35.34, lon: -89.9, kind: "way" });
  assert.equal(typeof packet.cipher, "string");
  assert.equal(JSON.stringify(packet).includes("35.34"), false);
  const plain = await ctx.EXO.room.decrypt("field-key", packet);
  assert.equal(plain.lat, 35.34);
});

test("the wrong passphrase fails closed", async function () {
  const packet = await ctx.EXO.room.encrypt("field-key", { lat: 1, lon: 2 });
  await assert.rejects(function () { return ctx.EXO.room.decrypt("other-key", packet); });
});

function makeReq(method, body, { ip = "198.51.100.1", contentType = "application/json" } = {}) {
  const headers = new Headers();
  if (ip) headers.set("cf-connecting-ip", ip);
  if (contentType) headers.set("content-type", contentType);
  return new Request("https://exopace.net/api/room/TEST1234", {
    method,
    headers,
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
}

test("room relay rejects invalid room codes, bad methods, non-JSON, and oversized payloads", async () => {
  _resetRoomState();
  const badCode = await onRequest({ request: makeReq("GET"), params: { code: "bad/code!" } });
  assert.equal(badCode.status, 400);

  const tooLongCode = await onRequest({ request: makeReq("GET"), params: { code: "A".repeat(30) } });
  assert.equal(tooLongCode.status, 400);

  const badMethod = await onRequest({ request: makeReq("DELETE"), params: { code: "ROOM1" } });
  assert.equal(badMethod.status, 405);

  const nonJson = await onRequest({ request: makeReq("POST", "hello", { contentType: "text/plain" }), params: { code: "ROOM1" } });
  assert.equal(nonJson.status, 415);

  const bigBody = await onRequest({
    request: makeReq("POST", { salt: "s", iv: "i", cipher: "x".repeat(LIMITS.MAX_BODY_BYTES + 10) }),
    params: { code: "ROOM1" },
  });
  assert.equal(bigBody.status, 413);

  const bigCipher = await onRequest({
    request: makeReq("POST", { salt: "s", iv: "i", cipher: "x".repeat(LIMITS.MAX_CIPHER_LEN + 1) }),
    params: { code: "ROOM1" },
  });
  assert.equal(bigCipher.status, 413);

  const missingFields = await onRequest({ request: makeReq("POST", { cipher: "abc" }), params: { code: "ROOM1" } });
  assert.equal(missingFields.status, 400);
});

test("room relay stores bounded packets, expires after TTL, bounds total rooms, and rate limits", async () => {
  _resetRoomState();
  const t0 = 1_700_000_000_000;

  const pRes = await onRequest({
    request: makeReq("POST", { salt: "s1", iv: "i1", cipher: "c1" }),
    params: { code: "ALPHA1" },
    _now: t0,
  });
  assert.equal(pRes.status, 200);

  const gRes = await onRequest({ request: makeReq("GET"), params: { code: "ALPHA1" }, _now: t0 + 1000 });
  const gJson = await gRes.json();
  assert.equal(gJson.ok, true);
  assert.equal(gJson.packets.length, 1);
  assert.equal(gJson.packets[0].cipher, "c1");

  // TTL expiration
  const expired = await onRequest({
    request: makeReq("GET"),
    params: { code: "ALPHA1" },
    _now: t0 + LIMITS.TTL_MS + 1,
  });
  const expJson = await expired.json();
  assert.equal(expJson.packets.length, 0);

  // Bounded room count (MAX_ROOMS)
  _resetRoomState();
  for (let i = 0; i < LIMITS.MAX_ROOMS + 10; i++) {
    const r = await onRequest({
      request: makeReq("POST", { salt: "s", iv: "i", cipher: "c" }, { ip: "198.51.100." + (i % 250) }),
      params: { code: "ROOM_" + String(i).padStart(4, "0") },
      _now: t0,
    });
    assert.equal(r.status, 200);
  }
  assert.equal(_roomCount(), LIMITS.MAX_ROOMS);

  // Per-IP rate limiting -> 429 + Retry-After
  _resetRoomState();
  let got429 = false;
  for (let i = 0; i <= LIMITS.MAX_POSTS_PER_IP + 2; i++) {
    const r = await onRequest({
      request: makeReq("POST", { salt: "s", iv: "i", cipher: "c" }, { ip: "203.0.113.9" }),
      params: { code: "RATE1" },
      _now: t0,
    });
    if (r.status === 429) {
      got429 = true;
      assert.ok(Number(r.headers.get("retry-after")) >= 1);
      break;
    }
  }
  assert.equal(got429, true, "expected 429 rate limit response");
});
