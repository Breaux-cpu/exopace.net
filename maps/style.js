/* Military paper style on OpenFreeMap vector tiles, plus imagery and hillshade. */
(function (root) {
  var GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
  var PLANET = "https://tiles.openfreemap.org/planet";

  function build() {
    return {
      version: 8,
      glyphs: GLYPHS,
      sources: {
        openmaptiles: { type: "vector", url: PLANET },
        imagery: {
          type: "raster",
          tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
          tileSize: 256,
          maxzoom: 19,
          attribution: "Esri, Maxar, Earthstar Geographics",
        },
        usgs: {
          type: "raster",
          tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryTopo/MapServer/tile/{z}/{y}/{x}"],
          tileSize: 256,
          maxzoom: 16,
          attribution: "USGS",
        },
        "hill-esri": {
          type: "raster",
          tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}"],
          tileSize: 256,
          maxzoom: 16,
          attribution: "Esri, USGS, NOAA",
        },
        "hill-local": {
          type: "raster",
          tiles: ["hill://{z}/{x}/{y}"],
          tileSize: 256,
          maxzoom: 15,
        },
        "slope-local": {
          type: "raster",
          tiles: ["slope://{z}/{x}/{y}"],
          tileSize: 256,
          minzoom: 12,
          maxzoom: 15,
          attribution: "Slope from USGS 3DEP 10 m (AWS Terrain Tiles)",
        },
        "naip-a": { type: "raster", tiles: ["https://imagery.geoplatform.gov/iipp/rest/services/NAIP/NAIP2022_CONUS/ImageServer/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpgpng&bandIds=0,1,2&f=image"], tileSize: 256, minzoom: 11, maxzoom: 18, attribution: "USDA NAIP via USFS GTAC / GeoPlatform" },
        "naip-b": { type: "raster", tiles: ["https://imagery.geoplatform.gov/iipp/rest/services/NAIP/NAIP2019_CONUS/ImageServer/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpgpng&bandIds=0,1,2&f=image"], tileSize: 256, minzoom: 11, maxzoom: 18, attribution: "USDA NAIP via USFS GTAC / GeoPlatform" },
        mvum: {
          type: "raster",
          tiles: ["https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_01/MapServer/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&dpi=96&format=png32&transparent=true&layers=show:1,2&f=image"],
          tileSize: 256,
          minzoom: 10,
          maxzoom: 17,
          attribution: "USDA Forest Service MVUM",
        },
        dep: {
          type: "raster",
          tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}"],
          tileSize: 256,
          maxzoom: 16,
          attribution: "USGS 3DEP shaded relief",
        },
        infra: {
          type: "vector",
          tiles: ["https://openinframap.org/tiles/{z}/{x}/{y}.pbf"],
          maxzoom: 17,
          attribution: "OpenStreetMap contributors, OpenInfraMap",
        },
        flood: { type: "geojson", data: empty() },
        pad: { type: "geojson", data: empty(), attribution: "USGS PAD-US" },
        firehist: { type: "geojson", data: empty(), attribution: "NIFC" },
        fire: { type: "geojson", data: empty(), attribution: "NIFC WFIGS" },
        ham: { type: "geojson", data: empty() },
        leaf: { type: "geojson", data: empty() },
        contours: {
          type: "raster",
          tiles: ["contour://{z}/{x}/{y}"],
          tileSize: 256,
          maxzoom: 15,
        },
        grid: { type: "geojson", data: empty() },
        graticule: { type: "geojson", data: empty() },
        sheets: { type: "geojson", data: empty() },
        measure: { type: "geojson", data: empty() },
        routecams: { type: "geojson", data: empty() },
        imported: { type: "geojson", data: empty() },
        "profile-cursor": { type: "geojson", data: empty() },
        saved: { type: "geojson", data: empty() },
      },
      layers: [
        { id: "background", type: "background", paint: { "background-color": "#e6dcc6" } },
        { id: "imagery", type: "raster", source: "imagery", layout: { visibility: "none" } },
        { id: "usgs", type: "raster", source: "usgs", layout: { visibility: "none" } },
        { id: "hill-esri", type: "raster", source: "hill-esri", paint: { "raster-opacity": 0.45 } },
        { id: "hill-local", type: "raster", source: "hill-local", layout: { visibility: "none" }, paint: { "raster-opacity": 0.9 } },
        { id: "dep", type: "raster", source: "dep", layout: { visibility: "none" }, paint: { "raster-opacity": 0.55 } },
        { id: "slope", type: "raster", source: "slope-local", minzoom: 12, layout: { visibility: "none" }, paint: { "raster-opacity": 0.5, "raster-resampling": "nearest" } },
        wood("land-wood", "wood", "#b7c7a4", 0.55),
        {
          id: "leaf-fill", type: "fill", source: "leaf", layout: { visibility: "none" },
          paint: {
            "fill-color": ["case",
              ["==", ["get", "leaf"], "needleleaved"], "#1d4a36",
              ["==", ["get", "leaf"], "broadleaved"], "#8ea84e",
              ["==", ["get", "leaf"], "mixed"], "#3e6b48",
              ["==", ["get", "cycle"], "evergreen"], "#1d4a36",
              ["==", ["get", "cycle"], "deciduous"], "#c4b15a",
              ["==", ["get", "cycle"], "mixed"], "#3e6b48",
              "#8d8d8d"],
            "fill-opacity": 0.55,
          },
        },
        wood("land-grass", "grass", "#d5e0c2", 0.45),
        wood("land-wetland", "wetland", "#c5d5c8", 0.5),
        { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water", paint: { "fill-color": "#b7d0e2" } },
        {
          id: "flood-fill", type: "fill", source: "flood", layout: { visibility: "none" },
          paint: {
            "fill-color": ["match", ["get", "zone"],
              "AE", "#2f6f8f", "A", "#2f6f8f", "AH", "#3d87a8", "AO", "#3d87a8",
              "VE", "#1d4e6e", "V", "#1d4e6e", "X", "#9eb4c4", "#6f93a8"],
            "fill-opacity": 0.38,
          },
        },
        {
          id: "pad-fill", type: "fill", source: "pad", layout: { visibility: "none" },
          paint: {
            "fill-color": ["match", ["get", "mtype"],
              "FED", "#c9a227", "STAT", "#4f7fb0", "LOC", "#5f9e63", "TRIB", "#a0522d",
              "DIST", "#7d98a3", "JNT", "#8a8f4a", "PVT", "#9a9a9a", "NGO", "#9a9a9a", "#bdbdbd"],
            "fill-opacity": 0.26,
          },
        },
        {
          id: "pad-line", type: "line", source: "pad", layout: { visibility: "none" },
          paint: {
            "line-color": ["match", ["get", "mtype"],
              "FED", "#7a6114", "STAT", "#2c4f73", "LOC", "#35623a", "TRIB", "#5e2f19", "#5b5b5b"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 14, 1.4],
            "line-opacity": 0.8,
          },
        },
        {
          id: "firehist-fill", type: "fill", source: "firehist", layout: { visibility: "none" },
          paint: {
            "fill-color": ["step", ["get", "age"], "#d9541e", 6, "#b7791f", 16, "#8a7f72"],
            "fill-opacity": 0.22,
          },
        },
        {
          id: "firehist-line", type: "line", source: "firehist", layout: { visibility: "none" },
          paint: {
            "line-color": ["step", ["get", "age"], "#a33a12", 6, "#7d5414", 16, "#5c544b"],
            "line-width": 1, "line-dasharray": [3, 2],
          },
        },
        {
          id: "fire-fill", type: "fill", source: "fire", layout: { visibility: "none" },
          paint: { "fill-color": ["case", ["==", ["get", "active"], 1], "#ff3b1f", "#ff9f1c"], "fill-opacity": 0.3 },
        },
        {
          id: "fire-line", type: "line", source: "fire", layout: { visibility: "none" },
          paint: { "line-color": ["case", ["==", ["get", "active"], 1], "#c41e0a", "#c26a00"], "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.8, 13, 2] },
        },
        {
          id: "waterway", type: "line", source: "openmaptiles", "source-layer": "waterway",
          paint: { "line-color": "#6aa4c4", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.4, 16, 3] },
        },
        road("road-motorway-case", ["motorway"], "#6e2c22", 1.6, 5),
        road("road-major-case", ["trunk", "primary", "secondary", "tertiary"], "#8a7044", 1.3, 7),
        road("road-minor-case", ["minor", "service", "track"], "#9a9284", 1.15, 12),
        road("road-motorway", ["motorway"], "#d2563a", 1, 5),
        road("road-major", ["trunk", "primary", "secondary", "tertiary"], "#e6d7a8", 1, 7),
        road("road-minor", ["minor", "service", "track"], "#f7f3ea", 1, 12),
        {
          id: "road-path", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 13,
          filter: ["match", ["get", "class"], ["path", "pedestrian"], true, false],
          paint: { "line-color": "#6b5344", "line-dasharray": [1.2, 0.8], "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.6, 18, 2] },
        },
        {
          id: "rail", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 9,
          filter: ["==", ["get", "class"], "rail"],
          paint: { "line-color": "#3a3a3a", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 16, 1.4] },
        },
        {
          id: "power-line", type: "line", source: "infra", "source-layer": "power_line", minzoom: 4,
          layout: { visibility: "none", "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#c45c26", "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.6, 14, 2.2] },
        },
        {
          id: "power-sub", type: "fill", source: "infra", "source-layer": "power_substation", minzoom: 8,
          layout: { visibility: "none" },
          paint: { "fill-color": "#c45c26", "fill-opacity": 0.35 },
        },
        {
          id: "pipeline", type: "line", source: "infra", "source-layer": "petroleum_pipeline", minzoom: 6,
          layout: { visibility: "none", "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#6b3fa0", "line-width": 1.3, "line-dasharray": [1.4, 0.8] },
        },
        {
          id: "rail-hatch", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 12,
          filter: ["==", ["get", "class"], "rail"],
          paint: { "line-color": "#3a3a3a", "line-dasharray": [0.3, 2], "line-width": ["interpolate", ["linear"], ["zoom"], 12, 2, 16, 6] },
        },
        {
          id: "runway", type: "line", source: "openmaptiles", "source-layer": "aeroway", minzoom: 11,
          filter: ["==", ["get", "class"], "runway"],
          paint: { "line-color": "#5c5852", "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2, 16, 10] },
        },
        {
          id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 13,
          paint: { "fill-color": "#ddd4c6", "fill-outline-color": "#8a8174" },
        },
        {
          id: "land-use", type: "fill", source: "openmaptiles", "source-layer": "landuse", minzoom: 8,
          filter: ["match", ["get", "class"], ["park", "cemetery", "military", "quarry"], true, false],
          paint: {
            "fill-color": ["match", ["get", "class"], "park", "#b7c9a2", "cemetery", "#cfc6b8", "military", "#d2c4b0", "quarry", "#c8bba8", "#d5e0c2"],
            "fill-opacity": 0.45,
          },
        },
        { id: "naip-a", type: "raster", source: "naip-a", minzoom: 11, layout: { visibility: "none" }, paint: { "raster-opacity": 1, "raster-fade-duration": 0 } },
        { id: "naip-b", type: "raster", source: "naip-b", minzoom: 11, layout: { visibility: "none" }, paint: { "raster-opacity": 0.5, "raster-fade-duration": 0 } },
        { id: "contours", type: "raster", source: "contours", paint: { "raster-opacity": 0.95 } },
        { id: "mvum", type: "raster", source: "mvum", minzoom: 10, layout: { visibility: "none" }, paint: { "raster-opacity": 1 } },
        {
          id: "sheets-fill", type: "fill", source: "sheets",
          paint: {
            "fill-color": ["case", ["==", ["get", "active"], 1], "#c2410c", "#0f766e"],
            "fill-opacity": 0.12,
          },
        },
        {
          id: "sheets-line", type: "line", source: "sheets",
          paint: {
            "line-color": ["case", ["==", ["get", "active"], 1], "#9a3412", "#115e59"],
            "line-width": ["case", ["==", ["get", "active"], 1], 2.5, 1.5],
          },
        },
        {
          id: "sheets-label", type: "symbol", source: "sheets", minzoom: 8,
          filter: ["all", ["==", ["get", "active"], 1], ["!=", ["get", "name"], ""]],
          layout: {
            "text-field": ["get", "name"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 13,
            "text-max-width": 14,
          },
          paint: { "text-color": "#14202a", "text-halo-color": "#f4efe4", "text-halo-width": 1.4 },
        },
        {
          id: "saved-fill", type: "fill", source: "saved",
          filter: ["==", ["get", "kind"], "area"],
          paint: { "fill-color": "#d97706", "fill-opacity": 0.14 },
        },
        {
          id: "saved-case", type: "line", source: "saved",
          filter: ["!=", ["get", "kind"], "point"],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#14202a", "line-width": 5, "line-opacity": 0.7 },
        },
        {
          id: "saved-line", type: "line", source: "saved",
          filter: ["!=", ["get", "kind"], "point"],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#f59e0b", "line-width": 2.6 },
        },
        {
          id: "saved-point", type: "circle", source: "saved",
          filter: ["==", ["get", "kind"], "point"],
          paint: { "circle-radius": 6, "circle-color": "#d97706", "circle-stroke-color": "#f7f3ea", "circle-stroke-width": 2 },
        },
        {
          id: "saved-label", type: "symbol", source: "saved", minzoom: 11,
          filter: ["==", ["get", "kind"], "point"],
          layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-offset": [0, 0.95], "text-anchor": "top", "text-max-width": 12 },
          paint: { "text-color": "#14202a", "text-halo-color": "#f4efe4", "text-halo-width": 1.2 },
        },
        {
          id: "imported-fill", type: "fill", source: "imported",
          filter: ["==", ["get", "kind"], "area"],
          paint: { "fill-color": "#0e7490", "fill-opacity": 0.14 },
        },
        {
          id: "imported-case", type: "line", source: "imported",
          filter: ["!=", ["get", "kind"], "point"],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#f7f3ea", "line-width": 5, "line-opacity": 0.85 },
        },
        {
          id: "imported-line", type: "line", source: "imported",
          filter: ["!=", ["get", "kind"], "point"],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": "#0e7490", "line-width": 2.6 },
        },
        {
          id: "imported-point", type: "circle", source: "imported",
          filter: ["==", ["get", "kind"], "point"],
          paint: { "circle-radius": 5.5, "circle-color": "#ffb000", "circle-stroke-color": "#03060b", "circle-stroke-width": 1.5 },
        },
        {
          id: "imported-label", type: "symbol", source: "imported", minzoom: 11,
          filter: ["all", ["==", ["get", "kind"], "point"], ["!=", ["get", "name"], ""]],
          layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-offset": [0, 0.9], "text-anchor": "top", "text-max-width": 12 },
          paint: { "text-color": "#14202a", "text-halo-color": "#f4efe4", "text-halo-width": 1.2 },
        },
        {
          id: "measure-line", type: "line", source: "measure",
          paint: { "line-color": "#9a3412", "line-width": 2.5 },
        },
        {
          id: "routecams", type: "circle", source: "routecams",
          paint: {
            "circle-radius": 6,
            "circle-color": "#0e7490",
            "circle-stroke-color": "#f4efe4",
            "circle-stroke-width": 2,
          },
        },
        {
          id: "measure-point", type: "circle", source: "measure",
          filter: ["==", ["geometry-type"], "Point"],
          paint: {
            "circle-radius": 5,
            "circle-color": "#ffe08a",
            "circle-stroke-color": "#14202a",
            "circle-stroke-width": 1.5,
          },
        },
        {
          id: "profile-cursor", type: "circle", source: "profile-cursor",
          paint: { "circle-radius": 7, "circle-color": "#7ee0ff", "circle-stroke-color": "#03060b", "circle-stroke-width": 2 },
        },
        {
          id: "grid-line", type: "line", source: "grid",
          paint: { "line-color": "#1f2933", "line-opacity": 0.55, "line-width": ["case", ["==", ["get", "major"], 1], 1.1, 0.6] },
        },
        {
          id: "graticule-line", type: "line", source: "graticule",
          paint: { "line-color": "#1d4e89", "line-opacity": 0.45, "line-width": 0.8 },
        },
        label("place-major", "place", ["city", "town"], 4, 15),
        label("place-minor", "place", ["village", "hamlet", "suburb"], 10, 12),
        {
          id: "road-label", type: "symbol", source: "openmaptiles", "source-layer": "transportation", minzoom: 12,
          filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary"], true, false],
          layout: {
            "symbol-placement": "line",
            "text-field": ["coalesce", ["get", "name_en"], ["get", "name"], ""],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
          },
          paint: { "text-color": "#1c1914", "text-halo-color": "#f4efe4", "text-halo-width": 1.2 },
        },
        {
          id: "water-label", type: "symbol", source: "openmaptiles", "source-layer": "water_name", minzoom: 8,
          layout: {
            "text-field": ["coalesce", ["get", "name_en"], ["get", "name"], ""],
            "text-font": ["Noto Sans Italic"],
            "text-size": 12,
          },
          paint: { "text-color": "#1e4d6b", "text-halo-color": "#e7f2f8", "text-halo-width": 1 },
        },
        {
          id: "peak-label", type: "symbol", source: "openmaptiles", "source-layer": "mountain_peak", minzoom: 11,
          layout: {
            "text-field": ["concat", ["coalesce", ["get", "name_en"], ["get", "name"], ""], " ", ["case", ["has", "ele"], ["to-string", ["round", ["get", "ele"]]], ""]],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
          },
          paint: { "text-color": "#3f2a1c", "text-halo-color": "#f4efe4", "text-halo-width": 1 },
        },
        {
          id: "ham-point", type: "circle", source: "ham", layout: { visibility: "none" },
          paint: { "circle-radius": 5, "circle-color": "#ffe08a", "circle-stroke-width": 1, "circle-stroke-color": "#14202a" },
        },
        {
          id: "ham-label", type: "symbol", source: "ham", layout: {
            visibility: "none",
            "text-field": ["get", "label"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
            "text-offset": [0, 0.9],
            "text-anchor": "top",
          },
          paint: { "text-color": "#1c1914", "text-halo-color": "#ffe08a", "text-halo-width": 1 },
        },
      ],
    };
  }

  function empty() {
    return { type: "FeatureCollection", features: [] };
  }

  function wood(id, klass, color, opacity) {
    return {
      id: id, type: "fill", source: "openmaptiles", "source-layer": "landcover",
      filter: ["==", ["get", "class"], klass],
      paint: { "fill-color": color, "fill-opacity": opacity },
    };
  }

  function road(id, classes, color, width, minzoom) {
    return {
      id: id, type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: minzoom,
      filter: ["match", ["get", "class"], classes, true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": color,
        "line-width": ["interpolate", ["exponential", 1.2], ["zoom"], minzoom, 0.4 * width, 16, 7 * width],
      },
    };
  }

  function label(id, layer, classes, minzoom, size) {
    return {
      id: id, type: "symbol", source: "openmaptiles", "source-layer": layer, minzoom: minzoom,
      filter: ["match", ["get", "class"], classes, true, false],
      layout: {
        "text-field": ["coalesce", ["get", "name_en"], ["get", "name"], ""],
        "text-font": ["Noto Sans Regular"],
        "text-size": size,
      },
      paint: { "text-color": "#1c1914", "text-halo-color": "#f4efe4", "text-halo-width": 1.2 },
    };
  }

  var PAPER = ["land-wood", "land-grass", "land-wetland", "water", "waterway", "road-motorway-case", "road-major-case", "road-minor-case", "road-motorway", "road-major", "road-minor", "road-path", "rail", "rail-hatch", "runway", "building", "land-use", "place-major", "place-minor", "road-label", "water-label", "peak-label"];

  function show(map, id, on) {
    if (!map.getLayer(id)) return;
    map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }

  function apply(map, state) {
    var paper = state.base === "paper";
    PAPER.forEach(function (id) {
      var on = paper;
      if (id === "land-wood" || id === "land-grass" || id === "land-wetland") on = paper && state.layers.woods;
      if (id === "water" || id === "waterway" || id === "water-label") on = paper && state.layers.water;
      if (id.indexOf("road-") === 0 && id !== "road-path") on = paper && state.layers.roads;
      if (id === "road-path") on = paper && state.layers.trails !== false;
      if (id === "rail" || id === "rail-hatch") on = paper && state.layers.rail;
      if (id === "runway") on = paper && state.layers.air !== false;
      if (id === "building") on = paper && state.layers.buildings;
      if (id === "land-use") on = paper && state.layers.land !== false;
      if (id === "peak-label") on = paper && state.layers.peaks;
      if (id === "place-major") on = true;
      if (id === "place-minor" || id === "road-label") on = paper && state.labels === "full" && state.layers.roads;
      if (id === "place-minor") on = paper && state.labels === "full";
      show(map, id, on);
    });
    show(map, "imagery", state.base === "imagery");
    show(map, "usgs", state.base === "usgs");
    var hillOn = state.hill !== "off";
    var multi = state.hill === "multi";
    show(map, "hill-esri", hillOn && !multi && !state.offline);
    show(map, "hill-local", hillOn && (multi || !!state.offline));
    if (map.getLayer("hill-local")) {
      map.setPaintProperty("hill-local", "raster-opacity", multi && !state.offline ? 0.6 : 0.9);
    }
    if (map.getLayer("hill-esri")) {
      map.setPaintProperty("hill-esri", "raster-opacity", state.hill === "sharp" ? 0.72 : 0.38);
    }
    /* Contours are drawn tile by tile on the main thread (elevation decode, canvas, PNG). They wait for
       the base map's first idle and at least 3.5 s after navigation start (6 s cap), so the map and HUD get the thread first. */
    if (!map.__exoContoursOk && !map.__exoContoursWait) {
      map.__exoContoursWait = true;
      var release = function () { if (map.__exoContoursOk) return; map.__exoContoursOk = true; apply(map, state); };
      map.once("idle", function () { setTimeout(release, Math.max(0, 3500 - performance.now())); });
      setTimeout(release, 6000);
    }
    show(map, "contours", state.contours !== "off" && map.__exoContoursOk === true);
    show(map, "grid-line", !!(state.layers.grid || state.secondary === "utm"));
    show(map, "graticule-line", state.secondary === "latlon");
    show(map, "dep", !!state.layers.dep);
    show(map, "mvum", !!state.layers.mvum);
    show(map, "naip-a", !!state.layers.naip);
    show(map, "naip-b", !!state.layers.naip && !!state.naipB);
    show(map, "slope", !!state.layers.slope);
    show(map, "power-line", !!state.layers.power);
    show(map, "power-sub", !!state.layers.power);
    show(map, "pipeline", !!state.layers.pipeline);
    show(map, "flood-fill", !!state.layers.flood);
    show(map, "pad-fill", !!state.layers.pad);
    show(map, "pad-line", !!state.layers.pad);
    show(map, "fire-fill", !!state.layers.fire);
    show(map, "fire-line", !!state.layers.fire);
    show(map, "firehist-fill", !!state.layers.firehist);
    show(map, "firehist-line", !!state.layers.firehist);
    show(map, "leaf-fill", !!state.layers.leaf);
    show(map, "ham-point", !!state.layers.ham);
    show(map, "ham-label", !!state.layers.ham);
    var canvas = map.getCanvas();
    canvas.style.filter = state.ink === "bw" ? "grayscale(1) contrast(1.12)" : "";
  }

  root.EXO = root.EXO || {};
  root.EXO.mapStyle = { build: build, apply: apply, empty: empty };
})(typeof globalThis !== "undefined" ? globalThis : this);
