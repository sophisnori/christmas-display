/* ==================================================================
   app.js : the conductor.
   1. load ../config.json
   2. work out which time slot / scene is active (real or fake time)
   3. update text, board size, background video
   4. run the animation loop (canvas) and a 1-second clock tick

   Dev helpers (add to the URL):
     ?scene=recess      force a scene
     ?time=15:10        pretend it is 15:10 (clock keeps running from there)
     ?windowed          show the mouse cursor (for testing)
   ================================================================== */

(async function main() {
  const params = new URLSearchParams(location.search);
  if (params.has('windowed')) document.body.classList.add('windowed');

  // double-click toggles fullscreen (kiosk mode is already fullscreen)
  document.addEventListener('dblclick', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  });

  // Load config.json. Browsers block this when the page is opened as a plain file
  // (file://), so show a clear message instead of a blank screen.
  let cfg;
  try {
    cfg = await (await fetch('../config.json', { cache: 'no-store' })).json();
  } catch (err) {
    document.body.style.cssText = 'background:#0a1633;color:#fff4ea;font:200 3vh/1.5 sans-serif;padding:6vh';
    document.body.innerHTML = '<h1 style="font-weight:200">Could not load config.json</h1>' +
      '<p>Open this page through a local server, not by double-clicking the file.</p>' +
      '<p>Double-click <b>start.bat</b> in the project folder, or run:<br><code>python -m http.server 8765</code><br>' +
      'then open <code>http://localhost:8765/html/index.html</code></p>';
    return;
  }

  // ---------- apply colors from config to CSS variables ----------
  const root = document.documentElement.style;
  root.setProperty('--bg', cfg.colors.background);
  root.setProperty('--panel', cfg.colors.panel);
  root.setProperty('--text', cfg.colors.text);
  root.setProperty('--text-dim', cfg.colors.textDim);
  root.setProperty('--red', cfg.colors.red);

  // ---------- grab the page elements ----------
  const $ = id => document.getElementById(id);
  const el = {
    scene: $('scene'), canvas: $('canvas'), gl: $('glcanvas'), video: $('bgvideo'), dim: $('dim'),
    text: $('text'), l1: $('line1'), l2: $('line2'), l3: $('line3'),
    rtext: $('rtext'), r1: $('r1'), r2: $('r2'), r3: $('r3'), r4: $('r4'),
    board: $('board'), app: $('app')
  };
  const ctx = el.canvas.getContext('2d');

  // ================= VISUAL STATE (what is drawn right now) =================
  // V holds numbers (sky colors, light brightness, aurora strength, ...). When the
  // scene changes we only change the TARGET; V glides toward it every frame.
  // That glide is the transition animation between time slots.
  Scenes.setColors(cfg.colors);
  Scenes.setLayout(cfg.layout);
  Scenes.setCamera(cfg.camera);
  Scenes.setLighting(cfg.lighting);
  Scenes.setMotionBlur(cfg.motionBlur);
  const MB = cfg.motionBlur || {};
  let MB_ON = MB.enabled !== false;
  const MB_STRENGTH = MB.strength ?? 1;
  let meteorAt = -1e9;                              // debug: time of a forced shooting star
  let prevCamX = null;

  // WebGL background (falls back to 2D drawing if unavailable)
  const GL_SCALE = cfg.gl?.scale ?? 1;              // render size vs screen: lower = lighter on the GPU
  let glOn = false;
  setGL((cfg.gl?.enabled ?? true) && GLBG.init(el.gl));
  el.gl.addEventListener('webglcontextlost', e => { e.preventDefault(); setGL(false); });
  // WebGL on: GL canvas shows everything (2D canvas is only its input). Off: plain 2D.
  function setGL(on) {
    glOn = on; Scenes.setGL(on);
    el.gl.style.display = on ? 'block' : 'none';
    el.canvas.style.visibility = on ? 'hidden' : 'visible';
    document.getElementById('vignette').style.display = on ? 'none' : 'block';
  }
  let snowT = 0;                                    // snow clock for the shader
  const sceneList = Object.values(cfg.scenes).filter(sc => typeof sc === 'object');
  Scenes.initSnow(Math.ceil(Math.max(...sceneList.map(sc => sc.snow.count)) * 1.7));   // room for heavy real snow
  let weatherMul = 1;                               // real weather: more snow when it snows
  const TRANSITION_S = cfg.transitionSeconds ?? 3;     // about how long a change takes

  function targetOf(sc) {
    return {
      sky: sc.sky.map(Scenes.hexRgb),
      lights: sc.lights, tree: sc.tree ? 1 : 0, treeScale: sc.treeScale || 1,
      dim: sc.dim || 0, aurora: sc.aurora || 0, windows: sc.windows ?? 0.3, pan: sc.pan || 0, zoom: sc.zoom || 0,
      snowSpeed: sc.snow.speed, snowCount: sc.snow.count * weatherMul
    };
  }
  let V = null, target = null, panVel = 0;
  const PAN_SPEED = cfg.recessCamera?.speed ?? 1.3;   // camera move to the ping pong table

  /** Move every number in V a bit closer to its target (smooth ease-out). */
  function easeVisual(dt) {
    const k = 1 - Math.exp(-dt / (TRANSITION_S / 3));
    // camera pan uses a spring = smooth start AND smooth stop
    const acc = PAN_SPEED * PAN_SPEED * (target.pan - V.pan) - 2 * PAN_SPEED * panVel;
    panVel += acc * dt; V.pan += panVel * dt;
    for (const key in target) {
      if (key === 'pan') continue;
      if (key === 'sky') V.sky = V.sky.map((c, i) => c.map((v, j) => v + (target.sky[i][j] - v) * k));
      else V[key] += (target[key] - V[key]) * k;
    }
  }

  // ================= CLOCK =================
  // Fake time: ?time=15:10 makes "now" start at 15:10 and keep ticking.
  let fakeOffsetMs = 0;
  if (params.has('time')) {
    const [fh, fm] = params.get('time').split(':').map(Number);
    const real = zurichParts(new Date());
    const realSec = real.h * 3600 + real.mi * 60 + real.s;
    fakeOffsetMs = ((fh * 3600 + (fm || 0) * 60) - realSec) * 1000;
  }

  /** Break a Date into Zurich wall-clock parts (works on any computer's timezone). */
  function zurichParts(date) {
    const f = new Intl.DateTimeFormat('en-GB', {
      timeZone: cfg.timezone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const o = {};
    for (const p of f.formatToParts(date)) o[p.type] = p.value;
    return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second };
  }
  // The clock is "virtual time": it starts at anchorVirt when real time was anchorReal
  // and runs at `speed` (1 = normal). The debug page changes these; normally they never change.
  let anchorReal = Date.now();
  let anchorVirt = Date.now() + fakeOffsetMs;
  let speed = 1;
  let timeFaked = params.has('time');
  const virtualMs = () => anchorVirt + (Date.now() - anchorReal) * speed;
  const now = () => zurichParts(new Date(virtualMs()));
  const toMin = str => { const [h, m] = str.split(':').map(Number); return h * 60 + m; };

  // ================= SLOT LOOKUP =================
  /** Which slot are we in, and how many seconds until it ends? */
  function currentSlot(secOfDay) {
    for (const s of cfg.slots) {
      const a = toMin(s.start) * 60, b = toMin(s.end) * 60;
      const inside = a < b ? (secOfDay >= a && secOfDay < b)
                           : (secOfDay >= a || secOfDay < b);   // night wraps past midnight
      if (inside) {
        let left = b - secOfDay;
        if (left <= 0) left += 86400;
        return { slot: s, secondsLeft: left };
      }
    }
    return { slot: cfg.slots[0], secondsLeft: 0 };
  }

  // ================= STATE =================
  let activeSceneId = null;
  let scene = null;
  let textHold = false;                  // true while the old text is fading out
  let forced = params.get('scene');       // ?scene=... overrides the schedule

  /** Called every second: pick the scene, update text/board. */
  function tick() {
    const n = now();
    const sec = n.h * 3600 + n.mi * 60 + n.s;
    let { slot, secondsLeft } = currentSlot(sec);

    if (forced && cfg.scenes[forced]) {
      // use a slot of that scene if one exists (gives us board size + timer)
      slot = cfg.slots.find(s => s.scene === forced) || slot;
      if (timeFaked) ({ secondsLeft } = currentSlot(sec));
      else secondsLeft = 12 * 60 + 34 - (sec % 60);   // plausible demo timer
    }
    const sceneId = forced && cfg.scenes[forced] ? forced : slot.scene;

    if (sceneId !== activeSceneId) changeScene(sceneId);
    setBoard(slot.board);
    updateText(n, secondsLeft);
  }

  function changeScene(id) {
    const first = (V === null);
    activeSceneId = id;
    scene = cfg.scenes[id];
    target = targetOf(scene);
    if (first) V = JSON.parse(JSON.stringify(target));   // very first scene: no transition
    setVideo(scene.video);

    // Text: fade the old words out, swap them, fade the new ones in.
    // Recess has its own text next to the table, so the main text just slides away.
    if (first) { if (scene.show !== 'recess') el.text.className = scene.show; return; }
    if (scene.show === 'recess') return;
    textHold = true;
    el.text.style.opacity = 0;                           // CSS transition fades this
    setTimeout(() => {
      el.text.className = scene.show;
      textHold = false;
      tick();                                            // write the new text now
      el.text.style.opacity = 1;
    }, 700);
  }

  // ---------- text ----------
  function updateText(n, secondsLeft) {
    if (textHold) return;                 // old text is still fading out
    const T = cfg.texts;
    const pair = key => T[key] || { en: '', de: '' };
    const base = pair(activeSceneId);

    const list = countdownList(n);
    const small = scene.countdown === 'small' && list.length;

    if (scene.show === 'recess') {
      // recess text lives next to the table; the main text keeps its words and slides away
      const m = Math.floor(secondsLeft / 60), s = secondsLeft % 60;
      setText(el.r1, base.en); setText(el.r2, base.de);
      setText(el.r3, `${m}:${String(s).padStart(2, '0')} ${T.minLeft.en} / ${T.minLeft.de}`);
      if (small) renderCountdown(el.r4, list, true); else setText(el.r4, '');
      return;
    }
    if (scene.show === 'countdown' && list.length) {
      setText(el.l1, `${base.en} / ${base.de}`);
      renderCountdown(el.l2, list, false);
      setText(el.l3, '');
    } else if (scene.show === 'countdown' || scene.show === 'greeting') {
      const g = scene.show === 'countdown' ? pair('lateMorning') : base;   // countdown over = greeting
      setText(el.l1, g.en); setText(el.l2, g.de);
      if (small) renderCountdown(el.l3, list, true); else setText(el.l3, '');
    } else {
      setText(el.l1, ''); setText(el.l2, ''); setText(el.l3, '');
    }
  }

  function setText(node, str) {
    if (node.dataset.key !== undefined && node.dataset.key !== '') { node.dataset.key = ''; node.className = ''; }
    if (node.textContent !== str) node.textContent = str;
  }

  /** Dates from config.countdown.targets that are still ahead, with days left. */
  function countdownList(n) {
    return (cfg.countdown.targets || [{ date: cfg.countdown.target, en: '', de: '' }])
      .map(tg => ({ ...tg, days: daysUntil(tg.date, n) })).filter(tg => tg.days > 0);
  }

  /** One block per date: big number, "days / Tage", label. small = compact version. */
  function renderCountdown(node, list, small) {
    const key = (small ? 's' : 'b') + list.map(tg => tg.days).join(',');
    if (node.dataset.key === key) return;              // rebuild only when a number changes
    node.dataset.key = key;
    node.className = 'cdrow' + (small ? ' small' : '');
    const T = cfg.texts;
    node.replaceChildren(...list.map(tg => {
      const unit = tg.days === 1 ? T.day : T.days;
      const box = document.createElement('div'); box.className = 'cd' + (small ? ' small' : '');
      const num = document.createElement('div'); num.className = 'cdn'; num.textContent = tg.days;
      const lab = document.createElement('div'); lab.className = 'cdl'; lab.textContent = `${unit.en} / ${unit.de}`;
      const what = document.createElement('div'); what.className = 'cdw'; what.textContent = `${tg.en} / ${tg.de}`;
      box.append(num, lab, what);
      return box;
    }));
  }

  /** Whole days from today (Zurich) until the target date "YYYY-MM-DD". */
  function daysUntil(target, n) {
    const [ty, tm, td] = target.split('-').map(Number);
    return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(n.y, n.mo - 1, n.d)) / 86400000);
  }

  // ---------- bus board size ----------
  function setBoard(mode) {
    if (mode === 'hidden' && cfg.busStop.showAtNight) mode = 'normal';
    el.app.classList.toggle('compact', !!cfg.busStop.compact);   // config toggle
    const frac = cfg.boardSizes[mode] ?? 0.3;
    el.app.style.setProperty('--board-frac', frac);
    el.board.classList.toggle('large', mode === 'large');
    el.board.classList.toggle('hidden', mode === 'hidden');
  }

  // ---------- optional video background ----------
  // If the file is missing (404) or cannot play, the video stays hidden and the
  // code-drawn sky shows instead. So an empty videos/ folder is perfectly fine.
  function setVideo(src) {
    const v = el.video;
    v.style.display = 'none';
    v.onerror = () => { v.style.display = 'none'; };
    v.oncanplay = () => { v.style.display = 'block'; };
    if (!src) { v.removeAttribute('src'); return; }
    v.src = src;
    v.play().catch(() => {});
  }

  // ================= ANIMATION LOOP =================
  let last = performance.now();
  // Adaptive quality: on a slow screen the render resolution drops by itself until it runs smoothly.
  // Fixed value via URL, e.g. ?q=0.5 (disables the automatic part).
  const qParam = parseFloat(new URLSearchParams(location.search).get('q'));
  let Q_FIXED = qParam > 0 ? Math.min(1, qParam) : null;
  let Q = Q_FIXED || 1, avgDt = 1 / 60, qCheckAt = 0, fpsAvg = 60, drawMs = 0;
  function frame(nowMs) {
    const rawDt = (nowMs - last) / 1000;
    const dt = Math.min(0.1, rawDt);
    last = nowMs;
    if (rawDt > 0) fpsAvg += (Math.min(1 / rawDt, 240) - fpsAvg) * 0.05;
    if (!Q_FIXED && !document.hidden) {
      avgDt += (Math.min(rawDt, 0.25) - avgDt) * 0.05;
      if (nowMs > qCheckAt) {                          // check every 1.5 s; only ever goes down
        qCheckAt = nowMs + 1500;
        if (avgDt > 1 / 40 && Q > 0.5) { Q = Math.max(0.5, Q * 0.8); avgDt = 1 / 60; qCheckAt = nowMs + 2500; }
      }
    }

    // match the canvas to its on-screen size every frame (handles any window size)
    const w = el.scene.clientWidth, h = el.scene.clientHeight;
    const cw = Math.max(2, Math.ceil(w * Q)), ch = Math.max(2, Math.ceil(h * Q));   // internal render size
    if (el.canvas.width !== cw || el.canvas.height !== ch) { el.canvas.width = cw; el.canvas.height = ch; }

    if (V) {
      const t = nowMs / 1000;
      easeVisual(dt);
      snowT += dt * V.snowSpeed;
      Scenes.updateSnow(dt, t, V.snowSpeed);
      const d0 = performance.now();
      Scenes.draw(ctx, cw, ch, t, V);                      // 2D scenery (+ emissive for bloom)
      drawMs += (performance.now() - d0 - drawMs) * 0.05;   // CPU time of the scenery (debug readout)
      if (glOn) {
        const gw = Math.ceil(cw * GL_SCALE), gh = Math.ceil(ch * GL_SCALE);
        if (el.gl.width !== gw || el.gl.height !== gh) { el.gl.width = gw; el.gl.height = gh; }
        // motion blur: camera speed (screen widths per second) x shutter time
        const camNow = Scenes.cameraAt(t, V.pan, V.zoom);
        const vx = prevCamX === null || dt <= 0 ? 0 : (camNow.x - prevCamX) / dt;
        prevCamX = camNow.x;
        const bx = MB_ON ? vx * 0.035 * MB_STRENGTH : 0;
        GLBG.render({ w: gw, h: gh, t, snowT, V, cam: camNow, blur: [Math.abs(bx) < 0.0004 ? 0 : bx, 0],
          meteorAge: t - meteorAt < 1.1 ? t - meteorAt : -1,
          scene: el.canvas, emissive: Scenes.emissive(),
          video: el.video.style.display === 'block' ? el.video : null });
      }
      el.dim.style.opacity = V.dim;                      // night = darker overlay
      // text is anchored in the world: main text at the tree, recess text at the table
      const cam = Scenes.cameraAt(t, V.pan, V.zoom);
      el.text.style.transform = `translate3d(${(cam.x * w).toFixed(1)}px,0,0)`;
      el.rtext.style.transform = `translate3d(${((1 + cam.x) * w).toFixed(1)}px,0,0)`;
    }
    requestAnimationFrame(frame);
  }

  // ================= DEBUG HOOK =================
  // Used by debug.html (small buttons). The normal page never calls these.
  window.xmas = {
    cfg,
    state() { const n = now(); return { h: n.h, mi: n.mi, s: n.s, y: n.y, mo: n.mo, d: n.d, scene: activeSceneId, forced, speed }; },
    shiftMs(ms) { anchorVirt = virtualMs() + ms; anchorReal = Date.now(); timeFaked = true; tick(); },
    setTime(hh, mm) {                       // jump to hh:mm today (Zurich)
      const n = now();
      const diff = ((hh * 3600 + mm * 60) - (n.h * 3600 + n.mi * 60 + n.s)) * 1000;
      this.shiftMs(diff);
    },
    setSpeed(x) { anchorVirt = virtualMs(); anchorReal = Date.now(); speed = x; },
    realTime() { anchorVirt = Date.now(); anchorReal = Date.now(); speed = 1; timeFaked = false; tick(); },
    setScene(id) { forced = id || null; activeSceneId = null; tick(); },
    refresh() { tick(); },
    glOn() { return glOn; },
    nextMotif() { return Scenes.nextMotif(); },
    flicker() { Scenes.flicker(); },
    shootingStar() { meteorAt = performance.now() / 1000; },
    setWeather(code) { if (typeof Weather !== 'undefined') Weather.setOverride(code); },
    setFakeDelay(n) { BusBoard.setFakeDelay(n); },
    mbOn() { return MB_ON; },
    setMotionBlur(on) { MB_ON = on; Scenes.setMotionBlur({ enabled: on, strength: MB_STRENGTH }); },
    setGL(on) { setGL(on && GLBG.init(el.gl)); },
    // render quality: number 0.2-1 = fixed, null = automatic (drops by itself when slow)
    setQuality(q) { if (q) { Q_FIXED = Math.max(0.2, Math.min(1, q)); Q = Q_FIXED; } else { Q_FIXED = null; Q = 1; avgDt = 1 / 60; qCheckAt = 0; } },
    quality() { return { q: Q, auto: !Q_FIXED, fps: fpsAvg, drawMs }; },
  };

  // ================= GO =================
  const W = cfg.weather || {};
  if (W.enabled !== false) {
    Weather.start(W, { root: $('weather'), icon: $('wicon'), temp: $('wtemp'), en: $('wen'), de: $('wde'), dot: $('wdot') }, s => {
      // snowing = heavy snow, raining = very little, otherwise light flurries
      weatherMul = W.affectSnow === false ? 1 : s.snowing ? 1.7 : s.raining ? 0.35 : 0.8;
      if (scene) target = targetOf(scene);
    });
  }
  BusBoard.start(cfg.busStop, {
    rows: $('rows'), name: $('stopName'), city: $('stopCity'), dot: $('offlineDot')
  });
  tick();
  setInterval(tick, 1000);
  requestAnimationFrame(frame);
})();
