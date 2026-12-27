/* Client-side JPEG/TIFF EXIF reader for the Investigate panel.
   The file never leaves the browser: no upload, no fetch of the bytes.
   Reads IFD0, the Exif IFD, and the GPS IFD (endian-aware), plus an XMP
   GPS fallback when the EXIF GPS IFD is absent.
   Works in the browser (window.EXO_IMAGE) and in Node tests (module.exports). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_IMAGE = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  var ORIENT = {
    1: "horizontal",
    2: "mirror horizontal",
    3: "rotate 180",
    4: "mirror vertical",
    5: "mirror horizontal, rotate 270 CW",
    6: "rotate 90 CW",
    7: "mirror horizontal, rotate 90 CW",
    8: "rotate 270 CW",
  };

  function u8(input) {
    if (!input) return null;
    if (input instanceof Uint8Array) return input;
    if (typeof ArrayBuffer !== "undefined" && input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView && ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (Array.isArray(input)) return Uint8Array.from(input);
    return null;
  }
  function u16(b, p, le) {
    if (p < 0 || p + 2 > b.length) return null;
    return le ? b[p] | (b[p + 1] << 8) : (b[p] << 8) | b[p + 1];
  }
  function u32(b, p, le) {
    if (p < 0 || p + 4 > b.length) return null;
    return le
      ? (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0
      : ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
  }
  function ascii(b, p, n) {
    var s = "";
    var end = Math.min(b.length, p + n);
    for (var i = p; i < end; i++) {
      var c = b[i];
      if (c === 0) break;
      if (c >= 32 && c <= 126) s += String.fromCharCode(c);
    }
    return s.trim();
  }
  function latin1(b, p, n) {
    var s = "";
    var end = Math.min(b.length, p + n);
    for (var i = p; i < end; i++) s += String.fromCharCode(b[i]);
    return s;
  }
  function cleanStr(v) {
    if (v == null) return "";
    if (Array.isArray(v)) return asciiFromList(v);
    return String(v).replace(/\u0000/g, "").trim();
  }
  function asciiFromList(list) {
    var s = "";
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c === 0) break;
      if (c >= 32 && c <= 126) s += String.fromCharCode(c);
    }
    return s.trim();
  }
  function num(v) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (Array.isArray(v) && v.length === 1 && typeof v[0] === "number") return v[0];
    return null;
  }

  function readIfd(b, base, off, le) {
    var count = u16(b, off, le);
    if (count == null || count > 256) return null;
    var map = {};
    for (var i = 0; i < count; i++) {
      var p = off + 2 + i * 12;
      var tag = u16(b, p, le);
      var type = u16(b, p + 2, le);
      var n = u32(b, p + 4, le);
      if (tag == null || type == null || n == null) continue;
      var sz = TYPE_SIZE[type];
      if (!sz || n > 4096) continue;
      var bytes = sz * n;
      var dataAt = bytes <= 4 ? p + 8 : base + (u32(b, p + 8, le) || 0);
      if (dataAt < 0 || dataAt + Math.min(bytes, 8) > b.length) continue;
      map[tag] = decode(b, type, n, dataAt, le);
    }
    return map;
  }

  function decode(b, type, n, at, le) {
    if (type === 2) return ascii(b, at, n);
    if (type === 1 || type === 7) {
      var bytes = [];
      for (var i = 0; i < n && at + i < b.length; i++) bytes.push(b[at + i]);
      return n === 1 ? bytes[0] : bytes;
    }
    if (type === 3) {
      var shorts = [];
      for (var s = 0; s < n; s++) {
        var sv = u16(b, at + s * 2, le);
        if (sv == null) break;
        shorts.push(sv);
      }
      return n === 1 ? shorts[0] : shorts;
    }
    if (type === 4 || type === 9) {
      var longs = [];
      for (var L = 0; L < n; L++) {
        var lv = u32(b, at + L * 4, le);
        if (lv == null) break;
        longs.push(type === 9 && lv > 0x7fffffff ? lv - 0x100000000 : lv);
      }
      return n === 1 ? longs[0] : longs;
    }
    if (type === 5 || type === 10) {
      var out = [];
      for (var r = 0; r < n; r++) {
        var a = u32(b, at + r * 8, le);
        var c = u32(b, at + r * 8 + 4, le);
        if (a == null || c == null || c === 0) continue;
        if (type === 10) {
          if (a > 0x7fffffff) a -= 0x100000000;
          if (c > 0x7fffffff) c -= 0x100000000;
        }
        out.push(a / c);
      }
      return n === 1 ? (out.length ? out[0] : null) : out;
    }
    return null;
  }

  function dms(v) {
    var parts = Array.isArray(v) ? v : typeof v === "number" ? [v] : [];
    if (!parts.length) return null;
    var d = Number(parts[0]) || 0;
    var m = Number(parts[1]) || 0;
    var s = Number(parts[2]) || 0;
    if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
    return d + m / 60 + s / 3600;
  }
  function round6(n) { return Math.round(n * 1e6) / 1e6; }

  function gpsFromIfd(gps) {
    if (!gps) return null;
    var lat = dms(gps[2]);
    var lon = dms(gps[4]);
    if (lat == null || lon == null) return null;
    var latRef = cleanStr(gps[1]).toUpperCase();
    var lonRef = cleanStr(gps[3]).toUpperCase();
    if (latRef === "S") lat = -lat;
    if (lonRef === "W") lon = -lon;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    var alt = num(gps[6]);
    if (alt == null && Array.isArray(gps[6])) alt = num(gps[6][0]);
    var altRef = num(gps[5]);
    if (alt != null && altRef === 1) alt = -Math.abs(alt);
    var dir = num(gps[17]);
    var when = gpsWhen(gps);
    return {
      lat: round6(lat),
      lon: round6(lon),
      latRef: latRef || null,
      lonRef: lonRef || null,
      alt: alt == null ? null : Math.round(alt * 10) / 10,
      altRef: altRef === 1 ? "below" : alt == null ? null : "above",
      direction: dir == null ? null : Math.round(dir * 10) / 10,
      directionRef: cleanStr(gps[16]) || null,
      utc: when,
    };
  }

  function gpsWhen(gps) {
    var date = cleanStr(gps[29]);
    var time = gps[7];
    if (!date || !Array.isArray(time) || time.length < 3) return null;
    var m = /^(\d{4}):(\d{2}):(\d{2})$/.exec(date);
    if (!m) return null;
    var hh = Math.floor(Number(time[0]) || 0);
    var mm = Math.floor(Number(time[1]) || 0);
    var ss = Math.floor(Number(time[2]) || 0);
    if (hh > 23 || mm > 59 || ss > 60) return null;
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return m[1] + "-" + m[2] + "-" + m[3] + "T" + p(hh) + ":" + p(mm) + ":" + p(ss) + "Z";
  }

  function localWhen(text, sub) {
    var m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(cleanStr(text));
    if (!m) return null;
    var frac = "";
    var s = cleanStr(sub);
    if (/^\d{1,6}$/.test(s)) frac = "." + s;
    return m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":" + m[6] + frac;
  }

  function fromTiff(b, base) {
    if (base < 0 || base + 8 > b.length) return { ok: false, error: "TIFF header is cut off" };
    var endian = ascii(b, base, 2);
    if (endian !== "II" && endian !== "MM") return { ok: false, error: "TIFF byte order is not II or MM" };
    var le = endian === "II";
    if (u16(b, base + 2, le) !== 42) return { ok: false, error: "TIFF magic is not 42" };
    var ifdOff = u32(b, base + 4, le);
    if (ifdOff == null) return { ok: false, error: "TIFF IFD offset is missing" };
    var ifd0 = readIfd(b, base, base + ifdOff, le);
    if (!ifd0) return { ok: false, error: "TIFF IFD0 could not be read" };
    var exif = null;
    if (typeof ifd0[0x8769] === "number") exif = readIfd(b, base, base + ifd0[0x8769], le);
    var gps = null;
    if (typeof ifd0[0x8825] === "number") gps = readIfd(b, base, base + ifd0[0x8825], le);
    var orient = num(ifd0[0x0112]);
    var takenLocal = localWhen(exif && exif[0x9003], exif && exif[0x9291])
      || localWhen(exif && exif[0x9004], exif && exif[0x9292])
      || localWhen(ifd0[0x0132], null);
    return {
      ok: true,
      endian: endian,
      make: cleanStr(ifd0[0x010f]) || null,
      model: cleanStr(ifd0[0x0110]) || null,
      orientation: orient,
      orientationLabel: ORIENT[orient] || null,
      takenAtLocal: takenLocal,
      fNumber: exif ? num(exif[0x829d]) : null,
      focalLength: exif ? num(exif[0x920a]) : null,
      iso: exif ? num(exif[0x8827]) : null,
      lens: exif ? (cleanStr(exif[0xa434]) || null) : null,
      gps: gpsFromIfd(gps),
    };
  }

  function xmpGps(text) {
    if (!text) return null;
    function grab(name) {
      var re = new RegExp("GPS" + name + "[^0-9+\\-]{0,40}([+\\-]?\\d+(?:\\.\\d+)?)(?:\\s*[, ]\\s*(\\d+(?:\\.\\d+)?))?(?:\\s*[, ]\\s*(\\d+(?:\\.\\d+)?))?\\s*([NnSsEeWw])?");
      var m = re.exec(text);
      if (!m) return null;
      var d = Number(m[1]);
      var min = m[2] != null ? Number(m[2]) : 0;
      var sec = m[3] != null ? Number(m[3]) : 0;
      if (!Number.isFinite(d)) return null;
      var deg = m[2] == null ? d : Math.abs(d) + min / 60 + sec / 3600;
      if (d < 0) deg = -Math.abs(deg);
      return { deg: deg, ref: (m[4] || "").toUpperCase() };
    }
    var lat = grab("Latitude");
    var lon = grab("Longitude");
    if (!lat || !lon) return null;
    if (lat.ref === "S" && lat.deg > 0) lat.deg = -lat.deg;
    if (lon.ref === "W" && lon.deg > 0) lon.deg = -lon.deg;
    if (Math.abs(lat.deg) > 90 || Math.abs(lon.deg) > 180) return null;
    return { lat: round6(lat.deg), lon: round6(lon.deg), latRef: lat.ref || null, lonRef: lon.ref || null, alt: null, altRef: null, direction: null, directionRef: null, utc: null, from: "xmp" };
  }

  function parseJpeg(b) {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return { ok: false, error: "not a JPEG" };
    var exif = null;
    var xmp = null;
    var i = 2;
    while (i + 4 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      var marker = b[i + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
      var len = u16(b, i + 2, false);
      if (len == null || len < 2 || i + 2 + len > b.length) break;
      if (marker === 0xe1) {
        var start = i + 4;
        var head = ascii(b, start, 6);
        if (head.indexOf("Exif") === 0) {
          var tiffAt = start + 6;
          var got = fromTiff(b, tiffAt);
          if (got.ok) exif = got;
        } else {
          var slice = latin1(b, start, Math.min(len - 2, 200000));
          if (slice.indexOf("GPSLatitude") !== -1) xmp = slice;
        }
      }
      i += 2 + len;
    }
    if (!exif && !xmp) return { ok: true, format: "jpeg", byteLength: b.length, gps: null, warnings: ["No EXIF GPS in this JPEG."] };
    var rec = exif || { ok: true, make: null, model: null, orientation: null, orientationLabel: null, takenAtLocal: null, fNumber: null, focalLength: null, iso: null, lens: null, gps: null };
    if (!rec.gps && xmp) rec.gps = xmpGps(xmp);
    rec.ok = true;
    rec.format = "jpeg";
    rec.byteLength = b.length;
    rec.warnings = rec.gps ? [] : ["No GPS in the EXIF or XMP of this JPEG."];
    return rec;
  }

  function parse(input) {
    var b = u8(input);
    if (!b || b.length < 4) return { ok: false, error: "File is empty.", gps: null };
    if (b[0] === 0xff && b[1] === 0xd8) return parseJpeg(b);
    if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) {
      var tiff = fromTiff(b, 0);
      if (!tiff.ok) return tiff;
      tiff.format = "tiff";
      tiff.byteLength = b.length;
      tiff.warnings = tiff.gps ? [] : ["No GPS IFD in this TIFF."];
      return tiff;
    }
    return { ok: false, error: "Only JPEG and TIFF are read on this device. The file was not uploaded.", gps: null };
  }

  function summary(rec) {
    if (!rec || rec.ok === false) return (rec && rec.error) || "Could not read that file.";
    var bits = [];
    if (rec.make || rec.model) bits.push([rec.make, rec.model].filter(Boolean).join(" "));
    if (rec.takenAtLocal) bits.push("camera time " + rec.takenAtLocal);
    if (rec.gps && rec.gps.utc) bits.push("GPS time " + rec.gps.utc);
    if (rec.gps) bits.push(rec.gps.lat.toFixed(5) + ", " + rec.gps.lon.toFixed(5) + (rec.gps.alt != null ? " · " + rec.gps.alt + " m" : ""));
    else bits.push("no GPS");
    if (rec.lens) bits.push(rec.lens);
    return bits.join(" · ");
  }

  return { parse: parse, summary: summary, ORIENT: ORIENT };
});
