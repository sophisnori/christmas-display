/* ==================================================================
   debug.js : small debug panel for debug.html (NOT used by index.html).
   Talks to the page through window.xmas (see "DEBUG HOOK" in app.js).
   Press the "D" key to hide / show the panel.
   Panel sizes are plain pixels on purpose: it is a dev tool, not part of the display.
   ================================================================== */

(function () {
  // app.js loads config asynchronously, so wait until window.xmas exists.
  const wait = setInterval(() => {
    if (window.xmas) { clearInterval(wait); build(window.xmas); }
  }, 100);

  function build(X) {
    const cfg = X.cfg;

    // ---------- styles (small, dark, unobtrusive) ----------
    const css = document.createElement('style');
    css.textContent = `
      #dbg { position: fixed; top: 6px; left: 6px; z-index: 99; width: 236px; padding: 6px 8px;
             background: rgba(0,0,0,.72); color: #ddd; border-radius: 6px;
             font: 11px/1.3 ui-monospace, Consolas, monospace; cursor: default; }
      #dbg.off { display: none; }
      #dbg .row { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 4px; align-items: center; }
      #dbg .lbl { width: 100%; color: #8fa; font-size: 10px; text-transform: uppercase; }
      #dbg button, #dbg select { font: inherit; color: #fff; background: #345; border: 1px solid #567;
             border-radius: 3px; padding: 1px 5px; cursor: pointer; }
      #dbg button:hover { background: #456; }
      #dbg button.on { background: #2f7a4d; border-color: #4c9; }
      #dbg select { max-width: 100%; }
      #dbg #dbgInfo { font-size: 13px; color: #fff; }
    `;
    document.head.appendChild(css);

    // ---------- panel ----------
    const box = document.createElement('div');
    box.id = 'dbg';
    document.body.appendChild(box);
    document.body.classList.add('windowed');   // show the mouse cursor

    /** Add a labelled row of buttons. items = [[text, onclick], ...] */
    function row(label, items) {
      const r = document.createElement('div');
      r.className = 'row';
      if (label) r.innerHTML = `<span class="lbl">${label}</span>`;
      for (const [text, fn] of items) {
        const b = document.createElement('button');
        b.textContent = text;
        b.onclick = () => { fn(b); refreshInfo(); };
        r.appendChild(b);
      }
      box.appendChild(r);
      return r;
    }

    const info = document.createElement('div');
    info.id = 'dbgInfo';
    box.appendChild(info);

    // --- time shifts ---
    const M = 60000;
    row('time', [
      ['-1h', () => X.shiftMs(-60 * M)], ['-10m', () => X.shiftMs(-10 * M)], ['-1m', () => X.shiftMs(-M)],
      ['+1m', () => X.shiftMs(M)], ['+10m', () => X.shiftMs(10 * M)], ['+1h', () => X.shiftMs(60 * M)]
    ]);
    row('date (countdown)', [
      ['-1d', () => X.shiftMs(-86400000)], ['+1d', () => X.shiftMs(86400000)],
      ['-1w', () => X.shiftMs(-7 * 86400000)], ['+1w', () => X.shiftMs(7 * 86400000)],
      ['real time', () => X.realTime()]
    ]);

    // --- jump to a slot start (-1 min, so you can watch the change happen) ---
    const slotRow = row('jump to slot', []);
    for (const s of cfg.slots) {
      const b = document.createElement('button');
      b.textContent = s.start;
      b.title = s.id;
      b.onclick = () => {
        const [h, m] = s.start.split(':').map(Number);
        X.setTime(h, m); refreshInfo();
      };
      slotRow.appendChild(b);
    }

    // --- speed ---
    const speedBtns = [];
    row('clock speed', [1, 10, 60, 300].map(x => ['x' + x, b => {
      X.setSpeed(x);
      speedBtns.forEach(sb => sb.classList.toggle('on', sb === b));
    }]));
    box.lastChild.querySelectorAll('button').forEach(b => speedBtns.push(b));
    speedBtns[0].classList.add('on');

    // --- force scene ---
    const sel = document.createElement('select');
    sel.innerHTML = '<option value="">auto (by time)</option>' +
      Object.keys(cfg.scenes).filter(k => !k.startsWith('_')).map(k => `<option>${k}</option>`).join('');
    sel.onchange = () => { X.setScene(sel.value); refreshInfo(); };
    const sceneRow = row('force scene', []);
    sceneRow.appendChild(sel);

    // --- config toggles (only change the running page, not config.json) ---
    function toggle(label, get, set) {
      const [r] = [row('', [[label, b => { set(!get()); b.classList.toggle('on', get()); X.refresh(); }]])];
      r.querySelector('button').classList.toggle('on', get());
    }
    box.insertAdjacentHTML('beforeend', '<div class="row"><span class="lbl">config toggles (page only)</span></div>');
    toggle('compact', () => cfg.busStop.compact, v => cfg.busStop.compact = v);
    toggle('camera', () => Scenes.camera().enabled, v => Scenes.camera().enabled = v);
    toggle('webgl', () => !!window.xmas.glOn(), v => window.xmas.setGL(v));
    toggle('showAtNight', () => cfg.busStop.showAtNight, v => cfg.busStop.showAtNight = v);

    // --- render quality slider (simulate a weak screen; 'auto' = the page lowers it by itself when slow) ---
    const qRow = row('render quality', []);
    const qSlider = document.createElement('input');
    qSlider.type = 'range'; qSlider.min = 20; qSlider.max = 100; qSlider.value = 100; qSlider.style.width = '120px';
    const qAuto = document.createElement('button');
    qAuto.textContent = 'auto'; qAuto.classList.add('on');
    qSlider.oninput = () => { X.setQuality(qSlider.value / 100); qAuto.classList.remove('on'); refreshInfo(); };
    qAuto.onclick = () => { X.setQuality(null); qSlider.value = 100; qAuto.classList.add('on'); refreshInfo(); };
    qRow.appendChild(qSlider); qRow.appendChild(qAuto);

    // --- hint ---
    toggle('motion blur', () => window.xmas.mbOn(), v => window.xmas.setMotionBlur(v));

    // --- effects on demand ---
    row('effects', [
      ['next LED motif', b => { b.textContent = 'motif: ' + X.nextMotif(); }],
      ['lamp flicker', () => X.flicker()],
      ['shooting star', () => X.shootingStar()]
    ]);
    // --- weather override (real = back to live data) ---
    const wBtns = [];
    row('weather', [['real', null], ['clear', 0], ['cloudy', 3], ['rain', 63], ['snow', 73], ['storm', 95]].map(([label, code]) => [label, b => {
      X.setWeather(code);
      wBtns.forEach(o => o.classList.toggle('on', o === b));
    }]));
    box.lastChild.querySelectorAll('button').forEach(b => wBtns.push(b));
    wBtns[0].classList.add('on');
    // --- fake bus delays ---
    const dBtns = [];
    row('bus delay', [0, 2, 5, 12].map(n => [n ? '+' + n : 'none', b => {
      X.setFakeDelay(n);
      dBtns.forEach(o => o.classList.toggle('on', o === b));
    }]));
    box.lastChild.querySelectorAll('button').forEach(b => dBtns.push(b));
    dBtns[0].classList.add('on');

    box.insertAdjacentHTML('beforeend', '<div class="row" style="color:#789">press D to hide</div>');

    // ---------- live readout ----------
    function refreshInfo() {
      const s = X.state();
      const p = n => String(n).padStart(2, '0');
      const q = X.quality();
      info.textContent = `${s.d}.${s.mo}.${s.y} ${p(s.h)}:${p(s.mi)}:${p(s.s)}  [${s.scene}]${s.speed !== 1 ? ' x' + s.speed : ''}` +
        `  ${Math.round(q.fps)} fps, q ${Math.round(q.q * 100)}%${q.auto ? ' (auto)' : ''}, cpu ${q.drawMs.toFixed(1)} ms`;
    if (q.auto) { qSlider.value = Math.round(q.q * 100); }
    }
    setInterval(refreshInfo, 250);
    refreshInfo();

    document.addEventListener('keydown', e => {
      if (e.key === 'd' || e.key === 'D') box.classList.toggle('off');
    });
  }
})();
