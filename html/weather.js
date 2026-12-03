/* weather.js: real weather for the school from Open-Meteo (free, no key).
   Shows a square tile (temperature in °C + short description) and tells app.js
   whether it is snowing or raining, so the snow on screen can follow the real weather.
   Cached; if offline it keeps the last result and shows a small red dot. */

const Weather = (() => {
  const KEY = 'xmas-weather-cache';

  // WMO weather codes -> icon + English / German word
  const CODES = [
    [[0], 'clear', 'Clear', 'Klar'],
    [[1, 2], 'partly', 'Partly cloudy', 'Teils bewölkt'],
    [[3], 'cloud', 'Cloudy', 'Bewölkt'],
    [[45, 48], 'fog', 'Foggy', 'Nebel'],
    [[51, 53, 55, 56, 57], 'rain', 'Drizzle', 'Nieselregen'],
    [[61, 63, 65, 66, 67], 'rain', 'Raining', 'Regen'],
    [[71, 73, 75, 77], 'snow', 'Snowy', 'Schnee'],
    [[80, 81, 82], 'rain', 'Showers', 'Schauer'],
    [[85, 86], 'snow', 'Snow showers', 'Schneeschauer'],
    [[95, 96, 99], 'storm', 'Thunderstorm', 'Gewitter']
  ];

  // simple line icons (SVG), white strokes
  const CLOUD = '<path d="M7 18h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 18z"/>';
  const ICONS = {
    clear: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
    moon: '<path d="M15.5 3.5a8.5 8.5 0 1 0 5 13 7 7 0 0 1-5-13z"/>',
    partly: '<circle cx="8" cy="8" r="3"/><path d="M8 2v1.5M2 8h1.5M3.8 3.8l1 1M12.2 3.8l-1 1"/>' + CLOUD,
    cloud: CLOUD,
    fog: '<path d="M3 9h18M5 13h14M3 17h18"/>',
    rain: CLOUD.replace('18z', '14z').replace('M7 18h10', 'M7 14h10') + '<path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3"/>',
    snow: CLOUD.replace('18z', '14z').replace('M7 18h10', 'M7 14h10') + '<path d="M8 18v3M6.6 19.5h2.8M12 18v3M10.6 19.5h2.8M16 18v3M14.6 19.5h2.8"/>',
    storm: CLOUD.replace('18z', '14z').replace('M7 18h10', 'M7 14h10') + '<path d="M12 15l-2 4h3l-2 4"/>'
  };

  let cfg = null, els = null, onChange = null, data = null, offline = false;
  let override = null;                      // debug: pretend weather code

  function info(code) {
    for (const [codes, kind, en, de] of CODES) if (codes.includes(code)) return { kind, en, de };
    return { kind: 'cloud', en: '', de: '' };
  }

  /** Current weather, or null if we never got any. */
  function state() {
    if (!data && override === null) return null;
    const d = data || { temp: 0, code: 3, day: 1 };
    const code = override ?? d.code;
    const i = info(code);
    return { ...d, code, ...i, snowing: i.kind === 'snow', raining: i.kind === 'rain' || i.kind === 'storm' };
  }

  /** Debug: force a weather code (null = real weather again). */
  function setOverride(code) {
    override = code;
    render();
    if (onChange && state()) onChange(state());
  }

  async function refresh() {
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${cfg.lat}&longitude=${cfg.lon}` +
                  '&current=temperature_2m,weather_code,is_day&timezone=auto';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      data = { temp: j.current.temperature_2m, code: j.current.weather_code, day: j.current.is_day };
      offline = false;
      try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* ignore */ }
    } catch (err) {
      offline = true;                       // keep the cached data, show the dot
    }
    render();
    if (onChange && state()) onChange(state());
  }

  function render() {
    const s = state();
    els.root.style.display = s ? '' : 'none';
    if (!s) return;
    const t = Math.round(s.temp);
    els.temp.innerHTML = `${t === 0 ? 0 : t}<small>°C</small>`;
    els.en.textContent = s.en;
    els.de.textContent = s.de;
    const icon = s.kind === 'clear' && !s.day ? 'moon' : s.kind;
    els.icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon]}</svg>`;
    els.dot.classList.toggle('on', offline);
  }

  function start(c, e, cb) {
    cfg = c; els = e; onChange = cb;
    try { data = JSON.parse(localStorage.getItem(KEY)); } catch (err) { data = null; }
    render();
    if (data && cb) cb(state());
    refresh();
    setInterval(refresh, (cfg.refreshMinutes || 10) * 60000);
  }

  return { start, state, setOverride };
})();
