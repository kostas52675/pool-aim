// Shot geometry. All inputs in image pixels; k = vertical foreshortening of the
// table plane (1 = camera straight above, ~0.3 = low angle). Work is done in a
// "rectified" frame where y is divided by k, so angles approximate real ones.
(function (root) {
  'use strict';
  const D2R = Math.PI / 180;

  const rect = (p, k) => ({ x: p.x, y: p.y / k });
  const unrect = (p, k) => ({ x: p.x, y: p.y * k });
  const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
  const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
  const mul = (a, s) => ({ x: a.x * s, y: a.y * s });
  const len = a => Math.hypot(a.x, a.y);
  const unit = a => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
  const dot = (a, b) => a.x * b.x + a.y * b.y;
  const cross = (a, b) => a.x * b.y - a.y * b.x;
  const rot = (a, t) => ({ x: a.x * Math.cos(t) - a.y * Math.sin(t), y: a.x * Math.sin(t) + a.y * Math.cos(t) });

  function distToSeg(p, a, b) {
    const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
    return len(sub(p, add(a, mul(ab, t))));
  }

  // Where the object ball goes if the cue ball travels from C along dir d.
  // Returns object-ball direction or null if the cue ball misses it.
  function objectDir(C, d, O, R) {
    const f = sub(C, O), b = dot(f, d), c = dot(f, f) - 4 * R * R, disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t < 0) return null;
    const hit = add(C, mul(d, t));
    return unit(sub(O, hit));
  }

  // Lateral miss at the pocket (in units of R) for a given cue direction.
  function missAtPocket(C, d, O, P, R) {
    const od = objectDir(C, d, O, R);
    if (!od) return Infinity;
    const OP = sub(P, O), L = len(OP);
    if (dot(od, OP) <= 0) return Infinity;
    return Math.abs(cross(unit(OP), od)) * L / R;
  }

  // opts: { cue, target, pocket, others:[{x,y}], R (px), k, aim: unit vec in image or null,
  //         slack (in R, pocket tolerance), sigma (deg, human aim noise) }
  function solve(o) {
    const k = o.k, R = o.R;
    const C = rect(o.cue, k), O = rect(o.target, k), P = rect(o.pocket, k);
    const u = unit(sub(P, O));
    const G = sub(O, mul(u, 2 * R));
    const CG = sub(G, C), dReq = unit(CG);
    const cut = Math.acos(Math.max(-1, Math.min(1, dot(dReq, u)))) / D2R;
    const contact = sub(O, mul(u, R));
    const res = {
      ghost: unrect(G, k), contact: unrect(contact, k), cut,
      distCG: len(CG) / R, distOP: len(sub(P, O)) / R,
      reqDir: unit(unrect(dReq, k)),
    };
    res.possible = cut < 80 && dot(CG, u) > 0;

    // blockers
    res.blocked = (o.others || []).some(b => {
      const B = rect(b, k);
      return distToSeg(B, C, G) < 2 * R * 0.95 || distToSeg(B, O, P) < 2 * R * 0.95;
    });

    const slack = o.slack || 0.9, sigma = (o.sigma || 0.6) * D2R;
    // chance with human aim noise around the ideal line (evenly spaced quantiles)
    const z = [-2.05, -1.64, -1.28, -1.04, -0.84, -0.67, -0.52, -0.39, -0.25, -0.13, 0, 0.13, 0.25, 0.39, 0.52, 0.67, 0.84, 1.04, 1.28, 1.64, 2.05];
    let ok = 0;
    for (const q of z) if (missAtPocket(C, rot(dReq, q * sigma), O, P, R) < slack) ok++;
    res.chance = res.possible ? Math.min(97, Math.round(ok / z.length * 100)) : 0;
    if (res.blocked) res.chance = Math.round(res.chance * 0.1);

    // tolerance: largest error (deg) that still pots
    let lo = 0, hi = 10;
    for (let i = 0; i < 20; i++) {
      const m = (lo + hi) / 2;
      const a = missAtPocket(C, rot(dReq, m * D2R), O, P, R), b = missAtPocket(C, rot(dReq, -m * D2R), O, P, R);
      if (a < slack && b < slack) lo = m; else hi = m;
    }
    res.tolerance = lo;

    if (o.aim) {
      const a = unit(rect(o.aim, k));
      res.error = Math.asin(Math.max(-1, Math.min(1, cross(dReq, a)))) / D2R; // + = aiming too far right
      if (dot(dReq, a) < 0) res.error = 180;
      res.miss = missAtPocket(C, a, O, P, R);
      res.right = res.possible && res.miss < slack * 0.8;
    }

    // power 1-10 from travel distance and cut (rough rule of thumb)
    const travel = res.distCG + res.distOP / Math.max(Math.cos(cut * D2R), 0.25);
    res.power = Math.max(1, Math.min(10, Math.round(1.5 + travel / 16)));
    return res;
  }

  const api = { solve, objectDir, missAtPocket };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PoolShot = api;
})(this);
