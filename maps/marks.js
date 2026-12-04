/* Saved points, lines, and areas, kept in this browser's IndexedDB. Nothing leaves the device. */
(function (root) {
  var DB = "exopace-maps";
  var STORE = "marks";
  var MAX = 500;
  var memory = null;

  function ok(lon, lat) {
    return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  }

  function cleanCoords(c, depth) {
    if (!Array.isArray(c)) return null;
    if (depth === 0) {
      if (!ok(Number(c[0]), Number(c[1]))) return null;
      var p = [Number(c[0]), Number(c[1])];
      if (Number.isFinite(Number(c[2])) && c.length > 2) p.push(Number(c[2]));
      return p;
    }
    var out = c.map(function (x) { return cleanCoords(x, depth - 1); }).filter(Boolean);
    return out;
  }

  var DEPTH = { Point: 0, LineString: 1, Polygon: 2, MultiLineString: 2, MultiPolygon: 3, MultiPoint: 1 };

  /* One saved item: { id, name, kind: point|line|area, geometry, created }. Returns null when it is not usable. */
  function make(name, geometry, now) {
    if (!geometry || !Object.prototype.hasOwnProperty.call(DEPTH, geometry.type)) return null;
    var coords = cleanCoords(geometry.coordinates, DEPTH[geometry.type]);
    if (!coords) return null;
    if (geometry.type === "LineString" && coords.length < 2) return null;
    if (geometry.type === "Polygon") {
      coords = coords.filter(function (r) { return r.length >= 4; });
      if (!coords.length) return null;
    }
    if ((geometry.type === "MultiPoint" || geometry.type === "MultiLineString" || geometry.type === "MultiPolygon") && !coords.length) return null;
    var kind = /Point/.test(geometry.type) ? "point" : /Polygon/.test(geometry.type) ? "area" : "line";
    var t = now || Date.now();
    return {
      id: "m" + t.toString(36) + Math.random().toString(36).slice(2, 7),
      name: String(name || "").trim().slice(0, 80) || (kind === "point" ? "Point" : kind === "area" ? "Area" : "Line"),
      kind: kind,
      geometry: { type: geometry.type, coordinates: coords },
      created: t,
    };
  }

  function closeRing(points) {
    var ring = points.map(function (p) { return [p[0], p[1]]; });
    if (ring.length < 3) return null;
    var a = ring[0];
    var b = ring[ring.length - 1];
    if (a[0] !== b[0] || a[1] !== b[1]) ring.push([a[0], a[1]]);
    return ring.length >= 4 ? ring : null;
  }

  /* Area of a lon/lat ring on a sphere, square meters (the spherical-excess sum used by Turf and Leaflet.draw). */
  function ringArea(ring) {
    var r = 6378137;
    var total = 0;
    for (var i = 0; i < ring.length - 1; i++) {
      var p1 = ring[i];
      var p2 = ring[i + 1];
      total += (p2[0] - p1[0]) * Math.PI / 180 * (2 + Math.sin(p1[1] * Math.PI / 180) + Math.sin(p2[1] * Math.PI / 180));
    }
    return Math.abs(total * r * r / 2);
  }

  function polygonArea(coords) {
    if (!coords || !coords.length) return 0;
    var a = ringArea(coords[0]);
    for (var i = 1; i < coords.length; i++) a -= ringArea(coords[i]);
    return Math.max(0, a);
  }

  function featureOf(item) {
    return { type: "Feature", properties: { id: item.id, name: item.name, kind: item.kind === "line" ? "track" : item.kind }, geometry: item.geometry };
  }

  function collection(items) {
    return { type: "FeatureCollection", features: (items || []).map(featureOf) };
  }

  function open() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === "undefined") { reject(new Error("no indexedDB")); return; }
      var req = indexedDB.open(DB, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error("indexedDB")); };
      req.onblocked = function () { reject(new Error("blocked")); };
    });
  }

  function tx(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode);
        var out = fn(t.objectStore(STORE));
        t.oncomplete = function () { db.close(); resolve(out && out.result !== undefined ? out.result : out); };
        t.onerror = function () { db.close(); reject(t.error || new Error("tx")); };
        t.onabort = function () { db.close(); reject(t.error || new Error("abort")); };
      });
    });
  }

  /* Falls back to memory when storage is blocked, and says so through `persistent`. */
  var api = {
    persistent: true,
    all: function () {
      if (memory) return Promise.resolve(memory.slice());
      return tx("readonly", function (s) { return s.getAll(); }).then(function (rows) {
        return (rows || []).sort(function (a, b) { return a.created - b.created; });
      }, function () {
        api.persistent = false;
        memory = memory || [];
        return memory.slice();
      });
    },
    add: function (items) {
      var list = (Array.isArray(items) ? items : [items]).filter(Boolean);
      return api.all().then(function (have) {
        if (have.length + list.length > MAX) throw new Error("limit");
        if (memory) { memory = memory.concat(list); return list.length; }
        return tx("readwrite", function (s) { list.forEach(function (it) { s.put(it); }); return list.length; });
      });
    },
    remove: function (id) {
      if (memory) { memory = memory.filter(function (it) { return it.id !== id; }); return Promise.resolve(); }
      return tx("readwrite", function (s) { s.delete(id); });
    },
    clear: function () {
      if (memory) { memory = []; return Promise.resolve(); }
      return tx("readwrite", function (s) { s.clear(); });
    },
    make: make,
    closeRing: closeRing,
    polygonArea: polygonArea,
    collection: collection,
    MAX: MAX,
  };

  root.EXO = root.EXO || {};
  root.EXO.marks = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
