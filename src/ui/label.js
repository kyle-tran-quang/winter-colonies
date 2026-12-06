// The specimen tag: a small hairline-ruled label that says, in a few lines, what the weather and the
// daylight are doing at one station. Not a card, not a widget: type, a ruled edge, one seasonal curve.
//
// Reads only real data: model.facts / model.stations / feed.om / the solar equations, or (while the hidden
// time-scrub is active) the real Open-Meteo archive values that scrub.js fetched. Missing values are an
// en dash, never a plausible-looking number. Shows Dublin by default; on bus 'hover' {i} or 'breathe' {i}
// it cross-fades to that station and returns after 4 s.

import { STATIONS } from '../data/sources.js';
import { ensureCSS, fontsReady, syncTone, DASH, clamp, dateLabel } from './shared.js';

const NS = 'http://www.w3.org/2000/svg';
const RETURN_S = 4;           // seconds without hover before the tag goes back to Dublin
const SWAP_MS = 160;          // fade out, swap, fade in: ~320 ms in all
const LONG_PRESS_MS = 600;    // long-press on the time reveals the hidden year thread
const NBSP = '\u00a0';
const HOURS_MIN = 6, HOURS_MAX = 18.5;   // fixed y-range of the year curve so stations are comparable

let timeFmt = null;
try { timeFmt = new Intl.DateTimeFormat('en-IE', { timeZone: 'Europe/Dublin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); } catch { /* fall back to UTC */ }
const clockText = d => (timeFmt ? timeFmt.format(d) : d.toISOString().slice(11, 16));

function fmtSun(min) {
  if (min == null) return DASH;
  const m = Math.round(min);
  return m < 100 ? `${m}${NBSP}min` : `${Math.floor(m / 60)}h${NBSP}${String(m % 60).padStart(2, '0')}m`;
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const svg = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

function fmtLen(sec) {
  if (sec == null) return DASH;
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)}h${NBSP}${String(m % 60).padStart(2, '0')}m`;
}
function fmtDelta(d) {
  if (d == null) return DASH;
  const s = Math.round(Math.abs(d));
  if (s === 0) return 'the same as yesterday';
  return `${s}${NBSP}s ${d < 0 ? 'shorter' : 'longer'} than yesterday`;
}
function fmtAge(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'just now';
  if (m < 90) return `${m}${NBSP}min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}${NBSP}h ago`;
  return `${Math.round(h / 24)}${NBSP}days ago`;
}

export default async function create(ctx) {
  await ensureCSS();
  await fontsReady();

  const { bus, feed, model, ui } = ctx;
  const inst = { shown: 0, collapsed: false };

  // ───────────────────────── DOM ─────────────────────────
  const tag = el('div', 'wc-tag');
  tag.setAttribute('data-wc-ui', '');
  tag.setAttribute('role', 'group');
  tag.setAttribute('aria-live', 'off');

  const body = el('div', 'wc-body');
  body.setAttribute('aria-hidden', 'true');   // the group's aria-label carries the sentence summary

  const head = el('div', 'wc-head');
  const nameEl = el('span', 'wc-name wc-fade');
  const timeEl = el('span', 'wc-time');
  head.append(nameEl, timeEl);

  const rule = el('div', 'wc-rule');

  const mid = el('div', 'wc-mid wc-fade');
  const days = el('div', 'wc-days');
  const lenP = el('p', 'wc-len');
  const lenN = el('span', 'n'), lenU = el('span', 'u', 'of daylight');
  lenP.append(lenN, lenU);
  const deltaP = el('p', 'wc-delta');
  days.append(lenP, deltaP);
  const curve = svg('svg', { class: 'wc-curve', 'aria-hidden': 'true', focusable: 'false' });
  mid.append(days, curve);

  const data = el('div', 'wc-data wc-fade');
  const cell = (label) => {
    const c = el('span', 'c'), v = el('span', 'v', DASH), k = el('span', 'k', label);
    c.append(v, k); data.appendChild(c); return v;
  };
  const vSun = cell('sun today'), vCloud = cell('cloud'), vTemp = cell('air'), vWind = cell('wind');

  const foot = el('div', 'wc-foot');
  const srcEl = el('span', 'src', 'Open-Meteo · Met Éireann');
  const spEl = el('span', 'sp');
  const stEl = el('span', 'st');
  foot.append(srcEl, spEl, stEl);

  body.append(head, rule, mid, data, foot);

  const mark = el('button', 'wc-mark');
  mark.type = 'button';
  mark.setAttribute('aria-label', 'Fold the tag into a dot');
  mark.setAttribute('aria-expanded', 'true');

  tag.append(body, mark);
  ui.appendChild(tag);

  // ───────────────────────── state ─────────────────────────
  let want = 0, swapping = false;
  let lastHoverI = -1, noHoverSince = 0, holdUntil = 0;
  const disp = { len: null, delta: null, sun: null, cloud: null, temp: null, wind: null };
  const shownStr = { name: '', time: '', len: '', delta: '', sun: '', cloud: '', temp: '', wind: '', st: '', stItalic: null, aria: '' };
  let snapNext = true;
  let curveKey = '', lastDoy = -1;
  const solarCache = new Map();

  // ───────────────────────── layout ─────────────────────────
  function place(c = ctx) {
    const r = c.layout && c.layout.labelRect;
    if (!r) return;
    const right = Math.max(8, c.view.w - (r.x + r.w));
    const bottom = Math.max(8, c.view.h - (r.y + r.h));
    tag.style.right = `${right}px`;
    tag.style.bottom = `${bottom}px`;
    tag.style.left = 'auto'; tag.style.top = 'auto';
    const w = Math.round(r.w);
    tag.style.width = `${w}px`;
    const tight = w < 330;
    tag.classList.toggle('tight', tight);
    drawCurve(true);
  }

  // ───────────────────────── year curve ─────────────────────────
  function curveW() { return tag.classList.contains('tight') ? 108 : 140; }

  /** Catmull-Rom through the 53 weekly samples, evaluated at 1 px steps. */
  function resample(samples, W) {
    const n = samples.length, out = [];
    for (let x = 0; x <= W; x++) {
      const u = (x / W) * (n - 1), k = Math.min(n - 2, Math.floor(u)), t = u - k;
      const p0 = samples[Math.max(0, k - 1)], p1 = samples[k], p2 = samples[k + 1], p3 = samples[Math.min(n - 1, k + 2)];
      out.push(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t));
    }
    return out;
  }

  // Day-of-year of the June solstice (21 Jun; 172 in a common year). The curve starts here.
  const SOLSTICE_DOY = 172;
  /** Days elapsed since the most recent June solstice, for a day-of-year, wrapping across New Year. */
  function rollDays(doy) { return ((doy - SOLSTICE_DOY) % 365 + 365) % 365; }

  let curvePts = null, curveParts = null;
  function drawCurve(force) {
    const W = curveW(), H = 28;
    const year = model.now.getUTCFullYear();
    const key = `${inst.shown}|${W}|${year}`;
    if (!force && key === curveKey) return;
    curveKey = key; lastDoy = -1;
    const s = STATIONS[inst.shown];
    let samples;
    try { samples = model.yearCurve(s.lat, s.lon); } catch { samples = null; }
    // The x-axis is a rolling year from one summer solstice to the next, NOT Jan to Dec.
    // A calendar axis parks every winter against the right edge, hiding the turn that
    // this whole piece is about. Rolling, December sits in the middle of the trough with
    // the climb visible to its right. Rotate the Jan–Dec samples so index 0 = 21 June.
    if (samples && samples.length) {
      const n = samples.length;
      const start = Math.round(((SOLSTICE_DOY - 1) / 364) * (n - 1));
      samples = [...samples.slice(start, n - 1), ...samples.slice(0, start + 1)];
    }
    curve.replaceChildren();
    curve.setAttribute('width', W); curve.setAttribute('height', H);
    curve.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const base = 24.5;
    // axis + 12 month ticks, starting from the June solstice
    const cum = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    let axis = `M0 ${base}H${W}`;
    cum.forEach(d => {
      const x = Math.round((rollDays(d + 1) / 365) * W) + 0.5;
      axis += `M${x} ${base}v2.5`;
    });
    curve.appendChild(svg('path', { class: 'ax', d: axis }));
    if (!samples || !samples.length) { curvePts = null; return; }
    const ys = resample(samples, W).map(h => base - 3 - ((clamp((h - HOURS_MIN) / (HOURS_MAX - HOURS_MIN))) * (base - 3 - 2.5)));
    curvePts = ys;
    curveParts = {
      past: svg('path', { class: 'past' }),
      fut: svg('path', { class: 'fut' }),
      drop: svg('path', { class: 'drop' }),
      you: svg('circle', { class: 'you', r: 2.3 }),
    };
    curve.append(curveParts.drop, curveParts.fut, curveParts.past, curveParts.you);
    curveParts.W = W; curveParts.base = base;
    placeMarker(true);
  }
  function placeMarker(force) {
    if (!curvePts || !curveParts) return;
    const doy = model.doy();
    if (!force && doy === lastDoy) return;
    lastDoy = doy;
    const W = curveParts.W;
    const x = clamp(rollDays(doy) / 365) * W;
    const xi = Math.round(x);
    const y = curvePts[xi];
    let past = '', fut = '';
    for (let k = 0; k <= W; k++) {
      const pt = `${k} ${curvePts[k].toFixed(2)}`;
      if (k <= xi) past += (k === 0 ? 'M' : 'L') + pt;
      if (k >= xi) fut += (k === xi ? 'M' : 'L') + pt;
    }
    curveParts.past.setAttribute('d', past);
    curveParts.fut.setAttribute('d', fut);
    curveParts.drop.setAttribute('d', `M${xi + 0.5} ${(y + 3).toFixed(2)}V${curveParts.base}`);
    curveParts.you.setAttribute('cx', xi + 0.5);
    curveParts.you.setAttribute('cy', y.toFixed(2));
  }

  // ───────────────────────── data → text ─────────────────────────
  function solarDay(i, when) {
    const key = `${i}|${when.getUTCFullYear()}-${when.getUTCMonth()}-${when.getUTCDate()}`;
    let r = solarCache.get(key);
    if (!r) {
      try {
        const a = model.sunTimesFor(i, when);
        const b = model.sunTimesFor(i, new Date(when.getTime() - 86400000));
        r = { len: a.dayLengthSec, delta: a.dayLengthSec - b.dayLengthSec };
      } catch { r = { len: null, delta: null }; }
      if (solarCache.size > 400) solarCache.clear();
      solarCache.set(key, r);
    }
    return r;
  }

  /** Targets for one station: the numbers the tag should be showing right now (null = unknown). */
  function read(i) {
    const ov = ctx.overrides, scrub = ctx.mod.scrub;
    const out = { len: null, delta: null, sun: null, cloud: null, temp: null, wind: null, caption: null, italic: false };
    const archive = !!(scrub && scrub.active);

    // daylight: the feed's own daily record when live, otherwise the solar equations for the instant on show
    const f = !archive && !ov.t ? model.facts(i) : null;
    if (f) { out.len = f.dayLen; out.delta = f.delta; }
    else { const d = solarDay(i, archive ? scrub.date : model.now); out.len = d.len; out.delta = d.delta; }

    if (archive) {
      const a = scrub.at(i);
      if (a) { out.sun = a.sunMin; out.cloud = a.cloud; out.temp = a.temp; out.wind = a.wind; }
      out.caption = `archive · ${dateLabel(scrub.date)}`; out.italic = false;
    } else {
      const om = feed.om && feed.om[i];
      if (om) {
        const st = model.stations[i];
        out.cloud = st.cloud * 100; out.temp = st.temp; out.wind = st.wind;
        if (f) out.sun = f.sunToday / 60;
        else if (!ov.t) { const d = om.daily, k = d.day.findIndex(x => x.toISOString().slice(0, 10) === om.time.toISOString().slice(0, 10)); if (k >= 0 && d.sunshine[k] != null) out.sun = d.sunshine[k] / 60; }
      }
      if (ov.simulated) {   // sim.js: only what it really drives (cloud, wind) is shown; temperature and sun minutes are unknown
        out.temp = null; out.sun = null;
        out.caption = 'simulated'; out.italic = true;
      }
      else if (scrub && scrub.notice) { out.caption = scrub.notice; out.italic = true; }
      else if (ov.active) { out.caption = 'preview'; out.italic = true; }
      else if (feed.status === 'cached' || feed.status === 'offline') {
        out.caption = feed.omAt ? `last heard ${fmtAge(Date.now() - feed.omAt)}` : 'no word yet';
      } else if (feed.status === 'live') {
        const age = Date.now() - feed.omAt;
        out.caption = age < 10 * 60000 ? 'live' : `heard ${fmtAge(age)}`;
      } else out.caption = 'listening';
    }
    return out;
  }

  const tw = (cur, tgt, a) => (tgt == null ? null : cur == null || Math.abs(tgt - cur) < 0.004 ? tgt : cur + (tgt - cur) * a);
  const setText = (node, key, text) => { if (shownStr[key] !== text) { shownStr[key] = text; node.textContent = text; } };

  function render(r, dt, c) {
    const a = snapNext || c.reduced ? 1 : 1 - Math.exp(-dt / 0.55);
    for (const k of ['len', 'delta', 'sun', 'cloud', 'temp', 'wind']) disp[k] = tw(snapNext ? null : disp[k], r[k], a);
    snapNext = false;

    const s = STATIONS[inst.shown];
    setText(nameEl, 'name', s.name);
    setText(lenN, 'len', fmtLen(disp.len));
    setText(deltaP, 'delta', fmtDelta(disp.delta));
    setText(vSun, 'sun', fmtSun(disp.sun));
    setText(vCloud, 'cloud', disp.cloud == null ? DASH : `${Math.round(disp.cloud)}${NBSP}%`);
    setText(vTemp, 'temp', disp.temp == null ? DASH : `${disp.temp.toFixed(1).replace('-', '−')}${NBSP}°C`);
    setText(vWind, 'wind', disp.wind == null ? DASH : `${Math.round(disp.wind)}${NBSP}km/h`);
    setText(stEl, 'st', r.caption || '');
    if (shownStr.stItalic !== r.italic) { shownStr.stItalic = r.italic; stEl.style.fontStyle = r.italic ? 'italic' : ''; }

    // the one sentence a screen reader gets
    const lenSec = disp.len, h = lenSec == null ? null : Math.floor(Math.round(lenSec / 60) / 60), m = lenSec == null ? null : Math.round(lenSec / 60) % 60;
    const scrubbing = !!(ctx.mod.scrub && ctx.mod.scrub.active);
    const bits = [`${s.name}, ${shownStr.time}.`];
    if (lenSec != null) bits.push(`Daylight ${h} hours ${m} minutes, ${fmtDelta(disp.delta).replace(NBSP, ' ')}.`);
    const w = [];
    if (disp.sun != null) w.push(`${Math.round(disp.sun)} minutes of sun ${scrubbing ? 'that day' : 'today'}`);
    if (disp.cloud != null) w.push(`cloud ${Math.round(disp.cloud)} percent`);
    if (disp.temp != null) w.push(`${disp.temp.toFixed(1)} degrees Celsius`);
    if (disp.wind != null) w.push(`wind ${Math.round(disp.wind)} kilometres per hour`);
    bits.push(w.length ? w.join(', ') + '.' : 'Weather readings are not available.');
    bits.push(`Data from Open-Meteo and Met Éireann${r.caption ? ', ' + r.caption : ''}.`);
    const aria = bits.join(' ').replace(/\u00a0/g, ' ');
    if (aria !== shownStr.aria) { shownStr.aria = aria; tag.setAttribute('aria-label', aria); }
  }

  // ───────────────────────── station swapping ─────────────────────────
  function request(i) {
    if (i < 0 || i >= STATIONS.length) return;
    want = i;
  }
  function startSwap() {
    swapping = true;
    tag.classList.add('swapping');
    setTimeout(() => {
      inst.shown = want; snapNext = true;
      drawCurve(true);
      requestAnimationFrame(() => { tag.classList.remove('swapping'); swapping = false; });
    }, ctx.reduced ? 1 : SWAP_MS);
  }
  inst.show = (i, holdS = 0) => { request(i); if (holdS) holdUntil = Math.max(holdUntil, ctx.time + holdS); };

  const offs = [
    bus.on('hover', ({ i }) => {
      lastHoverI = i;
      if (i >= 0) request(i); else noHoverSince = ctx.time;
    }),
    bus.on('breathe', ({ i }) => { request(i); holdUntil = ctx.time + RETURN_S; lastHoverI = i; noHoverSince = ctx.time; }),
  ];

  // ───────────────────────── fold to a dot ─────────────────────────
  let foldTimer = 0;
  function fold(collapse) {
    clearTimeout(foldTimer);
    inst.collapsed = collapse;
    mark.setAttribute('aria-expanded', String(!collapse));
    mark.setAttribute('aria-label', collapse ? 'Unfold the tag' : 'Fold the tag into a dot');
    if (collapse) {
      tag.classList.add('collapsing');
      foldTimer = setTimeout(() => tag.classList.add('collapsed'), ctx.reduced ? 1 : 380);
    } else {
      tag.classList.remove('collapsed');
      requestAnimationFrame(() => requestAnimationFrame(() => tag.classList.remove('collapsing')));
    }
  }
  mark.addEventListener('click', e => { fold(!inst.collapsed); if (e.detail > 0) mark.blur(); });   // no focus ring after a mouse click

  // long-press on the time reveals the year thread (same as pressing S)
  let lp = 0;
  const lpCancel = () => { clearTimeout(lp); lp = 0; };
  timeEl.addEventListener('pointerdown', () => {
    lpCancel();
    lp = setTimeout(() => { lp = 0; ctx.mod.scrub?.toggle?.(); }, LONG_PRESS_MS);
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) timeEl.addEventListener(t, lpCancel);
  tag.addEventListener('contextmenu', e => e.preventDefault());

  // ───────────────────────── frame ─────────────────────────
  inst.update = (c, dt) => {
    syncTone(c, dt);

    // return to Dublin after a few quiet seconds
    if (!swapping && want !== 0 && lastHoverI < 0 && c.time > holdUntil && c.time - noHoverSince > RETURN_S) want = 0;
    if (!swapping && want !== inst.shown) startSwap();

    // local time (Europe/Dublin), only re-written when the minute turns over
    const t = clockText(model.now);
    setText(timeEl, 'time', t);

    drawCurve(false);
    placeMarker(false);

    render(read(inst.shown), dt, c);

    if (!tag.classList.contains('ready')) tag.classList.add('ready');
  };

  inst.resize = c => place(c);
  place();

  inst.dispose = () => {
    offs.forEach(f => f());
    clearTimeout(foldTimer); lpCancel();
    tag.remove();
  };

  return inst;
}
