// Hidden secondary time-scrub. Invisible until you press S (or long-press the time in the tag).
// It then shows a hairline year thread along the bottom edge: 12 month ticks and a small marker.
// Drag the marker (or use the arrow keys) to visit a past day; after 250 ms of stillness, or on release,
// the REAL Open-Meteo archive for that day is fetched and the piece is driven from it.
//
// How it drives the model (no model change needed; model reads ctx.overrides every frame):
//   ctx.overrides.t      the chosen instant (UTC, noon by default; left/right arrows move +/- 1 hour,
//                        shift+arrow +/- 1 day)
//   ctx.overrides.sun    mean over the six stations of  clamp(0.7 * sunshine_duration/3600 + 0.3 * direct_radiation/220)
//                        (the same blend model.js uses for live data)
//   ctx.overrides.cloud  mean cloud_cover / 100
//   ctx.overrides.rain   mean clamp(precip_mm / 3), because model does precip = rain * 3
//   ctx.overrides.wind   mean wind_speed_10m, km/h
//   ctx.overrides.active true  (label shows "archive . 21 Jun 2025" instead of "preview")
// The label reads the per-station archive values (and the day's sunshine minutes) through inst.at(i).
//
// !! CLOCK FREEZE. model.clock() returns ov.t + (performance.now() - model._t0), so the chosen instant
// would otherwise run forward in real time. We set `ctx.model._t0 = performance.now()` whenever ov.t is
// set, and again every frame while scrubbing, so the sky holds still at the chosen minute (the residual is
// at most one frame, ~16 ms, and does not accumulate).
//
// GLIDE. model.day (night/day) follows the sun's elevation with no smoothing of its own, so jumping ov.t
// from noon to midnight would flash the whole field. Instead ov.t glides from where it is to the chosen
// instant over ~1-3 s: the date interpolates in whole days, the time of day takes the short way round,
// so the sun sweeps rather than strobes. Going back to live glides the same way before ov.t is deleted.
//
// Leaving (Escape, S again, 20 s without interaction, or a failed fetch) puts every override key back as it
// was before scrubbing (deleted, in the normal case; a dev ?t=/?sun= preview is restored, not lost).
// sun/cloud/rain/wind are released at once (the model eases them); t after the return glide.
// Never fabricates: if the archive cannot be reached the tag says "archive unavailable" and the piece stays live.

import { STATIONS } from '../data/sources.js';
import { ensureCSS, clamp, MONTHS, dateLabel } from './shared.js';

const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const HOURLY = 'temperature_2m,relative_humidity_2m,precipitation,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m,direct_radiation,shortwave_radiation,sunshine_duration';
const DAY = 86400000;
const DEBOUNCE_MS = 250;
const IDLE_MS = 20000;
const ARCHIVE_LAG_DAYS = 5;          // the archive trails real time by about this much
const FORECAST_PAST_MAX = 90;        // forecast endpoint keeps ~3 months of past days
const NOTICE_MS = 6000;
const KEYS = ['t', 'sun', 'cloud', 'rain', 'wind'];

const utcDay = d => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
const mean = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

export default async function create(ctx) {
  await ensureCSS();

  const { model, overrides: ov, ui } = ctx;
  const inst = { active: false, visible: false, returning: false, date: null, notice: '', hour: 12 };

  // ───────────────────────── DOM ─────────────────────────
  const root = document.createElement('div');
  root.className = 'wc-scrub';
  root.setAttribute('data-wc-ui', '');
  root.setAttribute('role', 'slider');
  root.setAttribute('aria-label', 'Year thread: choose a past day');
  root.setAttribute('aria-valuemin', '0');
  root.setAttribute('aria-valuemax', '364');
  root.setAttribute('aria-hidden', 'true');
  const thread = document.createElement('div');
  thread.className = 'wc-thread';
  const mk = document.createElement('i'); mk.className = 'mk';
  const dt = document.createElement('span'); dt.className = 'dt';
  thread.append(mk, dt);
  root.appendChild(thread);
  ui.appendChild(root);

  // The thread is a rolling year: 365 days ending today (so the right-hand end is always "now").
  let winStart = 0, winDays = 364, today = 0;
  function windowNow() {
    today = utcDay(new Date());
    winStart = today - winDays * DAY;
  }
  const frac = ms => clamp((utcDay(new Date(ms)) - winStart) / (winDays * DAY));

  function buildTicks() {
    windowNow();
    thread.querySelectorAll('.tk').forEach(n => n.remove());
    const start = new Date(winStart);
    for (let k = 0; k < 14; k++) {
      const m = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k, 1));
      const f = (m.getTime() - winStart) / (winDays * DAY);
      if (f < 0 || f > 1) continue;
      const t = document.createElement('i');
      t.className = 'tk' + (m.getUTCMonth() === 0 ? ' yr' : '');
      t.style.left = `${(f * 100).toFixed(3)}%`;
      t.title = MONTHS[m.getUTCMonth()];
      thread.appendChild(t);
    }
  }

  // ───────────────────────── fetch ─────────────────────────
  const cache = new Map();          // 'YYYY-MM-DD' -> { rows: [station][24 hours], sunMin: [station] }
  let ctl = null, seq = 0;

  function reqUrl(base, day) {
    const q = new URLSearchParams({
      latitude: STATIONS.map(s => s.lat).join(','),
      longitude: STATIONS.map(s => s.lon).join(','),
      hourly: HOURLY, timezone: 'GMT', wind_speed_unit: 'kmh',
      start_date: day, end_date: day,
    });
    return `${base}?${q}`;
  }

  async function getJSON(url, signal) {
    const to = setTimeout(() => ctl && ctl.abort(), 15000);
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(String(res.status));
      return await res.json();
    } finally { clearTimeout(to); }
  }

  function parse(j, day) {
    const arr = Array.isArray(j) ? j : [j];
    if (arr.length !== STATIONS.length) throw new Error('shape');
    const rows = [], sunMin = [];
    for (const loc of arr) {
      const h = loc && loc.hourly;
      if (!h || !h.time || h.time.length !== 24 || !h.time[0].startsWith(day)) throw new Error('shape');
      const out = [];
      let secs = 0;
      for (let k = 0; k < 24; k++) {
        const sh = h.sunshine_duration[k], dr = h.direct_radiation[k];
        const a = sh == null ? null : clamp(sh / 3600), b = dr == null ? null : clamp(dr / 220);
        const sun = a == null && b == null ? null : clamp(0.7 * (a ?? b) + 0.3 * (b ?? a));
        if (sh != null) secs += sh;
        out.push({
          sun, cloud: h.cloud_cover[k], temp: h.temperature_2m[k], wind: h.wind_speed_10m[k],
          rain: h.precipitation[k] == null ? null : clamp(h.precipitation[k] / 3),
        });
      }
      rows.push(out); sunMin.push(secs / 60);
    }
    return { rows, sunMin };
  }

  /** Real data for one UTC day, or throws. Archive first (forecast endpoint for the last days). */
  async function dayData(day, signal) {
    if (cache.has(day)) return cache.get(day);
    const ageDays = Math.round((today - Date.parse(day)) / DAY);
    const order = ageDays <= ARCHIVE_LAG_DAYS ? [FORECAST, ARCHIVE] : [ARCHIVE, ageDays <= FORECAST_PAST_MAX ? FORECAST : null];
    let err;
    for (const base of order) {
      if (!base) continue;
      try {
        const d = parse(await getJSON(reqUrl(base, day), signal), day);
        cache.set(day, d);
        if (cache.size > 24) cache.delete(cache.keys().next().value);
        return d;
      } catch (e) { err = e; if (signal.aborted) throw e; }
    }
    throw err || new Error('archive');
  }

  // ───────────────────────── driving the model ─────────────────────────
  let base = null;                  // the overrides as they were before we touched them (until the glide home ends)
  let data = null;                  // the day currently applied
  let lastTouch = 0;
  let noticeTimer = 0, debounce = 0;

  const touch = () => { lastTouch = performance.now(); };

  function setNotice(text) {
    clearTimeout(noticeTimer);
    inst.notice = text;
    if (text) noticeTimer = setTimeout(() => { inst.notice = ''; }, NOTICE_MS);
  }

  // glide: ov.t travels from where it is to `to` (UTC ms, or a function returning it) over `dur` ms
  let glide = null;
  const split = ms => { const d = Math.floor(ms / DAY); return { d, h: (ms - d * DAY) / 3600000 }; };
  const resolve = to => (typeof to === 'function' ? to() : to);
  function startGlide(to, onDone) {
    const f = split(ov.t ? ov.t.getTime() : Date.now()), t = split(resolve(to));
    const dh = Math.abs(((t.h - f.h + 36) % 24) - 12), dd = Math.abs(t.d - f.d);
    const dur = ctx.reduced ? 1 : Math.round(900 + Math.min(1600, dh / 12 * 1100 + Math.log10(1 + dd) * 450));   // 0.9 s for an hour, up to ~2.5 s for midnight on another season
    glide = { f, to, t0: performance.now(), dur, onDone };
  }
  function stepGlide() {
    const g = glide;
    if (!g) return;
    const u = clamp((performance.now() - g.t0) / g.dur);
    const e = u * u * (3 - 2 * u);
    const end = resolve(g.to), t = split(end);
    if (u >= 1) { glide = null; ov.t = new Date(end); if (g.onDone) g.onDone(); return; }
    let h1 = t.h;
    if (h1 - g.f.h > 12) h1 -= 24; else if (g.f.h - h1 > 12) h1 += 24;     // the short way round the clock
    const d = g.f.d + Math.round((t.d - g.f.d) * e);
    ov.t = new Date(d * DAY + (g.f.h + (h1 - g.f.h) * e) * 3600000);
  }

  function apply(day, hour, d) {
    if (!base) {
      base = { _t0: model._t0, hadT: 't' in ov, t: ov.t ? ov.t.getTime() : 0, active: ov.active };
      for (const k of ['sun', 'cloud', 'rain', 'wind']) if (k in ov) base[k] = ov[k];
    }
    data = d;
    const hh = d.rows.map(r => r[hour]);
    const set = (k, v) => { if (v == null) delete ov[k]; else ov[k] = v; };
    const to = Date.parse(day) + hour * 3600000;
    set('sun', mean(hh.map(x => x.sun)));
    set('cloud', (c => (c == null ? null : clamp(c / 100)))(mean(hh.map(x => x.cloud))));
    set('rain', mean(hh.map(x => x.rain)));
    set('wind', mean(hh.map(x => x.wind)));
    ov.active = true;
    if (!ov.t) ov.t = new Date();             // start the glide from the real "now"
    model._t0 = performance.now();            // freeze the clock at ov.t (see header)
    startGlide(to);
    inst.date = new Date(to);
    inst.hour = hour;
    inst.active = true;
    inst.returning = false;
    setNotice('');
    syncUI();
  }

  /** Put the overrides back exactly as they were before we touched them. */
  function restore() {
    const o = base; base = null; glide = null;
    inst.returning = false;
    if (!o) return;
    for (const k of ['sun', 'cloud', 'rain', 'wind']) { if (k in o) ov[k] = o[k]; else delete ov[k]; }
    if (o.hadT) ov.t = new Date(o.t); else delete ov.t;
    model._t0 = o._t0;                         // a dev ?t= preview carries on as if never interrupted
    ov.active = !!o.active;
  }

  /** Back to live: the weather eases back by itself; the sun glides home, then ov.t is given back. */
  function goLive(keepThread = true) {
    clearTimeout(debounce);
    if (ctl) ctl.abort();
    seq++;
    root.classList.remove('loading');
    inst.active = false; data = null; inst.date = null;
    if (base && !inst.returning) {
      const o = base;
      for (const k of ['sun', 'cloud', 'rain', 'wind']) { if (k in o) ov[k] = o[k]; else delete ov[k]; }
      inst.returning = true;
      ov.active = !!o.active;                    // the tag stops saying "archive" at once
      // where "live" is right now (evaluated each frame, so a dev preview keeps its own clock)
      const home = () => (o.hadT ? o.t + (performance.now() - o._t0) : Date.now());
      startGlide(home, restore);
    }
    if (!keepThread) hide(); else syncUI();
  }

  // the instant on show: the chosen one while scrubbing, otherwise the current hour of today
  let target = { ms: 0, hour: 12 };    // chosen UTC day (ms at 00:00) and hour
  function clampTarget() {
    const nowMs = Date.now();
    const dayMs = clamp(target.ms, winStart, today);
    let hour = clamp(Math.round(target.hour), 0, 23);
    if (dayMs === today) hour = Math.min(hour, new Date(nowMs).getUTCHours());
    target = { ms: dayMs, hour };
  }

  async function commit() {
    clampTarget();
    const day = isoDay(target.ms), hour = target.hour;
    if (ctl) ctl.abort();
    ctl = new AbortController();
    const my = ++seq, signal = ctl.signal;
    root.classList.add('loading');
    try {
      const d = await dayData(day, signal);
      if (my !== seq) return;
      root.classList.remove('loading');
      apply(day, hour, d);
      touch();
    } catch (e) {
      if (my !== seq) return;               // superseded or aborted on purpose
      root.classList.remove('loading');
      goLive(true);
      target = { ms: today, hour: new Date().getUTCHours() };
      syncUI();
      setNotice('archive unavailable');
    }
  }

  function schedule(ms = DEBOUNCE_MS) {
    clearTimeout(debounce);
    debounce = setTimeout(commit, ms);
  }

  // ───────────────────────── thread UI ─────────────────────────
  function syncUI() {
    const f = inst.visible || inst.active ? frac(target.ms) : 1;
    const left = `${(f * 100).toFixed(3)}%`;
    mk.style.left = left;
    dt.style.left = left;
    dt.textContent = dateLabel(new Date(target.ms));
    root.setAttribute('aria-valuenow', String(Math.round(f * winDays)));
    root.setAttribute('aria-valuetext', dt.textContent);
    // keep the caption inside the thread's ends
    const w = thread.getBoundingClientRect().width || 1, half = (dt.offsetWidth || 70) / 2 + 2, x = f * w;
    const shift = x < half ? half - x : x > w - half ? (w - half) - x : 0;      // slide the caption back inside the thread's ends
    dt.style.transform = `translateX(calc(-50% + ${shift.toFixed(1)}px))`;
  }

  function show() {
    if (inst.visible || (ctx.mod.sim && ctx.mod.sim.busy)) return;   // sim.js owns the sky right now
    buildTicks();
    const n = new Date();
    if (!inst.active) target = { ms: today, hour: n.getUTCHours() };
    inst.visible = true;
    root.classList.add('on');
    ui.classList.add('wc-scrubbing');          // lifts the tag clear of the thread
    root.removeAttribute('aria-hidden');
    root.tabIndex = 0;
    syncUI();
    touch();
  }
  function hide() {
    inst.visible = false;
    root.classList.remove('on', 'drag');
    ui.classList.remove('wc-scrubbing');
    root.setAttribute('aria-hidden', 'true');
    root.removeAttribute('tabindex');
  }
  inst.toggle = () => { if (inst.visible || inst.active) { goLive(false); } else show(); };
  inst.show = show;
  inst.hide = () => goLive(false);

  /** Real archive values for station i at the chosen hour, or null when not scrubbing. */
  inst.at = i => {
    if (!inst.active || !data) return null;
    const r = data.rows[i] && data.rows[i][inst.hour];
    if (!r) return null;
    return { sunMin: data.sunMin[i], cloud: r.cloud, temp: r.temp, wind: r.wind };
  };

  // drag
  let dragging = false;
  function fromPointer(e) {
    const r = thread.getBoundingClientRect();
    const f = clamp((e.clientX - r.left) / Math.max(1, r.width));
    target = { ms: winStart + Math.round(f * winDays) * DAY, hour: 12 };
    clampTarget();
    syncUI();
    touch();
  }
  root.addEventListener('pointerdown', e => {
    if (!inst.visible) return;
    dragging = true;
    root.classList.add('drag');
    try { root.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    fromPointer(e);
    clearTimeout(debounce);
    e.preventDefault();
  });
  root.addEventListener('pointermove', e => {
    if (!dragging) return;
    fromPointer(e);
    schedule();                       // 250 ms of stillness while still held also fetches
  });
  const endDrag = e => {
    if (!dragging) return;
    dragging = false;
    root.classList.remove('drag');
    try { root.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    schedule(0);                      // on release: now
  };
  root.addEventListener('pointerup', endDrag);
  root.addEventListener('pointercancel', endDrag);

  // keys
  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tg = e.target;
    if (tg instanceof Element && tg.closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === 's' || e.key === 'S') { e.preventDefault(); inst.toggle(); return; }
    if (e.key === 'Escape') { if (inst.visible || inst.active) { e.preventDefault(); goLive(false); } return; }
    if (!inst.visible) return;
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    touch();
    if (e.shiftKey) target = { ms: target.ms + dir * DAY, hour: inst.active ? inst.hour : target.hour };
    else {
      const base = inst.active ? { ms: target.ms, hour: inst.hour } : target;
      let h = base.hour + dir, ms = base.ms;
      if (h < 0) { h = 23; ms -= DAY; } else if (h > 23) { h = 0; ms += DAY; }
      target = { ms, hour: h };
    }
    clampTarget();
    syncUI();
    // same day, data in hand: no wait, no network
    const day = isoDay(target.ms);
    if (inst.active && cache.has(day)) { clearTimeout(debounce); apply(day, target.hour, cache.get(day)); }
    else schedule();
  }
  window.addEventListener('keydown', onKey);

  inst.update = (c, dt_) => {
    if (inst.active || inst.returning) {
      stepGlide();
      model._t0 = performance.now();   // hold the sky still at ov.t (see header)
    }
    if ((inst.active || inst.visible) && !dragging && performance.now() - lastTouch > IDLE_MS) goLive(false);
  };

  inst.resize = () => { if (inst.visible) { buildTicks(); syncUI(); } };

  inst.dispose = () => {
    window.removeEventListener('keydown', onKey);
    clearTimeout(debounce); clearTimeout(noticeTimer);
    if (ctl) ctl.abort();
    restore();
    root.remove();
  };

  return inst;
}
