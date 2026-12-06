// Simulator: a small word in the top-right corner, "simulate". Click it and a hairline unfolds with the last
// seven days on it (night hours shaded from the real sun) and a row of weather words beneath:
//   live · clear · fair · overcast · gloom · rain · storm · mist
// Slide the marker to any hour of the last week; pick a word to see the colonies under that sky.
//
// This is a SIMULATION, not a record (scrub.js is the one that reads real archive weather). So:
//   - the tag says "simulated", and shows only what the simulation really drives (the time, the sun, cloud,
//     wind); temperature and sun minutes are en dashes because nothing here knows them.
//   - the weather words are fixed sets of dev-override values, the same ones ?sun= ?cloud= ?rain= ?wind= set.
//   - "live" releases the weather, so you can slide time under the real sky.
//
// How it drives the model (the same route as scrub.js; the model reads ctx.overrides every frame):
//   ov.t          the chosen instant. Glides there (see below).
//   ov.sun/cloud/rain/wind/humidity   from the chosen word; absent for "live".
//   ov.sunScale   0..1 from the sun's real elevation: whatever the sky, there is no sun after dark.
//   ov.fast       the model eases weather over ~3 s instead of ~25 s, so a word answers while you watch.
//   ov.simulated  tells the tag to say "simulated".
//
// CLOCK FREEZE + GLIDE: as in scrub.js, model.clock() runs forward from ov.t, so _t0 is reset every frame to
// hold the sky still, and ov.t does not jump: the day changes at once (a week is no change of season) but
// the time of day travels the short way round the clock, so midnight to noon is a sweep, not a flash.
//
// Closing (click the word, Esc) hands every override back as it was (a dev ?t= preview is restored, not lost)
// and glides the sun home first. scrub.js and this never drive the sky together: opening one lets go of the other.

import { ensureCSS, clamp } from './shared.js';
import { sunPosition } from '../data/solar.js';

const HOUR = 3600000, DAY = 86400000;
const SPAN_H = 168;                       // seven days
const KEYS = ['sun', 'cloud', 'rain', 'wind', 'humidity'];

// Fixed sets of the same quantities the live feed supplies. Chosen to look like Irish weather, not extremes.
const ENVS = [
  { id: 'live' },
  { id: 'clear',    sun: 0.95, cloud: 0.04, rain: 0,    wind: 8,  humidity: 0.55 },
  { id: 'fair',     sun: 0.6,  cloud: 0.35, rain: 0,    wind: 14, humidity: 0.66 },
  { id: 'overcast', sun: 0.04, cloud: 0.85, rain: 0,    wind: 12, humidity: 0.82 },
  { id: 'gloom',    sun: 0,    cloud: 1,    rain: 0.1,  wind: 18, humidity: 0.93 },
  { id: 'rain',     sun: 0,    cloud: 0.95, rain: 0.5,  wind: 26, humidity: 0.95 },
  { id: 'storm',    sun: 0,    cloud: 1,    rain: 1,    wind: 62, humidity: 0.97 },
  { id: 'mist',     sun: 0.06, cloud: 0.7,  rain: 0,    wind: 2,  humidity: 1 },
];

const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Europe/Dublin wall clock (the tag shows the same), falling back to UTC if Intl is unavailable
let fmt = null;
try { fmt = new Intl.DateTimeFormat('en-IE', { timeZone: 'Europe/Dublin', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); } catch { /* UTC */ }
function wall(ms) {
  if (fmt) {
    const o = {};
    for (const p of fmt.formatToParts(new Date(ms))) o[p.type] = p.value;
    return { wd: o.weekday, d: o.day, mo: o.month, h: +o.hour, mi: o.minute };
  }
  const d = new Date(ms);
  return { wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()], d: String(d.getUTCDate()), mo: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()], h: d.getUTCHours(), mi: String(d.getUTCMinutes()).padStart(2, '0') };
}
const timeText = ms => { const w = wall(ms); return `${w.wd} ${w.d} ${w.mo} · ${String(w.h).padStart(2, '0')}:${w.mi}`; };

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export default async function create(ctx) {
  await ensureCSS();
  const { model, overrides: ov, ui } = ctx;
  const inst = { open: false, env: 'live', active: false, busy: false };

  // ───────────────────────── DOM ─────────────────────────
  const root = el('div', 'wc-sim');
  root.setAttribute('data-wc-ui', '');
  const head = el('button', 'wc-sim-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', 'false');
  head.setAttribute('aria-controls', 'wc-sim-panel');
  const word = el('span', 'wc-sim-word', 'simulate');
  head.appendChild(word);

  const panel = el('div', 'wc-sim-panel');
  panel.id = 'wc-sim-panel';
  panel.setAttribute('aria-hidden', 'true');
  const when = el('div', 'wc-sim-when');
  const track = el('div', 'wc-sim-track');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', 'Hour within the last seven days');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', String(SPAN_H));
  track.tabIndex = -1;
  const night = el('div', 'wc-sim-night');
  const ticks = el('div', 'wc-sim-ticks');
  const mk = el('i', 'wc-sim-mk');
  track.append(night, ticks, mk);
  const days = el('div', 'wc-sim-days');
  const envs = el('div', 'wc-sim-envs');
  envs.setAttribute('role', 'group');
  envs.setAttribute('aria-label', 'Weather');
  const btns = new Map();
  for (const e of ENVS) {
    const b = el('button', 'wc-sim-env', e.id);
    b.type = 'button'; b.tabIndex = -1; b.setAttribute('aria-pressed', e.id === 'live' ? 'true' : 'false');
    b.addEventListener('click', () => { chooseEnv(e.id); b.blur(); });
    btns.set(e.id, b); envs.appendChild(b);
  }
  panel.append(when, track, days, envs);
  root.append(head, panel);
  ui.appendChild(root);

  // ───────────────────────── the week ─────────────────────────
  let end = 0, start = 0;                  // window, UTC ms; `end` is "now" when it was built
  let target = 0;                          // the chosen instant, UTC ms
  let touched = false;                     // the user has moved something since opening
  const frac = ms => clamp((ms - start) / (end - start));

  function buildWeek() {
    end = Date.now();
    start = Math.floor(end / HOUR) * HOUR - SPAN_H * HOUR;
    night.textContent = ''; ticks.textContent = ''; days.textContent = '';
    // night shading: the real sun, hour by hour (no sun data is invented; this is the solar equation)
    let run = -1;
    const flush = k => {
      if (run < 0) return;
      const i = el('i'); i.style.left = `${(frac(start + run * HOUR) * 100).toFixed(3)}%`;
      i.style.width = `${((k - run) * HOUR / (end - start) * 100).toFixed(3)}%`;
      night.appendChild(i); run = -1;
    };
    for (let k = 0; k <= SPAN_H; k++) {
      const dark = sunPosition(new Date(start + k * HOUR), 53.4, -8.0).elevation < -0.8;
      if (dark && run < 0) run = k; else if (!dark) flush(k);
      // a tick at each Dublin midnight, a weekday word at each noon
      const w = wall(start + k * HOUR);
      if (w.h === 0 && w.mi === '00' && k > 0) { const t = el('i', 'tk'); t.style.left = `${(frac(start + k * HOUR) * 100).toFixed(3)}%`; ticks.appendChild(t); }
      if (w.h === 12 && w.mi === '00') { const s = el('span', null, w.wd); s.style.left = `${(frac(start + k * HOUR) * 100).toFixed(3)}%`; days.appendChild(s); }
    }
    flush(SPAN_H + 1);
  }

  function snap(ms) {
    if (ms >= end - HOUR * 0.25) return end;
    return clamp(Math.round(ms / HOUR) * HOUR, start, end);
  }

  function syncUI() {
    const f = frac(target);
    mk.style.left = `${(f * 100).toFixed(3)}%`;
    when.textContent = timeText(target);
    track.setAttribute('aria-valuenow', String(Math.round((target - start) / HOUR)));
    track.setAttribute('aria-valuetext', when.textContent);
  }

  // ───────────────────────── open / close ─────────────────────────
  function setOpen(on) {
    if (on === inst.open) return;
    inst.open = on;
    root.classList.toggle('open', on);
    head.setAttribute('aria-expanded', String(on));
    panel.setAttribute('aria-hidden', String(!on));
    track.tabIndex = on ? 0 : -1;
    for (const b of btns.values()) b.tabIndex = on ? 0 : -1;
    if (on) {
      buildWeek();
      target = end;
      syncUI();
    } else {
      release();
    }
  }
  head.addEventListener('click', () => {
    if (!inst.open) ctx.mod.scrub?.hide?.();          // scrub.js and this can't both own the sky
    setOpen(!inst.open); head.blur();
  });

  function chooseEnv(id) {
    inst.env = id; touched = true;
    for (const [k, b] of btns) { b.classList.toggle('on', k === id); b.setAttribute('aria-pressed', String(k === id)); }
  }
  btns.get('live').classList.add('on');

  // ───────────────────────── pointer + keys ─────────────────────────
  let dragging = false;
  function fromPointer(e) {
    const r = track.getBoundingClientRect();
    const f = clamp((e.clientX - r.left) / Math.max(1, r.width));
    target = snap(start + f * (end - start));
    touched = true;
    syncUI();
  }
  track.addEventListener('pointerdown', e => {
    if (!inst.open) return;
    dragging = true; root.classList.add('drag');
    try { track.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    fromPointer(e); e.preventDefault();
  });
  track.addEventListener('pointermove', e => { if (dragging) fromPointer(e); });
  const endDrag = e => {
    if (!dragging) return;
    dragging = false; root.classList.remove('drag');
    try { track.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);

  track.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    let ms = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') ms = target - (e.shiftKey ? DAY : HOUR);
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') ms = target + (e.shiftKey ? DAY : HOUR);
    else if (e.key === 'Home') ms = start;
    else if (e.key === 'End') ms = end;
    if (ms == null) return;
    e.preventDefault();
    target = snap(ms); touched = true; syncUI();
  });

  const onKey = e => { if (e.key === 'Escape' && inst.open) { e.preventDefault(); setOpen(false); } };
  window.addEventListener('keydown', onKey);

  // ───────────────────────── driving the model ─────────────────────────
  let base = null;           // overrides as they were before we touched them
  let cur = 0;               // the instant the sky is at (UTC ms); chases `target`
  let returning = false;

  const wrap = r => r - Math.round(r / DAY) * DAY;           // into -12 h … +12 h
  function glide(goal, dt, tau) {
    // the day changes at once, the time of day travels the short way round
    const r = wrap(cur - goal) * Math.exp(-dt / tau);
    cur = goal + r;
    return Math.abs(r);
  }

  function capture() {
    if (base) return;
    base = { _t0: model._t0, hadT: 't' in ov, t: ov.t ? ov.t.getTime() : 0, active: ov.active };
    for (const k of [...KEYS, 'fast', 'sunScale', 'simulated']) if (k in ov) base[k] = ov[k];
    cur = model.now.getTime();
  }

  function scrubBusy() { const s = ctx.mod.scrub; return !!(s && (s.visible || s.active || s.returning)); }

  /** Let go: weather and flags at once (the model eases), the sun glides home, then ov.t is given back. */
  function release() {
    touched = false; inst.active = false;
    if (!base) return;
    for (const k of [...KEYS, 'fast', 'sunScale', 'simulated']) { if (k in base) ov[k] = base[k]; else delete ov[k]; }
    ov.active = !!base.active;
    returning = true;
  }

  function finish() {
    const o = base; base = null; returning = false;
    if (!o) return;
    if (o.hadT) { ov.t = new Date(o.t + (performance.now() - o._t0)); model._t0 = performance.now(); }
    else { delete ov.t; model._t0 = o._t0; }
    ov.active = !!o.active;
  }

  inst.update = (c, dt) => {
    inst.busy = !!base;

    if (returning && base) {
      const home = base.hadT ? base.t + (performance.now() - base._t0) : Date.now();
      const left = glide(home, dt, c.reduced ? 0.04 : 0.55);
      ov.t = new Date(cur); model._t0 = performance.now();
      if (left < 5 * 60000) finish();
      return;
    }

    if (inst.open && Date.now() - end > 15 * 60000 && !dragging) {      // the week has moved on; rebuild it
      const keep = target; buildWeek(); target = clamp(keep, start, end); syncUI();
    }

    if (!touched) return;
    if (scrubBusy()) { ctx.mod.scrub.hide?.(); return; }   // wait until scrub has handed the sky back
    capture();

    inst.active = true;
    glide(target, dt, c.reduced ? 0.04 : 0.45);
    ov.t = new Date(cur);
    model._t0 = performance.now();                           // hold the sky still at ov.t
    const e = ENVS.find(x => x.id === inst.env);
    for (const k of KEYS) { if (e && e[k] != null) ov[k] = e[k]; else if (!(base && k in base)) delete ov[k]; else ov[k] = base[k]; }
    ov.sunScale = smooth(-1, 9, model.sunPos.elevation);     // no sun below the horizon, whatever the word says
    ov.fast = true; ov.simulated = true; ov.active = true;
  };

  inst.dispose = () => {
    window.removeEventListener('keydown', onKey);
    if (base) { release(); finish(); }
    root.remove();
  };

  return inst;
}
