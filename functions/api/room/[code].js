/**
 * Ephemeral encrypted room relay (/api/room/:code).
 *
 * Multi-instance / Cloudflare Pages Functions architecture note:
 * Cloudflare Workers isolates do not share in-memory Maps across PoPs or
 * recycled isolates. This relay is intentionally best-effort and ephemeral
 * (15-minute TTL, ciphertext-only). Strong cross-isolate consistency would
 * require Cloudflare Durable Objects (paid Workers feature — deferred pending
 * owner approval). All in-isolate structures below are strictly bounded.
 */

export const LIMITS = {
  TTL_MS: 15 * 60 * 1000,
  MAX_ROOMS: 256,
  MAX_PACKETS_PER_ROOM: 40,
  MAX_BODY_BYTES: 12 * 1024,
  MAX_SALT_LEN: 64,
  MAX_IV_LEN: 64,
  MAX_CIPHER_LEN: 8000,
  RATE_WINDOW_MS: 60 * 1000,
  MAX_POSTS_PER_IP: 60,
  MAX_POSTS_PER_ROOM: 120,
  MAX_RATE_BUCKETS: 2048,
};

const ROOM_RE = /^[A-Za-z0-9_-]{4,24}$/;
const rooms = new Map();
const rateBuckets = new Map();

function json(body, status = 200, extraHeaders = {}) {
  return Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

function prune(now) {
  for (const [code, room] of rooms) {
    room.packets = room.packets.filter((row) => now - row.at < LIMITS.TTL_MS);
    if (!room.packets.length && now - room.at >= LIMITS.TTL_MS) {
      rooms.delete(code);
    }
  }
  for (const [key, bucket] of rateBuckets) {
    if (now - bucket.start >= LIMITS.RATE_WINDOW_MS) {
      rateBuckets.delete(key);
    }
  }
}

function checkRate(key, limit, now) {
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start >= LIMITS.RATE_WINDOW_MS) {
    if (rateBuckets.size >= LIMITS.MAX_RATE_BUCKETS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
    }
    bucket = { start: now, count: 0 };
  }
  bucket.count += 1;
  rateBuckets.set(key, bucket);
  if (bucket.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((LIMITS.RATE_WINDOW_MS - (now - bucket.start)) / 1000));
    return { allowed: false, retryAfter };
  }
  return { allowed: true, retryAfter: 0 };
}

function clientIp(request) {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf.trim().slice(0, 64);
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim().slice(0, 64);
  return "unknown";
}

export function _resetRoomState() {
  rooms.clear();
  rateBuckets.clear();
}

export function _roomCount() {
  return rooms.size;
}

export async function onRequest(context) {
  const request = context.request;
  const rawCode = String((context.params && context.params.code) || "");
  if (!ROOM_RE.test(rawCode)) {
    return json({ ok: false, error: "BAD ROOM" }, 400);
  }
  const now = typeof context._now === "number" ? context._now : Date.now();
  prune(now);

  if (request.method === "GET") {
    const room = rooms.get(rawCode);
    return json({
      ok: true,
      packets: room ? room.packets.map((row) => row.cipher) : [],
    });
  }

  if (request.method !== "POST") {
    return json({ ok: false, error: "METHOD" }, 405, { allow: "GET, POST" });
  }

  // Per-IP and per-room rate limiting
  const ipCheck = checkRate("ip:" + clientIp(request), LIMITS.MAX_POSTS_PER_IP, now);
  if (!ipCheck.allowed) {
    return json({ ok: false, error: "RATE LIMITED" }, 429, { "retry-after": String(ipCheck.retryAfter) });
  }
  const roomCheck = checkRate("room:" + rawCode, LIMITS.MAX_POSTS_PER_ROOM, now);
  if (!roomCheck.allowed) {
    return json({ ok: false, error: "RATE LIMITED" }, 429, { "retry-after": String(roomCheck.retryAfter) });
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return json({ ok: false, error: "JSON REQUIRED" }, 415);
  }

  const cl = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(cl) && cl > LIMITS.MAX_BODY_BYTES) {
    return json({ ok: false, error: "PAYLOAD TOO LARGE" }, 413);
  }

  let rawText = "";
  try {
    rawText = await request.text();
  } catch {
    return json({ ok: false, error: "BAD BODY" }, 400);
  }
  if (rawText.length > LIMITS.MAX_BODY_BYTES) {
    return json({ ok: false, error: "PAYLOAD TOO LARGE" }, 413);
  }

  let body = null;
  try {
    body = JSON.parse(rawText);
  } catch {
    return json({ ok: false, error: "BAD JSON" }, 400);
  }

  if (
    !body ||
    typeof body !== "object" ||
    typeof body.cipher !== "string" ||
    typeof body.iv !== "string" ||
    typeof body.salt !== "string" ||
    !body.cipher.length ||
    !body.iv.length ||
    !body.salt.length
  ) {
    return json({ ok: false, error: "CIPHER ONLY" }, 400);
  }

  if (
    body.salt.length > LIMITS.MAX_SALT_LEN ||
    body.iv.length > LIMITS.MAX_IV_LEN ||
    body.cipher.length > LIMITS.MAX_CIPHER_LEN
  ) {
    return json({ ok: false, error: "PAYLOAD TOO LARGE" }, 413);
  }

  let room = rooms.get(rawCode);
  if (!room) {
    if (rooms.size >= LIMITS.MAX_ROOMS) {
      const oldestCode = rooms.keys().next().value;
      if (oldestCode !== undefined) rooms.delete(oldestCode);
    }
    room = { at: now, packets: [] };
  } else {
    // Refresh insertion order for LRU eviction
    rooms.delete(rawCode);
    room.at = now;
  }

  room.packets.push({
    at: now,
    cipher: { salt: body.salt, iv: body.iv, cipher: body.cipher },
  });
  if (room.packets.length > LIMITS.MAX_PACKETS_PER_ROOM) {
    room.packets = room.packets.slice(-LIMITS.MAX_PACKETS_PER_ROOM);
  }
  rooms.set(rawCode, room);

  return json({ ok: true });
}
