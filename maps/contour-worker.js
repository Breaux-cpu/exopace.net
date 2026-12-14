/* Draws one contour tile off the main thread: decode the terrain PNG, trace the lines, encode the PNG.
   It runs the same drawContours as the page (terrain.js), so the picture is the same. */
importScripts("/maps/terrain.js?v=8");
self.onmessage = async function (e) {
  var m = e.data;
  try {
    var bmp = await createImageBitmap(m.blob);
    var w = bmp.width, h = bmp.height;
    var src = new OffscreenCanvas(w, h);
    var sctx = src.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    var d = sctx.getImageData(0, 0, w, h).data;
    var elev = new Float32Array(w * h);
    for (var i = 0, p = 0; i < elev.length; i++, p += 4) elev[i] = d[p] * 256 + d[p + 1] + d[p + 2] / 256 - 32768;
    var out = new OffscreenCanvas(w, h);
    self.EXO.terrain.drawContours(out.getContext("2d", { willReadFrequently: true }), elev, w, h, m.interval);
    var png = await (await out.convertToBlob({ type: "image/png" })).arrayBuffer();
    self.postMessage({ id: m.id, png: png }, [png]);
  } catch (err) {
    self.postMessage({ id: m.id, error: String(err && err.message || err) });
  }
};
