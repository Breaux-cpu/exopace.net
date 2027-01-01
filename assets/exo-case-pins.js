/* Case pins for image GPS and operator notes.
   Stored only in the browser. Social rows never receive an invented location:
   geometry is null unless the operator explicitly drops the current map view.
   That pin is marked subjectLocated false.
   Works in the browser (window.EXO_CASE) and in Node tests (module.exports). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof localStorage !== "undefined") {
    try { root.EXO_CASE = api.create(localStorage); } catch (e) { root.EXO_CASE = api.create(api.memoryStore()); }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var KEY = "exopace.case.v1";
  var MAX = 100;

  function memoryStore() {
    var box = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(box, k) ? box[k] : null; },
      setItem: function (k, v) { box[k] = String(v); },
    };
  }
  function finite(n) { return typeof n === "number" && Number.isFinite(n); }
  function point(lat, lon) {
    if (!finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
  }

  function create(storage) {
    function load() {
      try {
        var raw = storage.getItem(KEY);
        var list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : [];
      } catch (e) { return []; }
    }
    function save(list) {
      storage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
    }
    function add(pin) {
      var row = {
        id: pin && pin.id ? String(pin.id).slice(0, 80) : "pin-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36),
        kind: pin && pin.kind === "social" ? "social" : pin && pin.kind === "view" ? "view" : "image",
        title: pin && pin.title ? String(pin.title).slice(0, 160) : "",
        at: new Date().toISOString(),
        lat: pin && pin.kind !== "social" && finite(pin.lat) ? pin.lat : null,
        lon: pin && pin.kind !== "social" && finite(pin.lon) ? pin.lon : null,
        props: pin && pin.props && typeof pin.props === "object" ? pin.props : {},
      };
      var list = load();
      list.push(row);
      save(list);
      return row;
    }
    function list() { return load(); }
    function remove(id) {
      var list = load().filter(function (row) { return row.id !== id; });
      save(list);
      return list;
    }
    function count() { return load().length; }
    function toGeoJSON() {
      return {
        type: "FeatureCollection",
        name: "EXOpace case",
        features: load().map(function (row) {
          var coords = row.kind === "social" ? null : point(row.lat, row.lon);
          var props = Object.assign({}, row.props, {
            id: row.id,
            kind: row.kind,
            title: row.title,
            pinnedAt: row.at,
            subjectLocated: row.kind === "image" && !!coords,
          });
          if (row.kind !== "image") {
            props.subjectLocated = false;
            props.note = props.note || "Not a location for a person. A point, when present, is the operator map view.";
          }
          return {
            type: "Feature",
            id: row.id,
            geometry: coords ? { type: "Point", coordinates: coords } : null,
            properties: props,
          };
        }),
      };
    }
    function toSitrep() {
      var rows = load();
      if (!rows.length) return "NO OBSERVATIONS";
      return rows.map(function (row) {
        var where = (row.kind === "image" || row.kind === "view") && finite(row.lat) && finite(row.lon)
          ? row.lat.toFixed(5) + " " + row.lon.toFixed(5)
          : "NO POINT";
        if (row.kind === "view" && where !== "NO POINT") where += " (map view, not a location for a person)";
        return "SITREP\nDTG: " + row.at + "\nKIND: " + row.kind + "\nWHERE: " + where + "\nOBS: " + (row.title || "");
      }).join("\n\n");
    }
    return { add: add, list: list, remove: remove, count: count, toGeoJSON: toGeoJSON, toSitrep: toSitrep };
  }

  return { KEY: KEY, create: create, memoryStore: memoryStore };
});
