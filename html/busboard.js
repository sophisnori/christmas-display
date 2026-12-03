/* ==================================================================
   busboard.js : next departures from transport.opendata.ch (no API key).
   - fetch every `refreshSeconds`
   - between fetches the minutes count down locally (every second)
   - last good result is cached; if the network fails we keep showing it
     and light a small red "offline" dot. Nothing here may ever throw.
   ================================================================== */

const BusBoard = (() => {
  const CACHE_KEY = 'xmas-busboard-cache';
  let cfg = null;          // busStop section of config.json
  let departures = [];     // [{line, dest, at}]  at = departure time in ms since 1970
  let offline = false;
  let fakeDelay = 0;       // debug: add this many minutes of delay to every bus

  // ---- cache helpers (localStorage can be blocked, so always try/catch) ----
  function saveCache() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(departures)); } catch (e) { /* ignore */ }
  }
  function loadCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || []; } catch (e) { return []; }
  }

  /** Ask the API for the next departures. On any problem: keep old data, set offline. */
  async function refresh() {
    try {
      const url = `${cfg.apiUrl}?id=${cfg.stationId}&limit=${cfg.departures + 8}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      const list = (json.stationboard || []).map(e => ({
        line: e.number || e.name || '?',
        dest: e.to || '',
        // scheduled time + delay in minutes (works in every browser, unlike parsing "+0100")
        at: e.stop.departureTimestamp * 1000 + (e.stop.delay || 0) * 60000,
        delay: e.stop.delay || 0          // minutes late (shown as +N in red)
      }));
      if (list.length === 0) throw new Error('empty');
      departures = list;
      offline = false;
      saveCache();
    } catch (err) {
      offline = true;           // keep whatever we had (cached) and show the dot
    }
  }

  /** Draw the rows. Called every second so the minutes count down live. */
  function render(els) {
    const now = Date.now();
    // forget buses that already left (20 s grace), keep only the next N
    const next = departures.filter(d => d.at > now - 20000).slice(0, cfg.departures);

    els.rows.replaceChildren();               // clear old rows
    for (const d of next) {
      const delay = (d.delay || 0) + fakeDelay;
      const mins = Math.max(0, Math.floor((d.at + fakeDelay * 60000 - now) / 60000));
      const li = document.createElement('li');
      li.innerHTML = '<span class="line"></span><span class="dest"></span><span class="mins"></span>';
      li.children[0].textContent = d.line;
      li.children[1].textContent = d.dest;
      // "now" instead of 0, and a small "min" unit next to the number
      li.children[2].innerHTML = mins === 0 ? 'now' : mins + ' <small>min</small>';
      if (delay > 0) li.children[2].insertAdjacentHTML('beforeend', `<span class="delay">+${delay}</span>`);
      els.rows.appendChild(li);
    }
    els.dot.classList.toggle('on', offline);
  }

  function start(busCfg, els) {
    cfg = busCfg;
    els.name.textContent = cfg.name;
    els.city.textContent = `${cfg.zip} ${cfg.city}`;
    departures = loadCache();                  // show something instantly, even if offline
    render(els);
    refresh().then(() => render(els));
    setInterval(() => refresh().then(() => render(els)), cfg.refreshSeconds * 1000);
    setInterval(() => render(els), 1000);      // live countdown between fetches
  }

  return { start, setFakeDelay: n => { fakeDelay = n; } };
})();
