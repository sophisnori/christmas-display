/* scenes.js: all scenery drawn on the 2D canvas, as 2.5D depth layers with parallax.
   With WebGL on, gl.js draws the sky/aurora and composites this canvas on top,
   plus an "emissive" canvas (only glowing things) that feeds the bloom.
   Positions are fractions of the screen, so any size works. */

const Scenes = (() => {

  // ===== TWEAKABLE CONSTANTS =====
  const K = {
    groundY: 0.9,          // snow ground height (fraction of screen height)
    farBlurRes: 0.4,       // far hills drawn at this resolution = soft depth-of-field
    needles: 560,          // needle strokes on the tree
    sparkles: 80,          // glints on the snow
    propsX: 1.42,          // recess props (ping pong table) world x, in screen widths
    // parallax: 0 = still (far), 1 = moves with the ground, >1 = in front of it
    px: { sky: 0.04, aurora: 0.05, farSnow: 0.15, far: 0.15, school: 0.28, mid: 0.45, midSnow: 0.6, near: 0.7, ground: 1, front: 1.5 }
  };

  // ---------- helpers ----------
  let seed = 7;
  function rand() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
  const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
  const rgb = c => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const clamp01 = x => Math.max(0, Math.min(1, x));

  // ---------- settings (from config.json) ----------
  let P = null;
  function setColors(c) {
    P = {
      snow: hexRgb(c.snow), ground: hexRgb(c.ground), text: hexRgb(c.text), navy: hexRgb(c.background),
      green: hexRgb(c.treeGreen), trunk: hexRgb(c.trunk), lights: c.lights.map(hexRgb)
    };
  }
  let LAY = { treeX: 0.3, schoolX: 0.62 };
  function setLayout(l) { LAY = Object.assign(LAY, l || {}); }
  let CAM = { enabled: true, pan: 0.025, dolly: 0.02, speed: 1 };
  function setCamera(c) { CAM = Object.assign(CAM, c || {}); }
  const camera = () => CAM;
  let GLOW = 1.6;
  function setLighting(l) { GLOW = l?.glow ?? GLOW; }
  let GL = false;                       // true = WebGL draws sky/aurora and the bloom
  function setGL(v) { GL = v; }

  // ---------- extra canvases ----------
  let E = null, ex = null;              // emissive (bloom source), half size
  let E_CTX = null;
  function aux(w, h) {
    if (!E) { E = document.createElement('canvas'); E_CTX = E.getContext('2d'); }
    ex = E_CTX;
    const ew = Math.ceil(w / 2), eh = Math.ceil(h / 2);
    if (E.width !== ew || E.height !== eh) { E.width = ew; E.height = eh; }
  }
  const emissive = () => E;

  // ---------- camera + parallax ----------
  /** Camera at time t. pan = 1 slides one screen to the right (recess). */
  function cameraAt(t, pan = 0, zoom = 0) {
    let x = 0, y = 0, dolly = 0;
    if (CAM.enabled) {
      const s = t * CAM.speed;
      x = CAM.pan * (Math.sin(s * 0.09) * 0.7 + Math.sin(s * 0.23 + 1.3) * 0.3);
      y = CAM.pan * 0.12 * Math.sin(s * 0.13 + 0.5);
      dolly = CAM.dolly * (0.5 + 0.5 * Math.sin(s * 0.05));
    }
    return { x: x - pan, y, dolly, zoom };
  }

  /** Set the transform of context c for a layer with parallax factor f. */
  function place(c, base, w, h, cam, f) {
    c.setTransform(base, 0, 0, base, 0, 0);
    const s = 1 + (cam.dolly + (cam.zoom || 0)) * f;   // zoom < 0 = camera pulls back
    c.translate(w / 2 + cam.x * f * w, h + cam.y * f * h);
    c.scale(s, s);
    c.translate(-w / 2, -h);
  }

  /** Draw fn() on the main canvas (and the emissive one) at parallax f. */
  function layer(ctx, w, h, cam, f, fn) {
    ctx.save(); place(ctx, 1, w, h, cam, f);
    if (GL) { ex.save(); place(ex, 0.5, w, h, cam, f); }
    fn();
    ctx.restore();
    if (GL) ex.restore();
  }

  /** Paint a glow dot on the emissive canvas (only feeds the bloom). */
  function glow(x, y, r, col, a) {
    if (!GL || !ex || a <= 0.01) return;
    ex.globalAlpha = Math.min(1, a);
    ex.fillStyle = rgb(col);
    ex.beginPath(); ex.arc(x, y, r, 0, 6.2832); ex.fill();
    ex.globalAlpha = 1;
  }

  // ---------- PERFORMANCE: layer cache ----------
  // Scenery that does not animate (hills, pines, school, snow ground) is drawn ONCE into an
  // offscreen canvas and then just stamped every frame with the same parallax transform.
  // It is redrawn only when its key changes (size, colors during a scene change, ...) or
  // when the camera moves outside the cached area (e.g. the recess pan).
  const MAX_CACHE = 8192;                // stay below canvas size limits of weak devices
  const newCache = withEmissive => ({ cv: document.createElement('canvas'), em: withEmissive ? document.createElement('canvas') : null, key: '', rect: null, cw: 0, ch: 0 });
  /** Make canvas cv at least cw x ch. Grows only (with headroom), so switching scenes never
      keeps reallocating GPU memory; the used part is cleared and drawn from its top-left. */
  function ensureSize(cv, cw, ch) {
    if (cv.width < cw || cv.height < ch) {
      cv.width = Math.max(cv.width, Math.ceil(cw * 1.1)); cv.height = Math.max(cv.height, Math.ceil(ch * 1.1));
    }
  }
  const CACHE = { far: newCache(false), school: newCache(true), mid: newCache(false), near: newCache(false), ground: newCache(false) };

  /** Part of the world (layer coordinates) that is on screen for parallax factor f. */
  function visibleRect(w, h, cam, f) {
    const s = 1 + (cam.dolly + (cam.zoom || 0)) * f, ox = cam.x * f * w, oy = cam.y * f * h;
    return [(-w / 2 - ox) / s + w / 2, (-h - oy) / s + h, (w / 2 - ox) / s + w / 2, -oy / s + h];
  }

  /** Draw fn(c) once into cache C (layer coordinates, from yTop down), then stamp it.
      fixed = exact world rect to cache (when the content's own bounds are known and small). */
  function cachedLayer(ctx, w, h, cam, f, C, key, yTop, res, fn, fixed = null) {
    const v = visibleRect(w, h, cam, f), vy0 = Math.max(v[1], yTop);
    if (vy0 >= v[3]) return;
    const R = C.rect;
    const fits = R && (fixed || (v[0] >= R[0] && v[2] <= R[2] && vy0 >= R[1] && v[3] <= R[3]));
    if (C.key !== key || !fits) {
      const rect = fixed || [v[0] - 0.2 * w, Math.max(yTop, v[1] - 0.04 * h), v[2] + 0.2 * w, v[3] + 0.04 * h];
      const rw = rect[2] - rect[0], rh = rect[3] - rect[1];
      const r = Math.min(res, MAX_CACHE / rw, MAX_CACHE / rh);
      const cw = Math.max(1, Math.ceil(rw * r)), ch = Math.max(1, Math.ceil(rh * r));
      ensureSize(C.cv, cw, ch);
      const c = C.cv.getContext('2d');
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cw + 2, ch + 2);
      c.save(); c.beginPath(); c.rect(0, 0, cw, ch); c.clip();          // only the used part
      c.setTransform(r, 0, 0, r, -rect[0] * r, -rect[1] * r);
      const live = ex;
      ex = null;                                         // glows only go into this layer's own emissive cache
      let emCtx = null;
      if (C.em && GL) {
        const ew = Math.max(1, Math.ceil(cw / 2)), eh = Math.max(1, Math.ceil(ch / 2));
        ensureSize(C.em, ew, eh);
        ex = emCtx = C.em.getContext('2d');
        ex.setTransform(1, 0, 0, 1, 0, 0); ex.clearRect(0, 0, ew + 2, eh + 2);
        ex.save(); ex.beginPath(); ex.rect(0, 0, ew, eh); ex.clip();
        ex.setTransform(r / 2, 0, 0, r / 2, -rect[0] * r / 2, -rect[1] * r / 2);
      }
      fn(c);
      c.restore();
      if (emCtx) emCtx.restore();
      ex = live;
      C.renders = (C.renders || 0) + 1;
      C.key = key; C.rect = rect; C.cw = cw; C.ch = ch;
    }
    const [x0, y0, x1, y1] = C.rect;
    ctx.save(); place(ctx, 1, w, h, cam, f); ctx.drawImage(C.cv, 0, 0, C.cw, C.ch, x0, y0, x1 - x0, y1 - y0); ctx.restore();
    if (GL && C.em && ex) {
      const ew = Math.max(1, Math.ceil(C.cw / 2)), eh = Math.max(1, Math.ceil(C.ch / 2));
      ex.save(); place(ex, 0.5, w, h, cam, f); ex.drawImage(C.em, 0, 0, ew, eh, x0, y0, x1 - x0, y1 - y0); ex.restore();
    }
  }

  // ---------- PERFORMANCE: sprites ----------
  // Soft glows and snowflakes are pre-rendered once and stamped with drawImage,
  // instead of building a new gradient / path for every light and flake every frame.
  const SPRITES = {};
  /** Radial gradient sprite. stops = [[offset, [r,g,b], alpha], ...] */
  function radialSprite(name, stops, size = 128) {
    if (SPRITES[name]) return SPRITES[name];
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const c = cv.getContext('2d'), m = size / 2;
    const g = c.createRadialGradient(m, m, 0, m, m, m);
    for (const [o, col, a] of stops) g.addColorStop(o, rgba(col, a));
    c.fillStyle = g; c.fillRect(0, 0, size, size);
    return (SPRITES[name] = cv);
  }
  /** Stamp a sprite centered at (x, y) with radii rx, ry. */
  function stamp(c, spr, x, y, rx, ry = rx) { c.drawImage(spr, x - rx, y - ry, rx * 2, ry * 2); }
  // snowflake: solid disc in a few sizes (picking a close size keeps tiny flakes smooth)
  const FLAKE_SIZES = [4, 8, 16, 32, 64];
  let flakeSprites = null, flakeCol = '';
  function flakeSprite(d) {
    const col = rgb(P.snow);
    if (!flakeSprites || flakeCol !== col) {
      flakeCol = col;
      flakeSprites = FLAKE_SIZES.map(n => {
        const cv = document.createElement('canvas'); cv.width = cv.height = n;
        const c = cv.getContext('2d');
        c.fillStyle = col; c.beginPath(); c.arc(n / 2, n / 2, n / 2 - 0.25, 0, 6.2832); c.fill();
        return cv;
      });
    }
    for (let i = 0; i < FLAKE_SIZES.length; i++) if (FLAKE_SIZES[i] >= d) return flakeSprites[i];
    return flakeSprites[flakeSprites.length - 1];
  }

  // ---------- ground shape (shared by ground, tree, props) ----------
  const groundY = u => K.groundY + 0.012 - 0.035 * (0.5 + 0.5 * Math.cos((u - 0.45) * Math.PI * 2 / 1.7));

  // ================= SNOW =================
  // 3 depths: far = small, slow, sharp; front = big, fast, soft.
  let flakes = [];
  function initSnow(max) {
    flakes = [];
    for (let i = 0; i < max; i++) {
      const r = 0.0014 + Math.pow(Math.random(), 1.4) * 0.0052;
      const depth = r < 0.0026 ? 0 : r < 0.0042 ? 1 : 2;
      flakes.push({ depth, r, x: Math.random() * 1.4 - 0.2, y: Math.random(),
        v: 0.25 + Math.pow(r / 0.0066, 1.3) * 2.0, ph: Math.random() * 6.28 });
    }
    for (let i = flakes.length - 1; i > 0; i--) {         // shuffle so fading affects all depths
      const j = (Math.random() * (i + 1)) | 0;
      [flakes[i], flakes[j]] = [flakes[j], flakes[i]];
    }
    flakes.forEach((f, i) => f.idx = i);
  }

  function updateSnow(dt, t, speed) {
    for (const f of flakes) {
      f.y += speed * f.v * dt;
      f.x += (Math.sin(t * 0.6 + f.ph) * 0.006 + 0.002) * dt * (0.5 + f.depth * 0.8);   // drift + wind
      if (f.y > 1.03) { f.y = -0.03; f.x = Math.random() * 1.4 - 0.2; }
    }
  }

  /** off = parallax shift in px; flakes wrap around so panning never runs out of snow. */
  let BLUR = 0.05;                     // snow streak length (seconds of "shutter"), set from config
  function setMotionBlur(m) { BLUR = m && m.enabled === false ? 0 : 0.05 * (m?.strength ?? 1); }

  function drawSnow(c, w, h, t, count, depth, off, speed = 0) {
    const span = 1.4 * w;
    for (const f of flakes) {
      if (f.depth !== depth) continue;
      const on = clamp01(count - f.idx);
      if (on <= 0) continue;
      const x = (((f.x * w + off + 0.2 * w) % span) + span) % span - 0.2 * w;
      const y = f.y * h, r = f.r * h;
      const streak = speed * f.v * h * BLUR;              // motion blur: fast flakes stretch downward
      if (depth >= 1) {                                   // soft (out of focus) halo
        c.globalAlpha = (depth === 2 ? 0.16 : 0.1) * on;
        const hr = r * (depth === 2 ? 3 : 2), hry = hr + streak * 0.5;
        stamp(c, flakeSprite(2 * hry), x, y, hr, hry);
      }
      let a = [0.45, 0.65, 0.85][depth];
      if (depth === 0) a += 0.5 * Math.pow(Math.max(0, Math.sin(t * 2.3 + f.ph * 7)), 30);   // sparkle
      c.globalAlpha = a * on * (r / (r + streak * 0.35));  // longer streak = a bit fainter
      const ry = r + streak * 0.5;
      stamp(c, flakeSprite(2 * ry), x, y - streak * 0.5, r, ry);
    }
    c.globalAlpha = 1;
  }

  // ================= SKY + AURORA (2D fallback, only without WebGL) =================
  function drawSky(c, w, h, sky) {
    const g = c.createLinearGradient(0, 0, 0, h);
    sky.forEach((col, i) => g.addColorStop(i / (sky.length - 1), rgb(col)));
    c.fillStyle = g;
    c.fillRect(-0.5 * w, -0.3 * h, 3.5 * w, 1.6 * h);
  }

  const BANDS = [
    { y: 0.10, len: 0.46, color: [47, 224, 143], f: 4.6, s: 0.32, ph: 0.0, amp: 0.06, k: 1.0, wave: 0.42 },
    { y: 0.17, len: 0.40, color: [58, 200, 220], f: 3.4, s: -0.26, ph: 2.1, amp: 0.07, k: 0.85, wave: -0.33 },
    { y: 0.07, len: 0.34, color: [170, 80, 210], f: 6.1, s: 0.20, ph: 4.0, amp: 0.05, k: 0.4, wave: 0.28 }
  ];
  let auroraCanvas = null;
  function drawAurora(c, w, h, t, strength) {
    if (strength <= 0.01) return;
    const sc = 1 / 6, span = 2.0 * w;
    const aw = Math.ceil(span * sc), ah = Math.ceil(h * sc);
    if (!auroraCanvas) auroraCanvas = document.createElement('canvas');
    if (auroraCanvas.width !== aw || auroraCanvas.height !== ah) { auroraCanvas.width = aw; auroraCanvas.height = ah; }
    const o = auroraCanvas.getContext('2d');
    o.setTransform(1, 0, 0, 1, 0, 0); o.clearRect(0, 0, aw, ah); o.scale(sc, sc);
    o.globalCompositeOperation = 'lighter';
    const cols = 110, colW = span / cols;
    for (const b of BANDS) {
      const len = b.len * h, [r, g, bl] = b.color;
      const grad = o.createLinearGradient(0, 0, 0, len);
      grad.addColorStop(0, `rgba(${r},${g},${bl},0)`);
      grad.addColorStop(0.35, `rgba(${r},${g},${bl},0.22)`);
      grad.addColorStop(0.8, `rgba(${r},${g},${bl},0.85)`);
      grad.addColorStop(1, `rgba(${r},${g},${bl},0)`);
      o.fillStyle = grad;
      for (let i = 0; i < cols; i++) {
        const u = i / cols;
        const top = (b.y + Math.sin(u * b.f + t * b.s + b.ph) * b.amp) * h;
        const travel = Math.pow(0.5 + 0.5 * Math.sin(u * 7 - t * b.wave + b.ph), 1.6);
        o.globalAlpha = strength * b.k * travel * (0.55 + 0.45 * Math.sin(u * 2.6 + t * 0.17 + b.ph)) * 0.3;
        o.save(); o.translate(0, top); o.fillRect(i * colW, 0, colW * 4, len); o.restore();
      }
    }
    c.globalCompositeOperation = 'lighter';
    c.drawImage(auroraCanvas, -0.3 * w, 0, span, h);
    c.globalCompositeOperation = 'source-over';
  }

  // ================= HILLS + PINES =================
  function ridgeY(u, R) {
    const n = Math.sin(u * 6.28 * 1.3 + R.phase) * 0.6 + Math.sin(u * 6.28 * 3.1 + R.phase * 2) * 0.4;
    return R.base - R.amp * (0.5 + 0.5 * n);
  }
  function ridge(c, w, h, R, crest, body) {
    const g = c.createLinearGradient(0, (R.base - R.amp) * h, 0, (R.base + 0.1) * h);
    g.addColorStop(0, rgb(crest)); g.addColorStop(1, rgb(body));
    c.fillStyle = g;
    c.beginPath(); c.moveTo(-0.4 * w, h * 1.3);
    for (let i = 0; i <= 140; i++) { const u = -0.4 + 3.0 * i / 140; c.lineTo(u * w, ridgeY(u, R) * h); }
    c.lineTo(2.6 * w, h * 1.3); c.closePath(); c.fill();
  }
  const FAR = { base: 0.775, amp: 0.075, phase: 1.0 };
  const MID = { base: 0.835, amp: 0.055, phase: 2.4 };
  const NEAR = { base: 0.88, amp: 0.04, phase: 4.1 };

  const makePines = (n, smin, sr) => Array.from({ length: n }, () => ({ x: -0.35 + rand() * 2.9, s: smin + rand() * sr }));
  const PINES_FAR = makePines(80, 0.020, 0.028);
  const PINES_MID = makePines(34, 0.040, 0.040);

  function drawPines(c, w, h, pines, R, dark, lite) {
    for (const p of pines) {
      const ph = p.s * h, x = p.x * w, y = ridgeY(p.x, R) * h + ph * 0.04;
      for (let tier = 0; tier < 3; tier++) {
        const ty = y - ph * (0.12 + tier * 0.28), tw = ph * (0.36 - tier * 0.09);
        c.fillStyle = dark;                                  // shaded right half
        c.beginPath(); c.moveTo(x, ty - ph * 0.34); c.lineTo(x + tw, ty + ph * 0.12); c.lineTo(x - tw, ty + ph * 0.12); c.closePath(); c.fill();
        c.fillStyle = lite;                                  // lit left half
        c.beginPath(); c.moveTo(x, ty - ph * 0.34); c.lineTo(x - tw, ty + ph * 0.12); c.lineTo(x, ty + ph * 0.12); c.closePath(); c.fill();
      }
    }
  }

  // ================= SCHOOL (small 3D model, projected with perspective) =================
  // Footprint traced from the photos (meters, x right, z away from the viewer):
  // two wings opening toward us, a recessed notch in the inner corner, flat snowy
  // roofs and a box on the roof. Windows are wide two-pane bands on 3 floors.
  const SK = {
    H: 11.5, T: 13,                     // wall height, wing depth
    floorH: 3.6, bay: 4.3,              // floor height, window bay width
    cam: [0, 15, -68], look: [0, 4, 22],
    shift: 14,                          // how far the 3D camera moves with the parallax pan (m)
    light: [-0.55, 0.7, -0.45],         // light direction (front-left, above)
    concrete: [190, 184, 175]           // facade color (warm grey)
  };
  const add2 = (p, d, k = 1) => [p[0] + d[0] * k, p[1] + d[1] * k];
  const nrm2 = v => { const l = Math.hypot(v[0], v[1]); return [v[0] / l, v[1] / l]; };
  const nrm3 = v => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const smooth = (e0, e1, x) => { const k = clamp01((x - e0) / (e1 - e0)); return k * k * (3 - 2 * k); };
  const LIGHT = nrm3(SK.light);

  const SCHOOL = (() => {
    const C = [0, 36], EL = [-50, 4], ER = [50, 7];
    const uL = nrm2([EL[0] - C[0], EL[1] - C[1]]), uR = nrm2([ER[0] - C[0], ER[1] - C[1]]);
    const front = u => { const n = [u[1], -u[0]]; return n[1] > 0 ? [-n[0], -n[1]] : n; };
    const nL = front(uL), nR = front(uR), h = SK.T / 2;
    const isect = (p, d, q, e) => {
      const den = d[0] * e[1] - d[1] * e[0];
      return add2(p, d, ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / den);
    };
    const I = isect(add2(C, nL, h), uL, add2(C, nR, h), uR);       // inner corner
    const O = isect(add2(C, nL, -h), uL, add2(C, nR, -h), uR);     // outer (back) corner
    const PL = add2(I, uL, 7), PR = add2(I, uR, 7);                // flat face across the inner corner
    const foot = [add2(EL, nL, -h), O, add2(ER, nR, -h), add2(ER, nR, h), PR, PL, add2(EL, nL, h)];

    const inside = (p, poly) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, zi] = poly[i], [xj, zj] = poly[j];
        if ((zi > p[1]) !== (zj > p[1]) && p[0] < (xj - xi) * (p[1] - zi) / (zj - zi) + xi) c = !c;
      }
      return c;
    };
    const wallsOf = (poly, y0, y1, withWindows) => poly.map((a, i) => {
      const b = poly[(i + 1) % poly.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let n = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (inside(add2(mid, n, 0.5), poly)) n = [-n[0], -n[1]];        // make it point outward
      const wins = [];
      if (withWindows && len >= 6) {
        const nb = Math.max(1, Math.floor(len / SK.bay));
        for (let f = 0; f < 3; f++) {
          for (let k = 0; k < nb; k++) {
            wins.push({ u0: (k + 0.2) / nb, u1: (k + 0.8) / nb, y0: 1.25 + f * SK.floorH, y1: 2.75 + f * SK.floorH, th: 0.08 + rand() * 0.9 });
          }
        }
      }
      return { a, b, len, n: [n[0], 0, n[1]], y0, y1, wins, bays: withWindows ? Math.max(1, Math.floor(len / SK.bay)) : 0 };
    });
    const walls = wallsOf(foot, -8, SK.H, true);                   // walls go below ground = never floats
    // box on the roof, over the corner
    const R = add2(I, [0, 1], 11), bx = 9, bz = 5.5;
    const boxFoot = [[R[0] - bx, R[1] - bz], [R[0] + bx, R[1] - bz], [R[0] + bx, R[1] + bz], [R[0] - bx, R[1] + bz]];
    const boxWalls = wallsOf(boxFoot, SK.H, SK.H + 3.4, false);
    return { foot, walls, boxFoot, boxWalls };
  })();

  function camBasis(shift) {
    const P = [SK.cam[0] + shift, SK.cam[1], SK.cam[2]];
    const L = [SK.look[0] + shift * 0.35, SK.look[1], SK.look[2]];
    const f = nrm3([L[0] - P[0], L[1] - P[1], L[2] - P[2]]);
    const r = nrm3([f[2], 0, -f[0]]);
    const u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
    return { P, f, r, u };
  }
  function project(B, x, y, z) {
    const d = [x - B.P[0], y - B.P[1], z - B.P[2]], zc = dot3(d, B.f);
    return [dot3(d, B.r) / zc, -dot3(d, B.u) / zc];
  }
  // fit the model to a box once (camera centered)
  const FIT = (() => {
    const B = camBasis(0);
    let minX = 1e9, maxX = -1e9, maxY = -1e9;
    for (const p of SCHOOL.foot) for (const y of [0, SK.H]) {
      const q = project(B, p[0], y, p[1]);
      minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); maxY = Math.max(maxY, q[1]);
    }
    return { midX: (minX + maxX) / 2, span: maxX - minX, maxY };
  })();

  /** Screen box (layer coordinates) the school covers for a given camera x: only this is cached. */
  function schoolRect(w, h, cx, camX) {
    const S = Math.min(w * 0.5, h * 0.88), yb = 0.815 * h, k = S / FIT.span;
    const B = camBasis(-camX * SK.shift);
    let x0 = cx - S * 0.7, x1 = cx + S * 0.7, y0 = yb - S * 0.05, y1 = yb + S * 0.15;   // mist band
    for (const p of SCHOOL.foot.concat(SCHOOL.boxFoot)) for (const y of [-8, SK.H + 3.4]) {
      const q = project(B, p[0], y, p[1]);
      const X = cx + (q[0] - FIT.midX) * k, Y = yb + (q[1] - FIT.maxY) * k;
      x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
    }
    const pad = 0.02 * S + 4;
    return [x0 - pad, y0 - pad, x1 + pad, Math.min(y1, 1.2 * h) + pad];
  }

  function drawSchool(c, w, h, V, t, haze, cx, cam) {
    const S = Math.min(w * 0.5, h * 0.88), yb = 0.815 * h, k = S / FIT.span;   // smaller + lower = further away
    const m = k / 100;                                  // ~pixels per meter (for line widths)
    const B = camBasis(-cam.x * SK.shift);
    const scr = (x, y, z) => { const q = project(B, x, y, z); return [cx + (q[0] - FIT.midX) * k, yb + (q[1] - FIT.maxY) * k]; };
    const quad = pts => { c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.closePath(); };

    // light from the sky: brighter by day, cool at night, tinted by the horizon color
    const sky = V.sky[1], skyL = (sky[0] * 0.3 + sky[1] * 0.59 + sky[2] * 0.11) / 255;
    const hz = V.sky[V.sky.length - 1], hm = Math.max(hz[0], hz[1], hz[2], 1);
    const tint = hz.map(v => 0.62 + 0.38 * v / hm);
    const amb = 0.1 + 0.95 * skyL, dif = 0.1 + 1.1 * skyL;
    const aur = [30, 110, 90].map(v => v * V.aurora * 0.22);
    const lightCol = (base, n) => {
      const L = amb + dif * Math.max(0, dot3(n, LIGHT));
      const col = base.map((v, i) => Math.min(255, v * tint[i] * L + aur[i] * Math.max(0, -n[2] + 0.3)));
      return mix(col, haze, 0.24);                   // distance haze
    };
    const visible = W => {
      const mx = (W.a[0] + W.b[0]) / 2, mz = (W.a[1] + W.b[1]) / 2;
      return W.n[0] * (mx - B.P[0]) + W.n[2] * (mz - B.P[2]) < 0;
    };
    const dist = W => Math.hypot((W.a[0] + W.b[0]) / 2 - B.P[0], (W.a[1] + W.b[1]) / 2 - B.P[2]);
    const at = (W, u, y) => scr(W.a[0] + (W.b[0] - W.a[0]) * u, y, W.a[1] + (W.b[1] - W.a[1]) * u);

    const glass = mix(P.navy, [4, 8, 20], 0.4), glassTop = mix(glass, V.sky[0], 0.35);   // dark glass, sky reflection on top
    const warm = [255, 222, 186];

    function drawWall(W, base) {
      const col = lightCol(base, W.n);
      const pts = [at(W, 0, W.y0), at(W, 1, W.y0), at(W, 1, W.y1), at(W, 0, W.y1)];
      const gTop = at(W, 0.5, W.y1)[1], gFoot = at(W, 0.5, 0)[1];                       // ground level, not the hidden part
      const g = c.createLinearGradient(0, gTop, 0, gFoot);
      g.addColorStop(0, rgb(col)); g.addColorStop(1, rgb(mix(col, P.navy, 0.25)));    // a bit darker at the foot
      c.fillStyle = g; quad(pts); c.fill();
      if (W.bays > 1) {                                                               // concrete panel joints
        c.strokeStyle = rgba(mix(col, P.navy, 0.5), 0.35); c.lineWidth = Math.max(1, m * 0.12);
        c.beginPath();
        for (let i = 1; i < W.bays; i++) { const p0 = at(W, i / W.bays, W.y0), p1 = at(W, i / W.bays, W.y1); c.moveTo(...p0); c.lineTo(...p1); }
        c.stroke();
      }
      // windows: frame, glass (reflects the sky), mullion; lit ones turn on one by one
      const frame = rgb(mix(col, P.navy, 0.55));
      for (const win of W.wins) {
        const lit = smooth(win.th - 0.05, win.th + 0.05, V.windows);
        quad([at(W, win.u0, win.y1), at(W, win.u1, win.y1), at(W, win.u1, win.y0), at(W, win.u0, win.y0)]);
        c.fillStyle = frame; c.fill();
        const du = (win.u1 - win.u0) * 0.035, gy0 = win.y0 + 0.1, gy1 = win.y1 - 0.1, gm = gy1 - (gy1 - gy0) * 0.42;
        c.fillStyle = rgb(mix(mix(glass, warm, lit), haze, 0.15));
        quad([at(W, win.u0 + du, gm), at(W, win.u1 - du, gm), at(W, win.u1 - du, gy0), at(W, win.u0 + du, gy0)]); c.fill();
        c.fillStyle = rgb(mix(mix(glassTop, warm, lit), haze, 0.15));
        quad([at(W, win.u0 + du, gy1), at(W, win.u1 - du, gy1), at(W, win.u1 - du, gm), at(W, win.u0 + du, gm)]); c.fill();
        const um = (win.u0 + win.u1) / 2, m0 = at(W, um, gy0), m1 = at(W, um, gy1);
        c.strokeStyle = frame; c.lineWidth = Math.max(1, m * 0.18);
        c.beginPath(); c.moveTo(...m0); c.lineTo(...m1); c.stroke();
        if (lit > 0.02) {
          const p = at(W, um, (gy0 + gy1) / 2);
          glow(p[0], p[1], Math.abs(m0[1] - m1[1]) * 0.9, warm, lit * 0.35);
        }
      }
    }

    const roofFill = (poly, y) => {
      const col = mix(P.snow.map(v => Math.min(255, v * (0.35 + amb * 0.9) * tint[1])), haze, 0.15);
      quad(poly.map(p => scr(p[0], y, p[1])));
      c.fillStyle = rgb(col); c.fill();
    };

    const order = ws => ws.filter(visible).sort((p, q) => dist(q) - dist(p));
    for (const W of order(SCHOOL.walls)) drawWall(W, SK.concrete);
    roofFill(SCHOOL.foot, SK.H);
    // parapet edge + aurora rim light along the front roof edges
    for (const W of SCHOOL.walls.filter(visible)) {
      const p0 = at(W, 0, SK.H), p1 = at(W, 1, SK.H);
      c.strokeStyle = rgba(mix(P.snow.map(v => v * (0.35 + amb * 0.9)), haze, 0.3), 0.55); c.lineWidth = Math.max(1, m * 0.25);   // snow on the roof edge, lit like the roof
      c.beginPath(); c.moveTo(...p0); c.lineTo(...p1); c.stroke();
      if (V.aurora > 0.05) {
        c.strokeStyle = `rgba(90,235,190,${0.45 * V.aurora})`; c.lineWidth = Math.max(1, m * 0.2);
        c.beginPath(); c.moveTo(...p0); c.lineTo(...p1); c.stroke();
      }
    }
    for (const W of order(SCHOOL.boxWalls)) drawWall(W, SK.concrete.map(v => v * 0.92));
    roofFill(SCHOOL.boxFoot, SK.H + 3.4);

    // mist at the foot of the building
    const g = c.createLinearGradient(0, yb - S * 0.05, 0, yb + S * 0.03);
    g.addColorStop(0, rgba(haze, 0)); g.addColorStop(1, rgba(haze, 0.9));
    c.fillStyle = g;
    c.fillRect(cx - S * 0.7, yb - S * 0.05, S * 1.4, S * 0.2);
  }

  // ================= GROUND =================
  const SPARKLES = Array.from({ length: K.sparkles }, () => ({ x: -0.3 + rand() * 2.9, y: rand(), ph: rand() * 6.28, sp: 0.6 + rand() * 1.5 }));

  function drawGround(c, w, h, V, tint) {
    const top = (K.groundY - 0.03) * h;
    const g = c.createLinearGradient(0, top, 0, h);
    g.addColorStop(0, rgb(P.ground));
    g.addColorStop(1, rgb(mix(P.ground, P.navy, 0.22)));
    c.fillStyle = g;
    c.beginPath(); c.moveTo(-0.4 * w, h * 1.3);
    for (let i = 0; i <= 120; i++) { const u = -0.4 + 3.0 * i / 120; c.lineTo(u * w, groundY(u) * h); }
    c.lineTo(2.6 * w, h * 1.3); c.closePath(); c.fill();

    // sky color reflected on the snow + aurora glow on the snow
    c.save(); c.clip();
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = rgba(mix(tint, [255, 255, 255], 0.55), 1);
    c.fillRect(-0.4 * w, top, 3 * w, h);
    c.globalCompositeOperation = 'lighter';
    if (V.aurora > 0.02) {
      const ag = c.createLinearGradient(0, top, 0, h);
      ag.addColorStop(0, `rgba(60, 220, 170, ${0.22 * V.aurora})`);
      ag.addColorStop(1, 'rgba(60, 220, 170, 0)');
      c.fillStyle = ag;
      c.fillRect(-0.4 * w, top, 3 * w, h);
    }
    c.restore();
  }

  /** Glints on the snow (animated, so not part of the ground cache). */
  function drawSparkles(c, w, h, t) {
    c.save();
    c.globalCompositeOperation = 'lighter';
    c.fillStyle = '#ffffff';
    for (const s of SPARKLES) {
      const a = Math.pow(Math.max(0, Math.sin(t * s.sp + s.ph)), 24);
      if (a < 0.05) continue;
      const x = s.x * w, u = s.x, y = (groundY(u) + 0.01 + s.y * (1 - groundY(u))) * h;
      c.globalAlpha = a;
      c.fillRect(x - 1, y - 1, 2, 2);
      glow(x, y, h * 0.004, [255, 255, 255], a);
    }
    c.restore();
  }

  // ================= TREE =================
  const TIERS = [[0.00, 0.40, 0.20], [0.25, 0.70, 0.29], [0.50, 0.95, 0.38]];
  const LIGHTS = [];
  TIERS.forEach(([top, bottom, hw], tier) => {
    const rows = 3 + tier;
    for (let r = 1; r <= rows; r++) {
      const ny = top + (bottom - top) * (r / (rows + 0.6));
      const half = hw * ((ny - top) / (bottom - top)) * 0.85;
      const n = r + 1;
      for (let i = 0; i < n; i++) {
        const nx = n === 1 ? 0 : -half + (2 * half * i) / (n - 1);
        LIGHTS.push({ nx, ny, phase: rand() * 6.28, speed: 0.8 + rand() * 1.8, breathe: 0.2 + rand() * 0.4, color: LIGHTS.length % 3 });
      }
    }
  });
  // needles: short strokes pointing down and outward
  const NEEDLES = TIERS.map(([t0, t1, hw]) => {
    const n = Math.round(K.needles * hw * (t1 - t0) / 0.27), lite = [], dark = [];
    for (let i = 0; i < n; i++) {
      const ny = t0 + (t1 - t0) * Math.sqrt(rand());
      const half = hw * (ny - t0) / (t1 - t0);
      const nx = (rand() * 2 - 1) * half * 0.95;
      const len = 0.011 + rand() * 0.014, side = nx < 0 ? -1 : 1;
      const nd = { nx, ny, dx: side * (0.15 + rand() * 0.7) * len, dy: (0.45 + rand() * 0.5) * len };
      (nx < -half * 0.1 && rand() < 0.75 ? lite : dark).push(nd);
    }
    return { lite, dark };
  });

  /** One tier outline with a droopy, scalloped bottom edge. */
  function tierPath(c, cx, top, ts, t0, t1, hw) {
    const ay = top + ts * t0, by = top + ts * t1, L = cx - ts * hw, R = cx + ts * hw, n = 6;
    c.beginPath(); c.moveTo(cx, ay); c.lineTo(R, by);
    for (let k = 1; k <= n; k++) {
      const x0 = R - (k - 1) * (R - L) / n, x1 = R - k * (R - L) / n;
      c.quadraticCurveTo((x0 + x1) / 2, by + ts * 0.03, x1, by);
    }
    c.closePath();
  }

  // tree body (tiers, needles, shading) is static: drawn once into this canvas
  const TREE = { cv: null, key: '', x0: 0, y0: 0 };

  function drawTreeBody(c, cx, top, ts, brightness) {
    const dark = mix(P.green, P.navy, 0.55), midc = P.green, lite = mix(P.green, P.snow, 0.25);
    // trunk
    const tw = ts * 0.07, tyy = top + ts * 0.9;
    c.fillStyle = rgb(mix(P.trunk, P.snow, 0.12)); c.fillRect(cx - tw / 2, tyy, tw / 2, ts * 0.1);
    c.fillStyle = rgb(mix(P.trunk, P.navy, 0.45)); c.fillRect(cx, tyy, tw / 2, ts * 0.1);

    // tiers: bottom first, so upper tiers sit in front
    for (let i = TIERS.length - 1; i >= 0; i--) {
      const [t0, t1, hw] = TIERS[i];
      const L = cx - ts * hw, by = top + ts * t1;
      c.save();
      tierPath(c, cx, top, ts, t0, t1, hw);
      c.fillStyle = rgb(dark); c.fill();
      c.clip();
      // lit left side
      const lg = c.createLinearGradient(L, 0, cx + ts * 0.05, 0);
      lg.addColorStop(0, rgb(lite)); lg.addColorStop(1, rgb(midc));
      c.fillStyle = lg; c.fillRect(L - ts * 0.05, top + ts * t0 - 2, cx - L + ts * 0.05, ts * (t1 - t0) + ts * 0.05);
      // needles
      c.lineWidth = Math.max(1, ts * 0.003); c.lineCap = 'round';
      for (const [list, col] of [[NEEDLES[i].dark, rgba(mix(P.green, P.navy, 0.7), 0.3)], [NEEDLES[i].lite, rgba(mix(P.green, P.snow, 0.42), 0.2)]]) {
        c.strokeStyle = col; c.beginPath();
        for (const n of list) { const x = cx + n.nx * ts, y = top + n.ny * ts; c.moveTo(x, y); c.lineTo(x + n.dx * ts, y + n.dy * ts); }
        c.stroke();
      }
      // warm light from the fairy lights inside the branches
      if (brightness > 0) {
        const my = top + ts * (t0 + t1) / 2, rr = ts * hw * 1.1;
        const wg = c.createRadialGradient(cx, my, 0, cx, my, rr);
        wg.addColorStop(0, `rgba(255,170,140,${0.16 * brightness})`); wg.addColorStop(1, 'rgba(255,170,140,0)');
        c.globalCompositeOperation = 'lighter'; c.fillStyle = wg;
        c.fillRect(cx - rr, my - rr, rr * 2, rr * 2);
        c.globalCompositeOperation = 'source-over';
      }
      // shade at the bottom of the tier (ambient occlusion)
      const sg = c.createLinearGradient(0, by - ts * 0.09, 0, by + ts * 0.03);
      sg.addColorStop(0, 'rgba(4,10,28,0)'); sg.addColorStop(1, 'rgba(4,10,28,0.45)');
      c.fillStyle = sg; c.fillRect(L - 4, by - ts * 0.09, ts * hw * 2 + 8, ts * 0.13);
      c.restore();
      // rim lights: cool on the left slope, warm on the right
      c.lineWidth = Math.max(1, ts * 0.006);
      c.strokeStyle = rgba(P.snow, 0.28);
      c.beginPath(); c.moveTo(cx, top + ts * t0); c.lineTo(L, by); c.stroke();
      c.strokeStyle = `rgba(255,190,160,${0.22 * brightness})`;
      c.beginPath(); c.moveTo(cx, top + ts * t0); c.lineTo(cx + ts * hw, by); c.stroke();
    }
  }

  function drawTree(c, w, h, t, V, cx) {
    const fade = V.tree, brightness = V.lights;
    if (fade <= 0.01) return;
    const ts = Math.min(h * 0.58, w * 0.85) * V.treeScale;
    const base = groundY(cx / w) * h + h * 0.012, top = base - ts;

    // light thrown by the tree: glow around it and a colored pool on the snow
    if (brightness > 0) {
      const b = brightness * fade * GLOW;
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = Math.min(1, 0.16 * b);
      stamp(c, radialSprite('treeGlow', [[0, [255, 225, 215], 1], [1, [255, 225, 215], 0]], 256), cx, top + ts * 0.55, ts * 0.95);
      c.globalAlpha = Math.min(1, 0.32 * b);
      stamp(c, radialSprite('treePool', [[0, [255, 110, 120], 1], [0.5, [90, 230, 150], 0.47], [1, [90, 230, 150], 0]], 256), cx, base, ts * 0.85, ts * 0.85 * 0.2);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
    }

    // body from the cache (redrawn only when size, position or light level changes)
    const pad = ts * 0.06 + 4;
    const x0 = cx - ts * 0.4 - pad, y0 = top - pad, x1 = cx + ts * 0.4 + pad, y1 = base + ts * 0.05 + pad;
    const key = `${w}x${h}|${ts.toFixed(1)}|${cx.toFixed(1)}|${top.toFixed(1)}|${Math.round(brightness * 100)}`;
    if (TREE.key !== key) {
      TREE.renders = (TREE.renders || 0) + 1;
      if (!TREE.cv) TREE.cv = document.createElement('canvas');
      const tw = Math.max(1, Math.ceil(x1 - x0)), th = Math.max(1, Math.ceil(y1 - y0));
      ensureSize(TREE.cv, tw, th);
      const tc = TREE.cv.getContext('2d');
      tc.setTransform(1, 0, 0, 1, 0, 0); tc.clearRect(0, 0, TREE.cv.width, TREE.cv.height);
      tc.setTransform(1, 0, 0, 1, -x0, -y0);
      drawTreeBody(tc, cx, top, ts, brightness);
      TREE.key = key; TREE.x0 = x0; TREE.y0 = y0; TREE.w = tw; TREE.h = th;
    }
    c.globalAlpha = fade;
    c.drawImage(TREE.cv, 0, 0, TREE.w, TREE.h, TREE.x0, TREE.y0, TREE.w, TREE.h);

    // star: warm white (no gold), glowing
    const sr = ts * 0.048, sy = top - ts * 0.005 - sr * 0.6;
    // smooth glow: wide soft halo + bright core + soft horizontal/vertical glare
    const sb = fade * (0.7 + 0.3 * brightness) * (0.9 + 0.1 * Math.sin(t * 1.3));   // slow breathing
    const haloSpr = radialSprite('starHalo', [[0, [255, 246, 236], 1], [0.35, [255, 236, 220], 0.35], [1, [255, 236, 220], 0]], 256);
    const halo = (r, a, sx = 1, sy2 = 1) => { c.globalAlpha = Math.min(1, a * fade); stamp(c, haloSpr, cx, sy, r * sx, r * sy2); };
    c.globalCompositeOperation = 'lighter';
    halo(sr * 7, 0.22 * sb);                 // wide soft light
    halo(sr * 2.4, 0.55 * sb);               // bright core
    halo(sr * 6, 0.28 * sb, 1, 0.1);         // horizontal glare
    halo(sr * 4, 0.22 * sb, 0.1, 1);         // vertical glare
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = fade;
    const sf = c.createRadialGradient(cx, sy, 0, cx, sy, sr);
    sf.addColorStop(0, '#ffffff'); sf.addColorStop(1, rgb(mix(P.text, [255, 214, 196], 0.4)));
    c.fillStyle = sf;
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 5, rad = i % 2 === 0 ? sr : sr * 0.45;
      c.lineTo(cx + Math.cos(ang) * rad, sy + Math.sin(ang) * rad);
    }
    c.closePath(); c.fill();
    glow(cx, sy, sr * 1.3, P.text, 0.8 * fade);

    // fairy lights: twinkle + slow breathing, halos spill onto the branches
    if (brightness > 0) {
      let prevA = fade;                                   // (the spill used to inherit the previous light's alpha; kept for the same look)
      for (const L of LIGHTS) {
        const s = 0.5 + 0.5 * Math.sin(t * L.speed + L.phase);
        const br = 1 - L.breathe * (0.5 + 0.5 * Math.sin(t * 0.4 + L.phase * 2));
        const a = brightness * (0.2 + 0.8 * s * s) * br * fade;
        const x = cx + L.nx * ts, y = top + L.ny * ts, rr = ts * 0.014;
        const col = P.lights[L.color];
        c.globalCompositeOperation = 'lighter';           // soft light spill on the branches
        c.globalAlpha = Math.min(1, a * 0.3 * GLOW) * prevA;
        stamp(c, radialSprite('light' + L.color, [[0, col, 1], [0.3, col, 0.3], [1, col, 0]], 64), x, y, rr * 4.5);
        c.globalCompositeOperation = 'source-over';
        c.fillStyle = rgb(col);
        c.globalAlpha = Math.min(1, a * 1.2);
        c.beginPath(); c.arc(x, y, rr * 0.95, 0, 6.2832); c.fill();
        c.fillStyle = rgb(mix(col, [255, 255, 255], 0.7));    // hot center
        c.globalAlpha = Math.min(1, a);
        c.beginPath(); c.arc(x, y, rr * 0.4, 0, 6.2832); c.fill();
        prevA = Math.min(1, a);
        glow(x, y, rr * 1.8, col, a);
      }
    }
    c.globalAlpha = 1;
  }

  // ================= LED MOTIFS (street lamp decorations) =================
  // Each motif = list of lines (points in a -1..1 box) + LED color. A new one is
  // picked every time recess starts.
  const arc = (cx, cy, r, a0, a1, n = 16) => Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + (a1 - a0) * i / n; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
  const starPts = (cx, cy, r, inner = 0.42) => {
    const p = [];
    for (let i = 0; i <= 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * inner : r; p.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]); }
    return p;
  };
  const WARM = [255, 241, 222], ICE = [190, 226, 255];
  const MOTIFS = [
    { name: 'star', col: WARM, lines: [starPts(0, 0, 1), starPts(0, 0, 0.55)] },
    { name: 'snowflake', col: ICE, lines: (() => {
        const L = [];
        for (let k = 0; k < 6; k++) {
          const a = k * Math.PI / 3, d = [Math.cos(a), Math.sin(a)];
          L.push([[0, 0], [d[0], d[1]]]);
          for (const sgn of [-1, 1]) {
            const b = a + sgn * Math.PI / 4, m = 0.55;
            L.push([[d[0] * m, d[1] * m], [d[0] * m + Math.cos(b) * 0.32, d[1] * m + Math.sin(b) * 0.32]]);
          }
        }
        return L;
      })() },
    { name: 'comet', col: WARM, lines: [starPts(-0.45, -0.45, 0.5),
        arc(0.55, -0.9, 1.15, 2.0, 2.75, 10), arc(0.75, -0.75, 1.1, 2.1, 2.7, 10), arc(0.95, -0.55, 1.05, 2.25, 2.65, 10)] },
    { name: 'bell', col: WARM, lines: [[[-0.75, 0.55], [-0.55, 0.35], [-0.5, -0.25]].concat(arc(0, -0.25, 0.5, Math.PI, 2 * Math.PI, 12)).concat([[0.5, -0.25], [0.55, 0.35], [0.75, 0.55], [-0.75, 0.55]]),
        arc(0, 0.68, 0.14, 0, 2 * Math.PI, 8), [[0, -0.75], [0, -0.95]]] },
    { name: 'tree', col: [200, 255, 220], lines: [[[0, -0.95], [-0.35, -0.35], [-0.15, -0.35], [-0.55, 0.25], [-0.25, 0.25], [-0.75, 0.85], [0.75, 0.85], [0.25, 0.25], [0.55, 0.25], [0.15, -0.35], [0.35, -0.35], [0, -0.95]],
        [[-0.1, 0.85], [-0.1, 1.0], [0.1, 1.0], [0.1, 0.85]]] },
    { name: 'moon', col: ICE, lines: [arc(0, 0, 0.9, 0.9, 5.38, 20).concat(arc(0.4, 0, 0.72, 4.95, 1.35, 16)),   // crescent: outer arc, then inner arc back
        starPts(0.55, -0.55, 0.28)] }
  ];
  let motif = Math.floor(Math.random() * MOTIFS.length), lastPan = 0;
  let forceFlick = false, flickUntil = -1;          // debug: flicker the lamp now
  const nextMotif = () => { motif = (motif + 1) % MOTIFS.length; return MOTIFS[motif].name; };
  const flicker = () => { forceFlick = true; };

  /** Draw an LED motif: soft glow, thin wire, and little LED dots along the lines. */
  function drawMotif(c, M, x, y, r, t) {
    const pts = M.lines.map(line => line.map(([px, py]) => [x + px * r, y + py * r]));
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.globalCompositeOperation = 'lighter';
    c.strokeStyle = rgba(M.col, 0.22); c.lineWidth = r * 0.28;          // glow
    for (const L of pts) { c.beginPath(); L.forEach((p, i) => i ? c.lineTo(...p) : c.moveTo(...p)); c.stroke(); }
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = rgba(M.col, 0.85); c.lineWidth = Math.max(1, r * 0.06);   // LED strip
    for (const L of pts) { c.beginPath(); L.forEach((p, i) => i ? c.lineTo(...p) : c.moveTo(...p)); c.stroke(); }
    let n = 0;
    c.fillStyle = '#ffffff';
    for (const L of pts) {
      for (let i = 1; i < L.length; i++) {
        const [x0, y0] = L[i - 1], [x1, y1] = L[i];
        const steps = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / (r * 0.2)));
        for (let k = 0; k < steps; k++) {
          const px = x0 + (x1 - x0) * k / steps, py = y0 + (y1 - y0) * k / steps;
          const a = 0.7 + 0.3 * Math.sin(t * 3 - n * 0.5);              // gentle chasing sparkle
          c.globalAlpha = a;
          c.beginPath(); c.arc(px, py, Math.max(0.8, r * 0.045), 0, 6.2832); c.fill();
          glow(px, py, r * 0.09, M.col, a * 0.6);
          n++;
        }
      }
    }
    c.globalAlpha = 1;
  }

  // ================= RECESS PROPS: ping pong table, bench, lamp post =================
  function drawProps(c, w, h, t, V) {
    const X = K.propsX * w, gy = groundY(K.propsX) * h, u = h;     // sizes scale with height
    const snow = rgb(P.snow), shadow = 'rgba(10,20,45,0.28)';
    const lampOn = 0.55 + 0.45 * Math.max(V.windows, 0.3);

    // lamp post (behind, right)
    const LX = X + 0.46 * u, LB = gy - 0.012 * u, LT = LB - 0.29 * u;
    c.fillStyle = shadow; c.beginPath(); c.ellipse(LX, LB + 0.004 * u, 0.02 * u, 0.005 * u, 0, 0, 6.28); c.fill();
    c.fillStyle = '#2a3346'; c.fillRect(LX - 0.0045 * u, LT, 0.009 * u, LB - LT);
    c.fillStyle = '#3a4560'; c.fillRect(LX - 0.0045 * u, LT, 0.003 * u, LB - LT);
    c.strokeStyle = '#2a3346'; c.lineWidth = 0.007 * u;
    c.beginPath(); c.moveTo(LX, LT + 0.01 * u); c.quadraticCurveTo(LX, LT - 0.02 * u, LX - 0.05 * u, LT - 0.012 * u); c.stroke();
    const HX = LX - 0.055 * u, HY = LT - 0.005 * u;                // lamp head (HY = lens, light goes DOWN)
    c.fillStyle = '#20283a';
    c.beginPath(); c.moveTo(HX - 0.024 * u, HY); c.lineTo(HX + 0.024 * u, HY);
    c.quadraticCurveTo(HX + 0.02 * u, HY - 0.016 * u, HX, HY - 0.017 * u);
    c.quadraticCurveTo(HX - 0.02 * u, HY - 0.016 * u, HX - 0.024 * u, HY); c.closePath(); c.fill();
    // a little lumpy snow on the hood, tinted by the sky light (so it reads as snow, not a light)
    const capCol = mix(P.snow, V.sky[V.sky.length - 1], 0.45);
    c.fillStyle = rgb(mix(capCol, P.navy, 0.35));                       // shadow under the snow
    c.beginPath(); c.ellipse(HX, HY - 0.0145 * u, 0.0135 * u, 0.0022 * u, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = rgb(capCol);
    for (const [dx, rx, ry] of [[-0.007, 0.007, 0.0032], [0.002, 0.008, 0.004], [0.009, 0.005, 0.0026]]) {
      c.beginPath(); c.ellipse(HX + dx * u, HY - 0.0165 * u, rx * u, ry * u, 0, Math.PI, 0); c.fill();
    }

    // bench (behind, left)
    const BX = X - 0.30 * u, BG = groundY(K.propsX - 0.3 * u / w) * h - 0.01 * u, BW = 0.13 * u;
    c.fillStyle = shadow; c.beginPath(); c.ellipse(BX, BG + 0.003 * u, BW * 1.05, 0.008 * u, 0, 0, 6.28); c.fill();
    c.fillStyle = '#26262e';
    for (const lx of [-0.8, 0.8]) c.fillRect(BX + lx * BW - 0.004 * u, BG - 0.045 * u, 0.008 * u, 0.045 * u);
    const wood = '#5b3a31', woodD = '#432a24';
    c.fillStyle = woodD; c.fillRect(BX - BW, BG - 0.05 * u, BW * 2, 0.008 * u);              // seat front
    c.fillStyle = wood;
    c.beginPath(); c.moveTo(BX - BW, BG - 0.05 * u); c.lineTo(BX + BW, BG - 0.05 * u); c.lineTo(BX + BW * 0.96, BG - 0.062 * u); c.lineTo(BX - BW * 0.96, BG - 0.062 * u); c.closePath(); c.fill();
    c.fillStyle = woodD; c.fillRect(BX - BW * 0.96, BG - 0.1 * u, BW * 1.92, 0.022 * u);     // backrest
    c.fillStyle = snow;
    c.fillRect(BX - BW * 0.97, BG - 0.068 * u, BW * 1.94, 0.007 * u);
    c.fillRect(BX - BW * 0.97, BG - 0.105 * u, BW * 1.94, 0.006 * u);

    // ping pong table
    const ty = gy - 0.10 * u, hw = 0.21 * u, dep = 0.045 * u, sk = 0.02 * u;
    const FL = [X - hw, ty], FR = [X + hw, ty], BR = [X + hw * 0.9 + sk, ty - dep], BL = [X - hw * 0.9 + sk, ty - dep];
    c.fillStyle = shadow; c.beginPath(); c.ellipse(X + sk * 0.5, gy + 0.004 * u, hw * 1.05, 0.018 * u, 0, 0, 6.28); c.fill();
    for (const lx of [-0.55, 0.55]) {                                // concrete legs
      const x0 = X + lx * hw;
      c.fillStyle = '#7f8796'; c.fillRect(x0 - 0.022 * u, ty, 0.044 * u, gy - ty);
      c.fillStyle = '#5d6473'; c.fillRect(x0, ty, 0.022 * u, gy - ty);
    }
    c.fillStyle = '#1d4a66'; c.fillRect(FL[0], ty, hw * 2, 0.014 * u);                     // table edge
    c.fillStyle = '#2b6a8c';                                                               // top surface
    c.beginPath(); c.moveTo(...FL); c.lineTo(...FR); c.lineTo(...BR); c.lineTo(...BL); c.closePath(); c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = Math.max(1, 0.0025 * u);
    c.stroke();
    c.beginPath(); c.moveTo((FL[0] + BL[0]) / 2, ty - dep / 2); c.lineTo((FR[0] + BR[0]) / 2, ty - dep / 2); c.stroke();
    c.fillStyle = 'rgba(244,248,255,0.55)';                                                // light snow dusting
    c.beginPath(); c.moveTo(FL[0] + hw * 0.05, ty - dep * 0.1); c.lineTo(X - hw * 0.15, ty - dep * 0.1); c.lineTo(X - hw * 0.25 + sk, ty - dep * 0.9); c.lineTo(BL[0] + hw * 0.05, ty - dep * 0.9); c.closePath(); c.fill();
    c.beginPath(); c.moveTo(X + hw * 0.35, ty - dep * 0.1); c.lineTo(FR[0] - hw * 0.05, ty - dep * 0.1); c.lineTo(BR[0] - hw * 0.05, ty - dep * 0.9); c.lineTo(X + hw * 0.3 + sk, ty - dep * 0.9); c.closePath(); c.fill();
    c.strokeStyle = snow; c.lineWidth = 0.007 * u; c.lineCap = 'round';                   // snow on the front lip
    c.beginPath(); c.moveTo(FL[0] + 0.01 * u, ty); c.lineTo(FR[0] - 0.01 * u, ty); c.stroke();
    // net
    const nh = 0.022 * u;
    c.fillStyle = 'rgba(20,25,35,0.85)';
    c.beginPath(); c.moveTo(X, ty); c.lineTo(X + sk, ty - dep); c.lineTo(X + sk, ty - dep - nh); c.lineTo(X, ty - nh); c.closePath(); c.fill();
    c.strokeStyle = '#ffffff'; c.lineWidth = Math.max(1, 0.003 * u);
    c.beginPath(); c.moveTo(X, ty - nh); c.lineTo(X + sk, ty - dep - nh); c.stroke();

    // lamp flicker: now and then (about every 7 s, 40% of the time) a short stutter
    const fc = Math.floor(t / 7), fph = t - fc * 7;
    const fr = (Math.sin(fc * 12.9898) * 43758.5453) % 1;
    let lamp = lampOn;
    if (forceFlick) { flickUntil = t + 0.8; forceFlick = false; }
    if ((Math.abs(fr) > 0.6 && fph < 0.55) || t < flickUntil) lamp *= Math.sin(t * 47) * Math.sin(t * 31) > 0 ? 1 : 0.2;

    // lamp light, soft like the tree. Each glow is a radial gradient whose outer circle
    // touches the lens from below, so it fades out on ALL sides (no hard edges, nothing above).
    const downGlow = (R, sx, a0, a1) => {
      c.save(); c.translate(HX, HY); c.scale(sx, 1);
      const gg = c.createRadialGradient(0, 0.004 * u, 0, 0, R, R);
      gg.addColorStop(0, `rgba(255,238,224,${a0})`); gg.addColorStop(0.3, `rgba(255,232,215,${a1})`); gg.addColorStop(1, 'rgba(255,232,215,0)');
      c.fillStyle = gg; c.fillRect(-R, 0, 2 * R, 2 * R);
      c.restore();
    };
    c.globalCompositeOperation = 'lighter';
    downGlow((gy - HY) * 0.62, 0.55, 0.45 * lamp, 0.16 * lamp);          // soft beam toward the ground
    downGlow(0.12 * u, 1.5, 0.18 * lamp * GLOW / 1.8, 0.07 * lamp);       // warm ambient around the lamp
    downGlow(0.03 * u, 1.2, 0.6 * lamp, 0.25 * lamp);                    // bright spot under the lens
    c.save(); c.translate(HX, gy); c.scale(1, 0.2);                       // pool of light on the snow
    const pg = c.createRadialGradient(0, 0, 0, 0, 0, 0.26 * u);
    pg.addColorStop(0, `rgba(255,236,220,${0.45 * lamp})`); pg.addColorStop(0.5, `rgba(255,232,215,${0.15 * lamp})`); pg.addColorStop(1, 'rgba(255,232,215,0)');
    c.fillStyle = pg; c.fillRect(-0.3 * u, -0.3 * u, 0.6 * u, 0.6 * u);
    c.restore();
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = rgb(mix(mix(P.text, [255, 255, 255], 0.5), [90, 95, 110], 1 - lamp));   // lens (dims when it flickers)
    c.beginPath(); c.ellipse(HX, HY, 0.019 * u, 0.0028 * u, 0, 0, Math.PI); c.fill();
    glow(HX, HY + 0.008 * u, 0.007 * u, P.text, 0.45 * lamp);          // small, below the lens = no bloom above

    // Swiss-style December LED motif fixed to the pole under the light
    drawMotif(c, MOTIFS[motif], LX, LT + 0.085 * u, 0.05 * u, t);
  }

  // ================= FRAME =================
  /** Draw one frame. V = blended visual state from app.js. */
  function draw(ctx, w, h, t, V) {
    aux(w, h);
    const cam = cameraAt(t, V.pan || 0, V.zoom || 0);
    if ((V.pan || 0) > 0.02 && lastPan <= 0.02) motif = (motif + 1 + Math.floor(Math.random() * (MOTIFS.length - 1))) % MOTIFS.length;
    lastPan = V.pan || 0;
    const horizon = V.sky[V.sky.length - 1];
    // atmospheric haze: far = closer to the sky color, near = whiter
    const farB = mix(horizon, P.snow, 0.20), farC = mix(horizon, P.snow, 0.34);
    const midB = mix(horizon, P.snow, 0.38), midC = mix(horizon, P.snow, 0.52);
    const nearB = mix(horizon, P.snow, 0.56), nearC = mix(horizon, P.snow, 0.72);
    const wide = w / h > 1.0;
    const treeX = (wide ? LAY.treeX : 0.5) * w, schoolX = (wide ? LAY.schoolX : 0.5) * w;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (GL) {
      ctx.clearRect(0, 0, w, h);
      ex.setTransform(1, 0, 0, 1, 0, 0); ex.fillStyle = '#000'; ex.fillRect(0, 0, E.width, E.height);
    } else {
      layer(ctx, w, h, cam, K.px.sky, () => drawSky(ctx, w, h, V.sky));
      layer(ctx, w, h, cam, K.px.aurora, () => drawAurora(ctx, w, h, t, V.aurora));
      drawSnow(ctx, w, h, t, V.snowCount, 0, cam.x * K.px.farSnow * w, V.snowSpeed);
    }

    // static layers come from caches (see cachedLayer); keys say when they must be redrawn
    const keyBase = `${w}x${h}|${GL ? 1 : 0}|${horizon.map(Math.round)}`;

    // far hills: cached at low resolution, then stretched = soft focus
    cachedLayer(ctx, w, h, cam, K.px.far, CACHE.far, keyBase, (FAR.base - FAR.amp - 0.1) * h, K.farBlurRes, c => {
      ridge(c, w, h, FAR, farC, farB);
      drawPines(c, w, h, PINES_FAR, FAR, rgb(mix(farB, P.navy, 0.32)), rgb(mix(farB, P.navy, 0.2)));
    });

    // school: its 3D view follows the camera, so the camera x is part of the key (in small steps)
    const qx = Math.round(cam.x / 0.0025) * 0.0025;
    const schoolKey = `${keyBase}|${V.sky[0].map(Math.round)}|${V.sky[1].map(Math.round)}|${V.aurora.toFixed(2)}|${V.windows.toFixed(3)}|${qx.toFixed(4)}|${schoolX.toFixed(1)}`;
    cachedLayer(ctx, w, h, cam, K.px.school, CACHE.school, schoolKey, 0, 1,
      c => drawSchool(c, w, h, V, t, mix(farB, midB, 0.5), schoolX, { x: qx }), schoolRect(w, h, schoolX, qx));
    cachedLayer(ctx, w, h, cam, K.px.mid, CACHE.mid, keyBase, (MID.base - MID.amp - 0.1) * h, 1, c => {
      ridge(c, w, h, MID, midC, midB);
      drawPines(c, w, h, PINES_MID, MID, rgb(mix(midB, P.navy, 0.45)), rgb(mix(midB, P.navy, 0.25)));
    });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawSnow(ctx, w, h, t, V.snowCount, 1, cam.x * K.px.midSnow * w, V.snowSpeed);
    cachedLayer(ctx, w, h, cam, K.px.near, CACHE.near, keyBase, (NEAR.base - NEAR.amp - 0.02) * h, 1,
      c => ridge(c, w, h, NEAR, nearC, nearB));
    cachedLayer(ctx, w, h, cam, K.px.ground, CACHE.ground, `${keyBase}|${V.aurora.toFixed(2)}`, (K.groundY - 0.05) * h, 1,
      c => drawGround(c, w, h, V, horizon));
    layer(ctx, w, h, cam, K.px.ground, () => {
      drawSparkles(ctx, w, h, t);
      const sx = K.propsX * w + cam.x * w;                  // only draw props when near the screen
      if (sx > -0.6 * w && sx < 1.6 * w) drawProps(ctx, w, h, t, V);
      drawTree(ctx, w, h, t, V, treeX);
    });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawSnow(ctx, w, h, t, V.snowCount, 2, cam.x * K.px.front * w, V.snowSpeed);
  }

  const stats = () => ({ ...Object.fromEntries(Object.entries(CACHE).map(([k, C]) => [k, C.renders || 0])), tree: TREE.renders || 0 });
  return { stats, nextMotif, flicker, setColors, setLighting, setMotionBlur, setLayout, setCamera, setGL, cameraAt, camera, emissive, initSnow, updateSnow, draw, hexRgb };
})();
