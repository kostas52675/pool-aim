// Pool Aim: live camera aiming helper.
(function () {
  'use strict';
  const V = window.PoolVision, S = window.PoolShot;
  const $ = id => document.getElementById(id);
  const video = $('cam'), ov = $('ov'), ctx = ov.getContext('2d');
  const proc = document.createElement('canvas'), pctx = proc.getContext('2d', { willReadFrequently: true });
  const PW = 320;

  const st = {
    mode: 'target',          // what the next tap selects: target | pocket | cue
    target: null,            // {x,y,r,seen}
    pocket: null,            // {x,y,tpl}
    cueLock: null,           // {x,y,r} when the user picked the cue ball
    cue: null,
    aim: null, aimSeen: 0,
    k: 0.5, kFromSensor: false,
    hue: null, frame: 0,
    balls: [], res: null, rightCount: 0,
  };

  window.__poolState = st; // for debugging

  // ---------- start ----------
  $('go').addEventListener('click', async () => {
    $('err').textContent = '';
    try {
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
        try { await DeviceOrientationEvent.requestPermission(); } catch (e) { /* optional */ }
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      video.srcObject = stream;
      await video.play();
      $('start').hidden = true;
      $('hud').hidden = false;
      try { await navigator.wakeLock?.request('screen'); } catch (e) { /* not supported */ }
      requestAnimationFrame(loop);
    } catch (e) {
      $('err').textContent = 'Δεν άνοιξε η κάμερα: ' + (e && e.name === 'NotAllowedError'
        ? 'δεν δόθηκε άδεια. Ρυθμίσεις > Safari > Κάμερα > Να επιτρέπεται.'
        : (e && e.message) || e);
    }
  });

  addEventListener('deviceorientation', e => {
    if (e.beta == null) return;
    const k = Math.max(0.25, Math.min(1, Math.cos(Math.abs(e.beta) * Math.PI / 180)));
    st.k = st.kFromSensor ? st.k * 0.85 + k * 0.15 : k;
    st.kFromSensor = true;
  });

  // ---------- coordinates ----------
  let map = { s: 1, ox: 0, oy: 0, f: 1 };
  function layout() {
    const dpr = devicePixelRatio || 1, W = innerWidth, H = innerHeight;
    if (ov.width !== Math.round(W * dpr)) { ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr); }
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw) return false;
    const s = Math.max(W / vw, H / vh);
    const ph = Math.round(PW * vh / vw);
    if (proc.width !== PW || proc.height !== ph) { proc.width = PW; proc.height = ph; }
    map = { s, ox: (W - vw * s) / 2, oy: (H - vh * s) / 2, f: vw / PW, dpr };
    return true;
  }
  const toScreen = p => ({ x: map.ox + p.x * map.f * map.s, y: map.oy + p.y * map.f * map.s });
  const toProc = p => ({ x: (p.x - map.ox) / map.s / map.f, y: (p.y - map.oy) / map.s / map.f });
  const pxScale = () => map.f * map.s;

  // ---------- pocket tracking (template match on grey image) ----------
  const T = 9; // half size
  function grey(img) {
    const g = new Float32Array(img.width * img.height), d = img.data;
    for (let i = 0, p = 0; p < g.length; p++, i += 4) g[p] = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
    return g;
  }
  function patch(g, w, h, cx, cy) {
    cx = Math.round(cx); cy = Math.round(cy);
    if (cx < T || cy < T || cx >= w - T || cy >= h - T) return null;
    const p = new Float32Array((2 * T + 1) ** 2); let i = 0, m = 0;
    for (let y = -T; y <= T; y++) for (let x = -T; x <= T; x++) { p[i] = g[(cy + y) * w + cx + x]; m += p[i++]; }
    m /= p.length; let v = 0;
    for (i = 0; i < p.length; i++) { p[i] -= m; v += p[i] * p[i]; }
    v = Math.sqrt(v) || 1;
    for (i = 0; i < p.length; i++) p[i] /= v;
    return p;
  }
  function track(g, w, h, tpl, px, py, rad) {
    let best = -2, bx = px, by = py;
    for (let dy = -rad; dy <= rad; dy += 2) for (let dx = -rad; dx <= rad; dx += 2) {
      const p = patch(g, w, h, px + dx, py + dy); if (!p) continue;
      let s = 0; for (let i = 0; i < p.length; i++) s += p[i] * tpl[i];
      if (s > best) { best = s; bx = px + dx; by = py + dy; }
    }
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const p = patch(g, w, h, bx + dx, by + dy); if (!p) continue;
      let s = 0; for (let i = 0; i < p.length; i++) s += p[i] * tpl[i];
      if (s > best) { best = s; bx += dx; by += dy; }
    }
    return { x: bx, y: by, score: best };
  }

  // ---------- taps ----------
  ov.addEventListener('pointerdown', e => {
    if (!layout()) return;
    const p = toProc({ x: e.clientX, y: e.clientY });
    const near = nearest(st.balls, p, 30);
    if (st.mode === 'pocket') {
      st.pocket = { x: p.x, y: p.y, tpl: st.grey && patch(st.grey, proc.width, proc.height, p.x, p.y) };
      st.mode = st.target ? null : 'target';
    } else if (st.mode === 'cue') {
      if (near) { st.cueLock = { x: near.x, y: near.y, r: near.r }; st.mode = st.target ? (st.pocket ? null : 'pocket') : 'target'; }
    } else if (near) {
      if (near.white && !st.cueLock) { flash('Αυτή είναι η λευκή. Πάτα την μπάλα που θες να βάλεις.'); return; }
      st.target = { x: near.x, y: near.y, r: near.r, seen: performance.now() };
      st.mode = st.pocket ? null : 'pocket';
    } else if (st.target) {
      st.pocket = { x: p.x, y: p.y, tpl: st.grey && patch(st.grey, proc.width, proc.height, p.x, p.y) };
      st.mode = null;
    } else {
      flash('Δεν βρήκα μπάλα εκεί. Πάτα ακριβώς πάνω της.');
    }
    buttons();
  });
  function nearest(list, p, maxD) {
    let b = null, bd = Infinity;
    for (const x of list) { const d = Math.hypot(x.x - p.x, x.y - p.y); if (d < Math.max(maxD, x.r * 2.2) && d < bd) { bd = d; b = x; } }
    return b;
  }
  $('bTarget').addEventListener('click', () => { st.mode = 'target'; buttons(); });
  $('bPocket').addEventListener('click', () => { st.mode = 'pocket'; buttons(); });
  $('bCue').addEventListener('click', () => { st.mode = st.mode === 'cue' ? null : 'cue'; if (st.mode !== 'cue') st.cueLock = null; buttons(); });
  $('bReset').addEventListener('click', () => {
    Object.assign(st, { mode: 'target', target: null, pocket: null, cueLock: null, aim: null, res: null });
    buttons();
  });
  let flashMsg = '', flashUntil = 0;
  function flash(m) { flashMsg = m; flashUntil = performance.now() + 2500; }
  function buttons() {
    $('bTarget').classList.toggle('on', st.mode === 'target');
    $('bPocket').classList.toggle('on', st.mode === 'pocket');
    $('bCue').classList.toggle('on', st.mode === 'cue' || !!st.cueLock);
  }
  buttons();

  // ---------- main loop ----------
  let last = 0;
  function loop(t) {
    requestAnimationFrame(loop);
    if (!layout()) return;
    if (t - last >= 55) { last = t; analyse(t); }
    draw();
  }

  function analyse(now) {
    const w = proc.width, h = proc.height;
    pctx.drawImage(video, 0, 0, w, h);
    const img = pctx.getImageData(0, 0, w, h);
    if (st.frame++ % 15 === 0 || st.hue == null) {
      const hu = V.clothHue(img.data, w, h);
      if (st.hue == null) st.hue = hu;
      else { let d = hu - st.hue; if (d > 180) d -= 360; if (d < -180) d += 360; st.hue = (st.hue + d * 0.3 + 360) % 360; }
    }
    const r = V.analyse(img.data, w, h, st.hue);
    st.balls = r.balls;
    st.grey = grey(img);

    // cue ball
    let cue = null;
    if (st.cueLock) {
      cue = nearest(r.balls, st.cueLock, st.cueLock.r * 3);
      if (cue) Object.assign(st.cueLock, { x: cue.x, y: cue.y, r: cue.r });
    } else cue = r.balls.find(b => b.white) || null;
    const rawCue = cue;
    if (cue && st.cue) { cue = { ...cue, x: st.cue.x * 0.4 + cue.x * 0.6, y: st.cue.y * 0.4 + cue.y * 0.6 }; }
    st.cue = cue;

    // target ball
    if (st.target) {
      const cand = r.balls.filter(b => b !== rawCue);
      const tb = nearest(cand, st.target, Math.max(st.target.r * 3, 24));
      if (tb) Object.assign(st.target, { x: st.target.x * 0.4 + tb.x * 0.6, y: st.target.y * 0.4 + tb.y * 0.6, r: tb.r, seen: now });
    }

    // pocket
    if (st.pocket) {
      if (!st.pocket.tpl) st.pocket.tpl = patch(st.grey, w, h, st.pocket.x, st.pocket.y);
      if (st.pocket.tpl) {
        const m = track(st.grey, w, h, st.pocket.tpl, Math.round(st.pocket.x), Math.round(st.pocket.y), 14);
        if (m.score > 0.55) { st.pocket.x = st.pocket.x * 0.3 + m.x * 0.7; st.pocket.y = st.pocket.y * 0.3 + m.y * 0.7; }
      }
    }

    // stick
    if (cue) {
      const d = V.stickDirection(r.mask, w, h, cue, r.balls);
      if (d) {
        st.aim = st.aim ? norm({ x: st.aim.x * 0.5 + d.x * 0.5, y: st.aim.y * 0.5 + d.y * 0.5 }) : { x: d.x, y: d.y };
        st.aimSeen = now;
      }
    }
    if (now - st.aimSeen > 450) st.aim = null;

    // solve
    st.res = null;
    if (cue && st.target && st.pocket && now - st.target.seen < 1500) {
      const others = r.balls.filter(b => b.r > Math.min(cue.r, st.target.r) * 0.6 && Math.hypot(b.x - cue.x, b.y - cue.y) > cue.r && Math.hypot(b.x - st.target.x, b.y - st.target.y) > st.target.r);
      st.res = S.solve({ cue, target: st.target, pocket: st.pocket, others, R: (cue.r + st.target.r) / 2, k: st.k, aim: st.aim, slack: 0.9, sigma: 0.9 });
      st.rightCount = st.res.right ? st.rightCount + 1 : 0;
    }
    hud(now);
  }
  const norm = a => { const l = Math.hypot(a.x, a.y) || 1; return { x: a.x / l, y: a.y / l }; };

  // ---------- HUD ----------
  function setPill(cls, verdict, detail) {
    $('pill').className = cls; $('verdict').textContent = verdict; $('detail').textContent = detail;
  }
  function hud(now) {
    const res = st.res;
    let hint = '';
    if (st.mode === 'cue') hint = 'Πάτα τη λευκή μπάλα.';
    else if (!st.target || st.mode === 'target') hint = 'Πάτα τη μπάλα που θες να βάλεις.';
    else if (!st.pocket || st.mode === 'pocket') hint = 'Πάτα την τρύπα.';
    else hint = 'Βάλε τη στέκα πίσω από τη λευκή, στην πράσινη γραμμή.';
    if (now < flashUntil) hint = flashMsg;
    $('hint').textContent = hint;

    let chance = null, power = null;
    if (!st.cue) setPill('warn', 'Δεν βλέπω τη λευκή', 'Βάλ’ τη μέσα στο κάδρο ή πάτα «Λευκή».');
    else if (!st.target) setPill('', 'Διάλεξε μπάλα', 'Πάτα τη μπάλα-στόχο');
    else if (!st.pocket) setPill('', 'Διάλεξε τρύπα', 'Πάτα την τρύπα');
    else if (!res) setPill('warn', 'Έχασα τη μπάλα', 'Κράτα τη μπάλα-στόχο στο κάδρο');
    else {
      chance = res.chance; power = res.power;
      const cut = `κόψιμο ${Math.round(res.cut)}°`;
      if (!res.possible) setPill('warn', 'ΑΔΥΝΑΤΗ ΓΩΝΙΑ', 'Διάλεξε άλλη τρύπα ή μπάλα');
      else if (res.blocked) setPill('warn', 'ΜΠΛΟΚΑΡΕΙ', 'Άλλη μπάλα είναι στη διαδρομή');
      else if (res.error == null) setPill('warn', 'ΣΤΟΧΕΥΣΕ', `${cut} · ανοχή ±${res.tolerance.toFixed(1)}°`);
      else if (st.rightCount >= 2) setPill('ok', 'ΣΩΣΤΑ ✓ · ΧΤΥΠΑ', cut);
      else {
        const e = res.error;
        setPill('bad', 'ΛΑΘΟΣ', Math.abs(e) > 45 ? 'Η στέκα δεν κοιτάει προς τη μπάλα'
          : `${Math.abs(e).toFixed(1)}° πιο ${e > 0 ? '← αριστερά' : 'δεξιά →'}`);
      }
    }
    $('chance').textContent = chance == null ? '–' : chance + '%';
    $('arc').style.strokeDashoffset = 97.4 * (1 - (chance || 0) / 100);
    $('arc').style.stroke = chance == null ? '#3ee08f' : chance >= 70 ? '#3ee08f' : chance >= 40 ? '#ffc542' : '#ff4d5e';
    $('power').style.visibility = power ? 'visible' : 'hidden';
    if (power) {
      $('pw').textContent = power + '/10';
      $('pwl').textContent = power <= 3 ? 'ΑΠΑΛΑ' : power <= 6 ? 'ΜΕΤΡΙΑ' : 'ΔΥΝΑΤΑ';
      $('bars').innerHTML = Array.from({ length: 10 }, (_, i) => `<i class="${i + 1 < power ? 'on' : i + 1 === power ? 'cur' : ''}"></i>`).join('');
    }
  }

  // ---------- drawing ----------
  function draw() {
    const dpr = map.dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    const sc = pxScale();

    // detected balls
    for (const b of st.balls) {
      const p = toScreen(b);
      ctx.beginPath(); ctx.arc(p.x, p.y, b.r * sc + 3, 0, 7);
      ctx.strokeStyle = b.white ? 'rgba(255,255,255,.9)' : 'rgba(255,255,255,.35)'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    if (st.cue) ring(st.cue, '#ffffff', 2.5);
    if (st.target) ring(st.target, '#3ee08f', 3);
    if (st.pocket) {
      const p = toScreen(st.pocket);
      ctx.beginPath(); ctx.ellipse(p.x, p.y, 22, 22 * Math.max(st.k, 0.4), 0, 0, 7);
      ctx.strokeStyle = '#3ee08f'; ctx.lineWidth = 3; ctx.setLineDash([6, 5]); ctx.stroke(); ctx.setLineDash([]);
    }
    const res = st.res;
    if (!res || !st.cue) return;
    const C = toScreen(st.cue), O = toScreen(st.target), P = toScreen(st.pocket), G = toScreen(res.ghost), K = toScreen(res.contact);
    const R = (st.cue.r + st.target.r) / 2 * sc;

    // object ball path
    line(O, P, 'rgba(255,255,255,.75)', 2, [8, 6]);
    // required cue path
    const good = res.possible && !res.blocked;
    glow(C, G, good ? '#3ee08f' : '#ffc542');
    // ghost ball
    ctx.beginPath(); ctx.arc(G.x, G.y, R, 0, 7);
    ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = 2; ctx.setLineDash([4, 4]); ctx.stroke(); ctx.setLineDash([]);
    // contact point
    ctx.beginPath(); ctx.arc(K.x, K.y, 5, 0, 7); ctx.fillStyle = '#ff4d5e'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();

    // actual aim from the stick
    if (st.aim) {
      const L = Math.hypot(G.x - C.x, G.y - C.y) * 1.15;
      const a = norm(st.aim);
      const E = { x: C.x + a.x * L, y: C.y + a.y * L };
      line(C, E, st.rightCount >= 2 ? '#3ee08f' : '#ff4d5e', 2.5, []);
    }
  }
  function ring(b, col, lw) {
    const p = toScreen(b);
    ctx.beginPath(); ctx.arc(p.x, p.y, b.r * pxScale() + 5, 0, 7);
    ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.stroke();
  }
  function line(a, b, col, lw, dash) {
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]);
  }
  function glow(a, b, col) {
    ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = 12;
    line(a, b, col, 4, []); ctx.restore();
  }
})();
