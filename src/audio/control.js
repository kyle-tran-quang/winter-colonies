// The sound on/off control: the italic word "sound" over a hairline, which becomes "silence" while
// the sound is on. Self-contained: it injects its own <style> (every class is prefixed `wc-snd-`/`wc-snd`),
// builds its own element inside ctx.ui, and is the only thing of ours with pointer-events.
// Colour follows the day: PAL.ink on the pale field, PAL.paper on the dark one, with a narrow
// cross-over (a mid-grey label over a mid-tone field is unreadable) and a ~1.2 s low-pass.

import { PAL } from '../palette.js';
import { clamp, lerp, smooth } from './dsp.js';

const hex = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const INK = hex(PAL.ink), PAPER = hex(PAL.paper), AGAR = hex(PAL.agar), PEAT = hex(PAL.peat);

const CSS = `
.wc-snd {
  position: fixed; z-index: 6; margin: 0; padding: 12px 14px;
  left: calc(14px + env(safe-area-inset-left, 0px)); top: calc(12px + env(safe-area-inset-top, 0px));
  border: 0; border-radius: 0; background: none; box-shadow: none; appearance: none; -webkit-appearance: none;
  font: italic 400 13px/1 Gambetta, 'Iowan Old Style', Georgia, serif;
  letter-spacing: .02em; font-kerning: normal; text-rendering: optimizeLegibility; -webkit-font-smoothing: antialiased;
  color: rgb(var(--wc-snd-ink, 29 34 28) / .82);
  text-shadow: 0 0 7px rgb(var(--wc-snd-halo, 219 218 208) / .6), 0 0 2px rgb(var(--wc-snd-halo, 219 218 208) / .45);
  pointer-events: auto; cursor: pointer;
  -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
  opacity: 0; transition: opacity 1.8s ease .5s;
}
.wc-snd.wc-snd-ready { opacity: 1; }
.wc-snd-t { position: relative; display: inline-block; padding-bottom: 4px; transition: opacity .28s ease; }
.wc-snd-t::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 1px;
  background: currentColor; opacity: .5; transform-origin: 0 50%;
  transition: opacity .5s ease, transform 1.2s cubic-bezier(.2, .7, .2, 1);
}
.wc-snd:hover .wc-snd-t::after, .wc-snd:focus-visible .wc-snd-t::after { opacity: .95; }
.wc-snd.wc-snd-on .wc-snd-t::after { opacity: .8; }
.wc-snd.wc-snd-swap .wc-snd-t { opacity: 0; }
.wc-snd:focus { outline: none; }
.wc-snd:focus-visible { outline: 1px solid rgb(var(--wc-snd-ink, 29 34 28) / .55); outline-offset: -4px; }
@media (prefers-reduced-motion: reduce) { .wc-snd, .wc-snd-t, .wc-snd-t::after { transition-duration: .01s; transition-delay: 0s; } }
`;

export function createControl(ctx, onToggle) {
  const host = ctx.ui || document.body;
  const style = document.createElement('style');
  style.setAttribute('data-wc-snd', '');
  style.textContent = CSS;
  document.head.appendChild(style);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'wc-snd';
  btn.setAttribute('data-wc-ui', '');            // tells cursor.js a press here is ours (no bud, no breath)
  btn.setAttribute('aria-keyshortcuts', 'M');
  const t = document.createElement('span');
  t.className = 'wc-snd-t';
  t.textContent = 'sound';
  btn.appendChild(t);
  host.appendChild(btn);

  btn.addEventListener('click', e => { e.preventDefault(); onToggle(); if (e.detail > 0) btn.blur(); });   // a mouse click leaves no focus ring behind; keyboard keeps it

  // reveal once the serif is in (the ui layer declares @font-face); never wait long
  const reveal = () => requestAnimationFrame(() => btn.classList.add('wc-snd-ready'));
  let revealed = false;
  const go = () => { if (!revealed) { revealed = true; reveal(); } };
  if (document.fonts && document.fonts.load) {
    Promise.race([
      document.fonts.load('italic 13px Gambetta').catch(() => {}),
      new Promise(r => setTimeout(r, 1500)),
    ]).then(go);
  } else go();

  let swapTimer = 0, shown = 'sound';
  function setLabel(on) {
    const want = on ? 'silence' : 'sound';
    btn.classList.toggle('wc-snd-on', on);
    if (want === shown) return;
    shown = want;
    btn.classList.add('wc-snd-swap');
    clearTimeout(swapTimer);
    swapTimer = setTimeout(() => { t.textContent = want; btn.classList.remove('wc-snd-swap'); }, 260);
  }

  let wTone = null, last = '';
  function tone(day, dt) {
    const target = smooth(0.38, 0.62, day);                       // 0 night … 1 day
    wTone = wTone === null ? target : wTone + (target - wTone) * (1 - Math.exp(-clamp(dt, 0, 0.25) / 1.2));
    const ink = INK.map((c, k) => Math.round(lerp(PAPER[k], c, wTone))).join(' ');
    const halo = AGAR.map((c, k) => Math.round(lerp(PEAT[k], c, wTone))).join(' ');
    const s = ink + '|' + halo;
    if (s === last) return;
    last = s;
    btn.style.setProperty('--wc-snd-ink', ink);
    btn.style.setProperty('--wc-snd-halo', halo);
  }

  return {
    el: btn,
    setLabel,
    tone,
    dispose() {
      clearTimeout(swapTimer);
      btn.remove();
      style.remove();
    },
  };
}
