/* The per-level scan drawContours used before the one-pass rewrite. Kept only so terrain.test.js can prove both draw the same lines. */
function drawContours(ctx, elev, w, h, interval) {
    var min = Infinity;
    var max = -Infinity;
    for (var i = 0; i < elev.length; i++) {
      var v = elev[i];
      if (v < -500) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (!isFinite(min)) return;
    var level0 = Math.ceil(min / interval) * interval;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (var level = level0; level <= max; level += interval) {
      var major = Math.round(level / interval) % 5 === 0;
      ctx.beginPath();
      ctx.strokeStyle = major ? "#5c3418" : "#8a5a32";
      ctx.lineWidth = major ? 1.6 : 0.8;
      ctx.globalAlpha = 0.9;
      for (var y = 0; y < h - 1; y++) {
        for (var x = 0; x < w - 1; x++) {
          var i00 = y * w + x;
          var v00 = elev[i00];
          var v10 = elev[i00 + 1];
          var v11 = elev[i00 + w + 1];
          var v01 = elev[i00 + w];
          if (v00 < -500 || v10 < -500 || v11 < -500 || v01 < -500) continue;
          var c0 = v00 >= level ? 1 : 0;
          var c1 = v10 >= level ? 1 : 0;
          var c2 = v11 >= level ? 1 : 0;
          var c3 = v01 >= level ? 1 : 0;
          var idx = c0 | (c1 << 1) | (c2 << 2) | (c3 << 3);
          if (idx === 0 || idx === 15) continue;
          function pt(ax, ay, av, bx, by, bv) {
            var t = (level - av) / (bv - av || 1);
            return [ax + (bx - ax) * t, ay + (by - ay) * t];
          }
          var e = pt(x, y, v00, x + 1, y, v10);
          var r = pt(x + 1, y, v10, x + 1, y + 1, v11);
          var b = pt(x, y + 1, v01, x + 1, y + 1, v11);
          var l = pt(x, y, v00, x, y + 1, v01);
          var segs = {
            1: [l, e], 2: [e, r], 3: [l, r], 4: [r, b], 5: [l, e, r, b],
            6: [e, b], 7: [l, b], 8: [l, b], 9: [e, b], 10: [l, e, r, b],
            11: [r, b], 12: [l, r], 13: [e, r], 14: [l, e],
          }[idx];
          if (!segs) continue;
          ctx.moveTo(segs[0][0], segs[0][1]);
          ctx.lineTo(segs[1][0], segs[1][1]);
          if (segs.length === 4) {
            ctx.moveTo(segs[2][0], segs[2][1]);
            ctx.lineTo(segs[3][0], segs[3][1]);
          }
        }
      }
      ctx.stroke();
    }
  }

