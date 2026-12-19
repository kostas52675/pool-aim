// Pool table vision: cloth mask, ball detection, cue stick direction.
// Works on an RGBA buffer (Uint8ClampedArray) of size w*h*4.
(function (root) {
  'use strict';

  function rgb2hsv(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) {
      if (mx === r) h = ((g - b) / d + 6) % 6;
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, mx ? d / mx : 0, mx / 255];
  }

  // Find the cloth colour: most common hue among saturated pixels.
  function clothHue(px, w, h) {
    const bins = new Float32Array(36);
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      const [hu, s, v] = rgb2hsv(px[i], px[i + 1], px[i + 2]);
      if (s > 0.22 && v > 0.2) bins[Math.floor(hu / 10) % 36] += 1;
    }
    let best = 0;
    for (let k = 1; k < 36; k++) if (bins[k] > bins[best]) best = k;
    // refine with neighbours
    const a = bins[(best + 35) % 36], b = bins[best], c = bins[(best + 1) % 36];
    const off = (c - a) / (2 * (a + b + c) || 1);
    return ((best + 0.5 + off) * 10 + 360) % 360;
  }

  // mask: 1 = cloth, 0 = not cloth
  function clothMask(px, w, h, hueRef) {
    const m = new Uint8Array(w * h);
    for (let p = 0, i = 0; p < w * h; p++, i += 4) {
      const [hu, s, v] = rgb2hsv(px[i], px[i + 1], px[i + 2]);
      let dh = Math.abs(hu - hueRef); if (dh > 180) dh = 360 - dh;
      m[p] = (dh < 25 && v > 0.12 && (s > 0.07 || (s > 0.025 && v < 0.8))) ? 1 : 0;
    }
    return m;
  }

  // Chamfer distance (3-4) of non-cloth pixels to nearest cloth pixel, /3 => ~pixels
  function distance(m, w, h) {
    const d = new Float32Array(w * h), INF = 1e6;
    for (let p = 0; p < w * h; p++) d[p] = m[p] ? 0 : INF;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x; if (!d[p]) continue;
      let v = d[p];
      if (x > 0) v = Math.min(v, d[p - 1] + 3);
      if (y > 0) {
        v = Math.min(v, d[p - w] + 3);
        if (x > 0) v = Math.min(v, d[p - w - 1] + 4);
        if (x < w - 1) v = Math.min(v, d[p - w + 1] + 4);
      }
      d[p] = v;
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const p = y * w + x; if (!d[p]) continue;
      let v = d[p];
      if (x < w - 1) v = Math.min(v, d[p + 1] + 3);
      if (y < h - 1) {
        v = Math.min(v, d[p + w] + 3);
        if (x < w - 1) v = Math.min(v, d[p + w + 1] + 4);
        if (x > 0) v = Math.min(v, d[p + w - 1] + 4);
      }
      d[p] = v;
    }
    for (let p = 0; p < w * h; p++) d[p] /= 3;
    return d;
  }

  function ringCloth(m, w, h, cx, cy, r) {
    let n = 0, c = 0;
    for (let k = 0; k < 24; k++) {
      const a = k / 24 * Math.PI * 2;
      const x = Math.round(cx + Math.cos(a) * r), y = Math.round(cy + Math.sin(a) * r);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      n++; c += m[y * w + x];
    }
    return n >= 12 ? c / n : 0;
  }

  // Shape test: blob must end within ~1.7r in most directions, and not extend
  // both ways along one axis (that is a stick, not a ball).
  function shortRuns(m, w, h, cx, cy, r) {
    const sh = [];
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, ux = Math.cos(a), uy = Math.sin(a), lim = r * 1.7 + 2;
      let ok = false;
      for (let t = 0; t <= lim; t++) {
        const x = Math.round(cx + ux * t), y = Math.round(cy + uy * t);
        if (x < 0 || y < 0 || x >= w || y >= h) break;
        if (m[y * w + x]) { ok = true; break; }
      }
      sh.push(ok);
    }
    for (let k = 0; k < 4; k++) if (!sh[k] && !sh[k + 4]) return 0;
    return sh.filter(Boolean).length;
  }

  function ballColour(px, w, h, cx, cy, r) {
    let R = 0, G = 0, B = 0, n = 0, rr = Math.max(1, r * 0.6);
    for (let y = Math.floor(cy - rr); y <= cy + rr; y++) for (let x = Math.floor(cx - rr); x <= cx + rr; x++) {
      if (x < 0 || y < 0 || x >= w || y >= h || (x - cx) ** 2 + (y - cy) ** 2 > rr * rr) continue;
      const i = (y * w + x) * 4; R += px[i]; G += px[i + 1]; B += px[i + 2]; n++;
    }
    if (!n) return { rgb: [0, 0, 0], sat: 1, val: 0 };
    R /= n; G /= n; B /= n;
    const [, s, v] = rgb2hsv(R, G, B);
    const hu = rgb2hsv(R, G, B)[0];
    return { rgb: [R | 0, G | 0, B | 0], sat: s, val: v, hue: hu };
  }

  function detectBalls(px, w, h, m, d) {
    const rMin = Math.max(2, w / 110), rMax = w / 7, out = [];
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const p = y * w + x, v = d[p];
      if (v < rMin || v > rMax) continue;
      let isMax = true;
      for (let dy = -2; dy <= 2 && isMax; dy++) for (let dx = -2; dx <= 2; dx++) {
        if ((dx || dy) && d[p + dy * w + dx] > v) { isMax = false; break; }
      }
      if (!isMax) continue;
      const e = v * 1.5 + 2;
      if (x < e || y < e || x > w - e || y > h - e) continue;
      if (ringCloth(m, w, h, x, y, v * 1.45 + 1.5) < 0.6) continue;
      if (shortRuns(m, w, h, x, y, v) < 5) continue;
      out.push({ x, y, r: v + 0.5 });
    }
    // non-max suppression
    out.sort((a, b) => b.r - a.r);
    const keep = [];
    for (const b of out) if (!keep.some(k => Math.hypot(k.x - b.x, k.y - b.y) < (k.r + b.r) * 0.9)) keep.push(b);
    // drop blobs much smaller than their neighbours at similar depth (glare, chalk, tips)
    const sized = keep.filter(b => {
      let big = 0;
      for (const o of keep) if (Math.abs(o.y - b.y) < h * 0.12) big = Math.max(big, o.r);
      return b.r >= big * 0.5;
    });
    keep.length = 0; keep.push(...sized);
    for (const b of keep) Object.assign(b, ballColour(px, w, h, b.x, b.y, b.r));
    // cue ball: least saturated bright ball
    let cue = null, rBig = 0;
    for (const b of keep) rBig = Math.max(rBig, b.r);
    const sc = b => b.val - b.sat;
    for (const b of keep) if (b.val > 0.45 && (b.sat < 0.22 || (b.sat < 0.5 && b.hue > 28 && b.hue < 75)) && b.r > rBig * 0.45 && (!cue || sc(b) > sc(cue))) cue = b;
    for (const b of keep) b.white = b === cue;
    return keep;
  }

  // Find the cue stick near the cue ball: the straight non-cloth line that ends
  // next to the ball. Search over angle and sideways offset (side-spin aim).
  // Returns unit vector of the shot direction (stick -> ball), or null.
  function stickDirection(m, w, h, ball, balls) {
    const r = ball.r, offMax = Math.round(r * 1.1), t0 = r * 1.25, t1 = r * 9;
    const others = balls.filter(b => b !== ball && b.r > r * 0.55);
    let best = { s: 0 };
    for (let deg = -20; deg <= 200; deg += 1) {
      const a = deg * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux;
      for (let o = -offMax; o <= offMax; o += 1) {
        let n = 0, s = 0, run = 0, first = -1;
        for (let t = t0; t < t1; t += 1.5) {
          const x = Math.round(ball.x + ux * t + nx * o), y = Math.round(ball.y + uy * t + ny * o);
          if (x < 0 || y < 0 || x >= w || y >= h) break;
          let skip = false;
          for (const b of others) if ((b.x - x) ** 2 + (b.y - y) ** 2 < (b.r * 1.3) ** 2) { skip = true; break; }
          if (skip) break;
          n++;
          if (!m[y * w + x]) { s++; if (first < 0) first = n; }
        }
        // tip must be within ~2r of the ball; score the part from the tip on
        if (first < 0 || first > (r * 2) / 1.5 || n - first < (r * 3) / 1.5) continue;
        const sc = s / (n - first + 1) - Math.abs(o) / (offMax * 20);
        if (sc > best.s) best = { s: sc, deg, o };
      }
    }
    if (best.s < 0.8) return null;
    const a = best.deg * Math.PI / 180;
    return { x: -Math.cos(a), y: -Math.sin(a), score: best.s, off: best.o };
  }

  function analyse(px, w, h, hueRef) {
    const hue = hueRef == null ? clothHue(px, w, h) : hueRef;
    const m = clothMask(px, w, h, hue);
    const d = distance(m, w, h);
    const balls = detectBalls(px, w, h, m, d);
    return { hue, mask: m, balls };
  }

  const api = { rgb2hsv, clothHue, clothMask, distance, detectBalls, stickDirection, analyse };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PoolVision = api;
})(this);
