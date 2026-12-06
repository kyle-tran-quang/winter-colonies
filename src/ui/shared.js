// Helpers shared by the three UI modules (cursor, label, scrub). No state of its own beyond
// the one stylesheet link and the smoothed day/night tone.

import { PAL } from '../palette.js';

export const DASH = '–';
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** "21 Jun 2025" from a Date, in UTC (all Open-Meteo times used here are GMT). */
export const dateLabel = d => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

/**
 * Load ui.css once (shared by every ui module, whichever loads first). Resolves when the sheet
 * has loaded, or after a short timeout, so a missing sheet can never block boot.
 */
let cssPromise = null;
export function ensureCSS() {
  if (cssPromise) return cssPromise;
  cssPromise = new Promise(resolve => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./ui.css', import.meta.url).href;
    link.dataset.wc = 'ui';
    const done = () => resolve();
    link.addEventListener('load', done, { once: true });
    link.addEventListener('error', done, { once: true });
    setTimeout(done, 2000);
    document.head.appendChild(link);
  });
  return cssPromise;
}

/** Resolves once Gambetta (regular + italic) is usable, or after `ms`. Never blocks forever. */
export function fontsReady(ms = 2500) {
  if (!document.fonts || !document.fonts.load) return Promise.resolve();
  const load = Promise.all([
    document.fonts.load('13px Gambetta'),
    document.fonts.load('italic 13px Gambetta'),
  ]).catch(() => {});
  return Promise.race([load, new Promise(r => setTimeout(r, ms))]);
}

const hex = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const INK = hex(PAL.ink), PAPER = hex(PAL.paper), AGAR = hex(PAL.agar), PEAT = hex(PAL.peat);
let wTone = null, lastTime = -1, lastTone = '';

/**
 * Keeps --wc-ink (text and hairline colour) and --wc-halo (a faint opposite-tone glow that keeps type
 * legible over any part of the field) current on #ui: ink by day, paper by night.
 * The cross-over is narrow (model.day 0.38 to 0.62) because a linear blend would spend a long dusk in
 * mid-grey, the one colour you cannot read against a mid-tone field. The tone then follows a ~1.2 s
 * low-pass so a time-scrub (which moves the sun instantly) fades rather than flips.
 * Safe to call from every ui module each frame; only the first caller per frame does the work.
 */
export function syncTone(ctx, dt = 0.016) {
  if (lastTime === ctx.time) return;
  lastTime = ctx.time;
  const target = smooth(0.38, 0.62, ctx.model.day);   // 0 night … 1 day
  wTone = wTone === null ? target : wTone + (target - wTone) * (1 - Math.exp(-dt / 1.2));
  const ink = INK.map((c, k) => Math.round(mix(PAPER[k], c, wTone)));
  const halo = AGAR.map((c, k) => Math.round(mix(PEAT[k], c, wTone)));
  const s = ink.join(' ') + '|' + halo.join(' ');
  if (s === lastTone) return;
  lastTone = s;
  ctx.ui.style.setProperty('--wc-ink', ink.join(' '));
  ctx.ui.style.setProperty('--wc-halo', halo.join(' '));
}

/** True if the event started on an interactive piece of our own UI (the tag, the year thread). */
export function onUI(e) {
  return e.target instanceof Element && !!e.target.closest('[data-wc-ui]');
}
