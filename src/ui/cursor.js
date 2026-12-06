// Cursor: keeps ctx.pointer current and turns three gestures into events. None of them touches data.
//
//  a) borrowed sun  The pointer is a lamp. Other modules read ctx.pointer {x,y,down,active}.
//                   This module only draws a hairline ring that replaces the OS cursor.
//  b) breathe       Press and hold ~450 ms on a colony: bus 'breathe' {i,x,y} and
//                   inst.breath = {i,x,y,t}. (x,y = where the finger/pointer is, CSS px; i = colony.)
//                   Hovering a colony also emits 'hover' {i} on change (-1 = none).
//  c) inoculate     A quick click/tap on empty field plants a bud: inst.buds gets
//                   {x,y,r0,born,seed} (max 12, oldest dropped, removed after 360 s) and bus 'bud' {x,y}.
//                   r0 is the bud's starting radius in CSS px, ~6% of the base colony radius, jittered.
//
// Pointer coordinates are CSS px, origin top-left (same space as ctx.layout).

import { stationAt } from '../layout.js';
import { ensureCSS, onUI, syncTone, clamp } from './shared.js';

const HOLD_MS = 450;          // press-and-hold that becomes a breath
const TAP_MS = 500;           // longest press that still counts as a click
const SLOP = 10;              // px of travel before a press stops being a click / hold
const TOUCH_IDLE_S = 4;       // a touch lamp goes out after this long without movement
const MAX_BUDS = 12;
const BUD_LIFE_S = 360;

export default async function create(ctx) {
  await ensureCSS();

  const ptr = ctx.pointer;
  const inst = { buds: [], breath: null, hover: -1 };

  const ring = document.createElement('div');
  ring.className = 'wc-ring';
  ring.setAttribute('aria-hidden', 'true');
  ring.innerHTML = '<i></i>';
  ctx.ui.appendChild(ring);

  // ring position (smoothed) vs target
  let rx = 0, ry = 0, snapped = false;
  let lastType = 'mouse';
  let lastMoveT = 0;
  let hideOS = false;

  // press bookkeeping
  let touchHoverTimer = 0;
  let press = null;   // { id, x, y, t0, i, onUI, fired, timer }

  function setHover(i) {
    if (i === inst.hover) return;
    inst.hover = i;
    ring.classList.toggle('near', i >= 0);
    ctx.bus.emit('hover', { i });
  }

  function overUI(e) { return onUI(e); }

  function updatePointer(e) {
    ptr.x = e.clientX; ptr.y = e.clientY;
    ptr.active = true;
    lastType = e.pointerType || 'mouse';
    lastMoveT = ctx.time;
    if (!snapped) { rx = ptr.x; ry = ptr.y; snapped = true; }
    ring.classList.add('on');
    if (!hideOS && lastType !== 'touch') { hideOS = true; document.documentElement.classList.add('wc-cursor'); }
  }

  function refreshHover(e) {
    const ui = e ? overUI(e) : false;
    ring.classList.toggle('ui', ui);
    if (ui || !ctx.layout) { setHover(-1); return; }
    setHover(stationAt(ctx.layout, ptr.x, ptr.y));
  }

  function clearPress() {
    if (press) clearTimeout(press.timer);
    press = null;
    ring.classList.remove('hold', 'down');
  }

  function onMove(e) {
    if (!e.isPrimary) return;
    updatePointer(e);
    refreshHover(e);
    if (press && press.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) {
      // it became a drag: the lamp is being carried, not a click or a hold
      press.moved = true;
      clearTimeout(press.timer);
      ring.classList.remove('hold');
    }
  }

  function onDown(e) {
    if (!e.isPrimary) return;
    updatePointer(e);
    const ui = overUI(e);
    refreshHover(e);
    ptr.down = !ui;
    if (ui) return;                       // taps on the tag / thread belong to them
    clearPress();
    const i = stationAt(ctx.layout, e.clientX, e.clientY);
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, t0: performance.now(), i, moved: false, fired: false, timer: 0 };
    ring.classList.add('down');
    if (i >= 0) {
      ring.classList.add('hold');
      press.timer = setTimeout(() => {
        if (!press || press.moved || press.fired) return;
        press.fired = true;
        const x = ptr.x, y = ptr.y;
        inst.breath = { i, x, y, t: ctx.time };
        ctx.bus.emit('breathe', { i, x, y });
        ring.classList.remove('hold');
      }, HOLD_MS);
    }
  }

  function onUp(e) {
    if (!e.isPrimary) return;
    updatePointer(e);
    ptr.down = false;
    const p = press;
    clearPress();
    if (!p || p.id !== e.pointerId) return;
    const dt = performance.now() - p.t0;
    const quick = dt <= TAP_MS && !p.moved && !p.fired;
    if (quick && p.i < 0 && !overUI(e)) plantBud(e.clientX, e.clientY);
    if (lastType === 'touch') {
      // a finger has no hover: a tap on a colony shows its tag, and lifting ends the "hover" a moment later,
      // so the label's own 4 s return starts from the lift (not from when the lamp finally goes out)
      refreshHover(e);
      clearTimeout(touchHoverTimer);
      touchHoverTimer = setTimeout(() => { if (!ptr.down) setHover(-1); }, 350);
    }
  }

  function onCancel(e) {
    if (!e.isPrimary) return;
    ptr.down = false;
    clearPress();
  }

  function plantBud(x, y) {
    const R = ctx.layout ? ctx.layout.R : 90;
    const bud = { x, y, r0: R * (0.05 + Math.random() * 0.025), born: ctx.time, seed: Math.random() };
    inst.buds.push(bud);
    while (inst.buds.length > MAX_BUDS) inst.buds.shift();
    ctx.bus.emit('bud', { x, y });
  }

  function onLeave(e) {
    // the mouse left the window (relatedTarget null). Touch "leaves" after every lift, so ignore it.
    if (e.pointerType === 'touch' || e.relatedTarget) return;
    ptr.active = false; ptr.down = false;
    ring.classList.remove('on');
    clearPress();
    setHover(-1);
  }
  function onBlur() {
    ptr.down = false; clearPress();
  }
  function onContextMenu(e) { if (lastType === 'touch') e.preventDefault(); }   // long-press = breathe, not a menu

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerdown', onDown, { passive: true });
  window.addEventListener('pointerup', onUp, { passive: true });
  window.addEventListener('pointercancel', onCancel, { passive: true });
  document.addEventListener('pointerout', onLeave, { passive: true });
  window.addEventListener('blur', onBlur);
  window.addEventListener('contextmenu', onContextMenu);

  inst.update = (c, dt) => {
    syncTone(c, dt);

    // ring follows the pointer with a short ease (instant under reduced motion)
    if (ptr.active || snapped) {
      const k = c.reduced ? 1 : 1 - Math.exp(-dt / 0.055);
      rx += (ptr.x - rx) * k; ry += (ptr.y - ry) * k;
      ring.style.transform = `translate3d(${rx.toFixed(2)}px,${ry.toFixed(2)}px,0)`;
    }

    // a touch lamp goes out after a few idle seconds
    if (ptr.active && lastType === 'touch' && !ptr.down && c.time - lastMoveT > TOUCH_IDLE_S) {
      ptr.active = false;
      ring.classList.remove('on');
      setHover(-1);
    }

    // buds are ephemeral
    const b = inst.buds;
    for (let k = b.length - 1; k >= 0; k--) if (c.time - b[k].born > BUD_LIFE_S) b.splice(k, 1);
  };

  inst.resize = c => {
    // the colonies moved under a resting pointer: re-evaluate what it is over
    if (ptr.active && c.layout) setHover(stationAt(c.layout, ptr.x, ptr.y));
  };

  inst.dispose = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerdown', onDown);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    document.removeEventListener('pointerout', onLeave);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('contextmenu', onContextMenu);
    clearPress(); clearTimeout(touchHoverTimer);
    document.documentElement.classList.remove('wc-cursor');
    ring.remove();
  };

  return inst;
}
