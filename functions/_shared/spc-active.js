/* NOAA SPC active watches and mesoscale discussions from the official KMZ indexes. */
import SPC from "../../assets/exo-spc.js";

const WATCH_INDEX_URL = "https://www.spc.noaa.gov/products/watch/ActiveWW.kmz";
const MD_INDEX_URL = "https://www.spc.noaa.gov/products/md/ActiveMD.kmz";
const WATCH_COLORS = { TORNADO: "#f06860", SEVERE: "#e5a23c" };
const MD_COLOR = "#7eb6d4";
const TTL = 300;
const TIMEOUT_MS = 10000;
const MAX_DETAIL_LINKS = 20;
const UA = { accept: "application/vnd.google-earth.kmz, */*", "user-agent": "EXOpace/1.0 (+https://exopace.net)" };
const memory = new Map();
export function resetActiveSpcMemory() { memory.clear(); }


  function iso(ms) {
    var d = new Date(Number.isFinite(ms) ? ms : Date.now());
    return d.toISOString();
  }

  function round(n, d) {
    var f = Math.pow(10, d || 4);
    return Math.round(n * f) / f;
  }
  function ringsCentroid(rings) {
    var sumLon = 0, sumLat = 0, n = 0;
    for (var i = 0; i < rings.length; i++) {
      var r = rings[i];
      for (var j = 0; j < r.length; j++) {
        sumLon += r[j][0];
        sumLat += r[j][1];
        n++;
      }
    }
    if (!n) return { lat: null, lon: null };
    return { lat: round(sumLat / n, 4), lon: round(sumLon / n, 4) };
  }
  function decodeXmlEntities(s) {
    return String(s == null ? "" : s)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  function stripHtml(s) {
    return decodeXmlEntities(s)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s+/g, "\n")
      .trim();
  }

  function firstTag(xml, tag) {
    var re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/" + tag + ">", "i");
    var m = re.exec(xml || "");
    return m ? decodeXmlEntities(m[1]).trim() : "";
  }

  function sanitizeSpcUrl(rawUrl) {
    if (!rawUrl) return null;
    var s = decodeXmlEntities(rawUrl).trim();
    if (/^http:\/\//i.test(s)) s = "https://" + s.slice(7);
    try {
      var u = new URL(s);
      if (u.protocol !== "https:") return null;
      if (u.hostname !== "www.spc.noaa.gov" && u.hostname !== "spc.noaa.gov") return null;
      return u.toString();
    } catch (e) {
      return null;
    }
  }

  function parseActiveTill(name, nowMs) {
    var s = String(name || "");
    var m1 = /Active\s+Till\s+(\d{4})(\d{2})(\d{2})\/(\d{2})(\d{2})\s*UTC/i.exec(s);
    if (m1) {
      var t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]), Number(m1[4]), Number(m1[5]));
      return Number.isFinite(t1) ? t1 : null;
    }
    var m2 = /Active\s+Till\s+(\d{2})(\d{2})\s*UTC/i.exec(s);
    if (m2) {
      var base = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
      var cand = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), Number(m2[1]), Number(m2[2]));
      var ref = Number.isFinite(nowMs) ? nowMs : Date.now();
      if (cand < ref - 12 * 3600 * 1000) cand += 24 * 3600 * 1000;
      else if (cand > ref + 12 * 3600 * 1000) cand -= 24 * 3600 * 1000;
      return cand;
    }
    return null;
  }

  function parseIndexKml(kmlText, kind, nowMs) {
    var text = String(kmlText || "");
    var ref = Number.isFinite(nowMs) ? nowMs : Date.now();
    var links = [];
    var seen = {};
    var re = /<NetworkLink(?:\s[^>]*)?>([\s\S]*?)<\/NetworkLink>/gi;
    var m;
    while ((m = re.exec(text)) !== null) {
      var block = m[1];
      var name = firstTag(block, "name");
      var href = firstTag(block, "href");
      var url = sanitizeSpcUrl(href);
      if (!url || seen[url]) continue;
      var expMs = parseActiveTill(name, ref);
      if (expMs != null && expMs < ref) continue;
      seen[url] = 1;
      links.push({
        kind: kind,
        name: name || (kind === "watch" ? "SPC Watch" : "SPC Mesoscale Discussion"),
        url: url,
        expiresAt: expMs != null ? iso(expMs) : null,
      });
    }
    var docName = firstTag(text, "name");
    var note = /No Active/i.test(docName) ? docName : "";
    if (!note) {
      var noMatch = /No Active (?:Watches|MDs)[^<]*/i.exec(stripHtml(text));
      if (noMatch) note = noMatch[0].trim();
    }
    return { links: links, note: note };
  }

  function parseKmlCoordinates(coordText) {
    var tokens = String(coordText || "").trim().split(/\s+/);
    var pts = [];
    for (var i = 0; i < tokens.length; i++) {
      var parts = tokens[i].split(",");
      if (parts.length < 2) continue;
      var lon = Number(parts[0]);
      var lat = Number(parts[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      pts.push([round(lon, 4), round(lat, 4)]);
    }
    return pts.length >= 3 ? pts : null;
  }

  function parseDetailKml(kmlText, kind, meta) {
    var text = String(kmlText || "");
    var mInfo = meta || {};
    var pmRe = /<Placemark(?:\s[^>]*)?>([\s\S]*?)<\/Placemark>/gi;
    var rings = [];
    var pmName = "";
    var pmDesc = "";
    var styleUrl = "";
    var m;
    while ((m = pmRe.exec(text)) !== null) {
      var blk = m[1];
      var name = firstTag(blk, "name");
      if (/^NoArea$/i.test(name)) continue;
      if (!pmName && name) pmName = name;
      if (!pmDesc) {
        var d = firstTag(blk, "description");
        if (d) pmDesc = stripHtml(d);
      }
      if (!styleUrl) styleUrl = firstTag(blk, "styleUrl");
      var polyRe = /<Polygon(?:\s[^>]*)?>([\s\S]*?)<\/Polygon>/gi;
      var pm;
      while ((pm = polyRe.exec(blk)) !== null) {
        var outer = /<outerBoundaryIs(?:\s[^>]*)?>([\s\S]*?)<\/outerBoundaryIs>/i.exec(pm[1]);
        var coordBlock = outer ? firstTag(outer[1], "coordinates") : firstTag(pm[1], "coordinates");
        var ring = parseKmlCoordinates(coordBlock);
        if (ring) rings.push(ring);
      }
    }
    if (!rings.length) return null;

    var center = ringsCentroid(rings);
    var title = pmName || mInfo.name || (kind === "watch" ? "SPC Watch" : "SPC Mesoscale Discussion");
    var validMatch = /Valid\s+([0-9]{6}Z\s*-\s*[0-9]{6}Z)/i.exec(pmDesc) || /(\d{6}Z\s*-\s*\d{6}Z)/i.exec(title);
    var validText = validMatch ? validMatch[1].replace(/\s+/g, " ") : "";

    if (kind === "watch") {
      var numMatch = /(?:WW|Watch)\s*0*(\d+)/i.exec(title + " " + (mInfo.name || "") + " " + (mInfo.url || ""));
      var num = numMatch ? numMatch[1] : "";
      var isTor = /TORNADO|#TOR/i.test(title + " " + styleUrl + " " + (mInfo.name || ""));
      var watchType = isTor ? "TORNADO" : "SEVERE";
      return {
        id: "ww-" + (num || title.slice(0, 12).replace(/\W+/g, "")),
        kind: "watch",
        number: num,
        watchType: watchType,
        badge: isTor ? "TOR WATCH" : "SVR WATCH",
        title: title,
        validText: validText,
        expiresAt: mInfo.expiresAt || null,
        color: WATCH_COLORS[watchType],
        rings: rings,
        lat: center.lat,
        lon: center.lon,
        sourceUrl: num ? ("https://www.spc.noaa.gov/products/watch/ww" + String(num).padStart(4, "0") + ".html") : "https://www.spc.noaa.gov/products/watch/",
      };
    }

    var mdNumMatch = /MD\s*0*(\d+)/i.exec(title + " " + (mInfo.name || "") + " " + (mInfo.url || ""));
    var mdNum = mdNumMatch ? mdNumMatch[1] : "";
    var concMatch = /Concerning\.{2,}\s*([^\n]+)/i.exec(pmDesc);
    var concerning = concMatch ? concMatch[1].trim().slice(0, 120) : "";
    return {
      id: "md-" + (mdNum || title.slice(0, 12).replace(/\W+/g, "")),
      kind: "md",
      number: mdNum,
      badge: mdNum ? ("MD " + mdNum) : "MD",
      title: concerning ? ("MD " + (mdNum ? mdNum + " · " : "") + concerning) : title,
      concerning: concerning,
      validText: validText,
      expiresAt: mInfo.expiresAt || null,
      color: MD_COLOR,
      rings: rings,
      lat: center.lat,
      lon: center.lon,
      sourceUrl: mdNum ? ("https://www.spc.noaa.gov/products/md/md" + String(mdNum).padStart(4, "0") + ".html") : "https://www.spc.noaa.gov/products/md/",
    };
  }

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream unavailable");
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

/* Extract the first .kml text entry from a KMZ (ZIP) ArrayBuffer / Uint8Array.
   Reads via Central Directory so data-descriptor ZIPs (local compressedSize === 0) work reliably. */
export async function extractKmlFromKmz(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const td = new TextDecoder("utf-8");

  // Locate End of Central Directory.
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) return null;

  const cdEntries = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  for (let e = 0; e < cdEntries && offset + 46 <= bytes.length; e++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOff = view.getUint32(offset + 42, true);
    const name = td.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;

    if (!/\.kml$/i.test(name)) continue;
    if (localOff + 30 > bytes.length || view.getUint32(localOff, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(localOff + 26, true);
    const lExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > bytes.length) continue;
    const payload = bytes.subarray(dataStart, dataStart + compSize);
    if (method === 0) return td.decode(payload);
    if (method === 8) {
      const inflated = await inflateRaw(payload);
      return td.decode(inflated);
    }
  }
  return null;
}

async function fetchKmzText(url, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await (fetchImpl || fetch)(url, { headers: UA, signal: ctl.signal });
    if (!res || !res.ok) return null;
    const ab = await res.arrayBuffer();
    if (!ab || ab.byteLength < 22) return null;
    return await extractKmlFromKmz(ab);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}


function response(body, method) {
  const good = body.status === "active" || body.status === "quiet";
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      "cache-control": good ? "public, max-age=" + TTL : "no-store",
    },
  });
}

function activeOnly(body, now) {
  const items = (body.items || []).filter(it => !it.expire || Date.parse(it.expire) > now);
  const status = body.status === "active" && !items.length ? "quiet" : body.status;
  return Object.assign({}, body, { items, count: items.length, status });
}

export async function handleActiveSpc(context, kind, deps) {
  const method = context.request.method;
  const d = deps || {};
  const fetchFn = d.fetch || fetch;
  const cache = d.cache !== undefined ? d.cache : (typeof caches !== "undefined" && caches.default ? caches.default : null);
  const now = d.now ? d.now() : Date.now();
  const kv = context.env && context.env.TLE_KV ? context.env.TLE_KV : null;
  const product = kind === "watch" ? "watch" : "md";
  const kvKey = "spc:active:v1:" + product;
  const key = new Request("https://exopace.net/_cache/spc/v1/active/" + product);
  const defer = (fn) => {
    const p = Promise.resolve().then(fn).catch(() => {});
    if (context.waitUntil) { context.waitUntil(p); return Promise.resolve(); }
    return p;
  };

  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const saved = await hit.json();
        if (now - saved.fetched >= 0 && now - saved.fetched < TTL * 1000) return response(activeOnly(saved, now), method);
      }
    } catch { /* miss */ }
  }

  const index = await fetchKmzText(kind === "watch" ? WATCH_INDEX_URL : MD_INDEX_URL, fetchFn);
  const base = { ok: true, day: null, product, source: SPC.SOURCE, coverage: kind === "watch" ? "SPC active watches" : "SPC mesoscale discussions", fetched: now, stale: false, partial: false };
  if (index && /<kml(?:\s|>)/i.test(index)) {
    const parsed = parseIndexKml(index, kind, now);
    const links = parsed.links.filter(link => {
      const u = new URL(link.url);
      const allowed = kind === "watch" ? /^\/products\/watch\/WW\d+_SAW\.kmz$/i : /^\/products\/md\/MD\d+\.kmz$/i;
      return allowed.test(u.pathname) && !u.search && !u.port && !u.username && !u.password;
    });
    const selected = links.slice(0, MAX_DETAIL_LINKS);
    const items = await Promise.all(selected.map(async link => {
      const kml = await fetchKmzText(link.url, fetchFn);
      const detail = kml ? parseDetailKml(kml, kind, link) : null;
      const name = detail ? detail.title : link.name;
      return {
        id: "spc-" + (detail ? detail.id : kind + "-" + link.url.split("/").pop()),
        day: null,
        product,
        kind,
        label: detail ? detail.badge : (kind === "watch" ? "WATCH" : "MD"),
        name,
        color: detail ? detail.color : MD_COLOR,
        fill: detail ? detail.color : MD_COLOR,
        stroke: detail ? detail.color : MD_COLOR,
        expire: link.expiresAt,
        valid: null,
        validText: detail ? detail.validText : "",
        rings: detail ? detail.rings.map(r => {
          const a = r[0], b = r[r.length - 1];
          return a[0] === b[0] && a[1] === b[1] ? r : r.concat([[a[0], a[1]]]);
        }) : [],
        lat: detail ? detail.lat : null,
        lon: detail ? detail.lon : null,
        sourceUrl: detail ? detail.sourceUrl : (kind === "watch" ? "https://www.spc.noaa.gov/products/watch/" : "https://www.spc.noaa.gov/products/md/"),
        shapesUnavailable: !detail,
      };
    }));
    const partial = links.length > selected.length || items.some(it => it.shapesUnavailable);
    const body = Object.assign(base, {
      status: partial ? "partial" : items.length ? "active" : "quiet",
      partial,
      count: items.length,
      total: links.length,
      items,
    });
    if (!partial) {
      memory.set(product, body);
      if (cache) await defer(() => cache.put(key, response(body, "GET")));
      if (kv) await defer(() => kv.put(kvKey, JSON.stringify(body), { expirationTtl: 21600 }));
    } else {
      return response(body, method);
    }
    return response(body, method);
  }

  let saved = memory.get(product) || null;
  if (kv) {
    try {
      const other = await kv.get(kvKey, "json");
      if (other && Array.isArray(other.items) && (!saved || other.fetched > saved.fetched)) saved = other;
    } catch { /* ignore */ }
  }
  if (saved && Array.isArray(saved.items) && now - saved.fetched <= 6 * 3600 * 1000) {
    return response(activeOnly(Object.assign({}, saved, { status: "stale", stale: true, error: "NOAA Storm Prediction Center did not answer" }), now), method);
  }
  return response(Object.assign(base, {
    ok: false, status: "unavailable", count: 0, items: [], error: "NOAA Storm Prediction Center did not answer",
  }), method);
}
