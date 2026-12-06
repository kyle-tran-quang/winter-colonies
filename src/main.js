// Winter Colonies — composition root.
// Every visual/audio/ui piece is a module that default-exports `create(ctx)` and returns
// an object with any of:  update(ctx, dt)  render(ctx)  resize(ctx)  dispose().
// Modules load independently: if one is missing or throws, the others keep running.
// Contract and per-module responsibilities: ARCHITECTURE.md

import { createGL } from './gl/util.js';
import { DataFeed, STATIONS } from './data/sources.js';
import { Model, readOverrides } from './data/model.js';
import { computeLayout } from './layout.js';
import { Bus } from './bus.js';
import { createFieldCache } from './gl/fieldcache.js';

const q = new URLSearchParams(location.search);

// Draw order matters: field first, then things that sit on it, then fauna.
const MODULES = [
  { key: 'field',  path: q.get('field') === 'stub' ? './gl/field-stub.js' : './gl/field.js', phase: 'render' },
  { key: 'flora',  path: './life/flora.js',    phase: 'render' },   // plants and fungi sit on the agar, under the veins
  { key: 'veins',  path: './gl/veins.js',      phase: 'render' },
  { key: 'bloom',  path: './life/bloom.js',    phase: 'render' },   // sunny-day bouquets: a layer above the colonies and connectors
  { key: 'swarm',  path: './life/swarm.js',    phase: 'render' },
  { key: 'cursor', path: './ui/cursor.js',     phase: 'ui' },
  { key: 'label',  path: './ui/label.js',      phase: 'ui' },
  { key: 'scrub',  path: './ui/scrub.js',      phase: 'ui' },
  { key: 'sim',    path: './ui/sim.js',        phase: 'ui' },
  { key: 'sound',  path: './audio/soundscape.js', phase: 'ui' },
];
const only = q.get('only') ? new Set(q.get('only').split(',')) : null;   // dev: ?only=field,label

async function boot() {
  const canvas = document.getElementById('c');
  let gl;
  try { gl = createGL(canvas); }
  catch (e) { document.body.insertAdjacentHTML('beforeend', `<p style="position:fixed;inset:0;margin:auto;width:20em;height:3em;color:#ddd;font:16px/1.4 Georgia,serif">${e.message}</p>`); return; }

  const feed = new DataFeed();
  const ov = readOverrides();
  const model = new Model(feed, ov);
  const bus = new Bus();
  feed.onUpdate = () => model.onData();

  const ctx = {
    gl, canvas, feed, model, bus, STATIONS,
    ui: document.getElementById('ui'),
    overrides: ov,
    view: { w: 0, h: 0, dpr: 1, pw: 0, ph: 0 },
    layout: null,
    time: 0,                 // seconds since start
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    pointer: { x: -1e4, y: -1e4, down: false, active: false },   // CSS px; cursor.js maintains it
    mod: {},                 // loaded modules by key — so modules can talk to each other
    quality: 1,              // 0.5…1 resolution scale; main lowers it if frames run long
  };
  // Dev: ?quality=1 pins the resolution and disables the governor, so software-rendered
  // screenshots (SwiftShader, ~4 fps) show the true image instead of a half-res fallback.
  const pinned = q.has('quality') ? Math.min(1, Math.max(0.25, parseFloat(q.get('quality')) || 1)) : null;
  if (pinned) ctx.quality = pinned;
  window.__ctx = ctx;
  window.__wc = () => ({
    status: feed.status, day: +model.day.toFixed(3), sunEl: +model.sunPos.elevation.toFixed(1),
    q: ctx.quality, mods: Object.keys(ctx.mod),
    st: model.stations.map((s, i) => `${STATIONS[i].id}: sun ${s.sun.toFixed(2)} cloud ${s.cloud.toFixed(2)} ${s.temp.toFixed(1)}°`),
  });

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * ctx.quality;
    const w = window.innerWidth, h = window.innerHeight;
    ctx.view = { w, h, dpr, pw: Math.round(w * dpr), ph: Math.round(h * dpr) };
    canvas.width = ctx.view.pw; canvas.height = ctx.view.ph;
    ctx.layout = computeLayout(w, h);
    for (const m of Object.values(ctx.mod)) m.resize?.(ctx);
  }
  window.addEventListener('resize', resize);
  resize();

  for (const spec of MODULES) {
    if (only && !only.has(spec.key)) continue;
    try {
      const mod = await import(spec.path);
      const inst = await mod.default(ctx);
      if (inst) { inst._phase = spec.phase; ctx.mod[spec.key] = inst; }
    } catch (e) {
      // A missing optional module is normal while the piece is being built.
      console.warn(`[winter-colonies] module "${spec.key}" skipped: ${e.message}`);
    }
  }
  resize();

  // The substrate pass barely changes between frames at rest, so it is rendered into a texture at a low rate and
  // copied each frame (see gl/fieldcache.js). ?fieldcache=0 renders it directly every frame (reference path).
  let fieldCache = null;
  if (ctx.mod.field && q.get('fieldcache') !== '0') {
    try { fieldCache = createFieldCache(ctx, q.has('fcperiod') ? { period: parseFloat(q.get('fcperiod')) / 1000 } : {}); }
    catch (e) { console.warn(`[winter-colonies] field cache unavailable: ${e.message}`); }
  }
  ctx.fieldCache = fieldCache;

  feed.start();

  // Frame loop with a simple adaptive-resolution governor.
  //
  // Frame pacing: this piece moves at breathing speed, so it gains nothing from 120 fps and the field shader
  // is a full-screen pass. A display refresh tick that arrives less than MIN_FRAME_MS after the last drawn
  // frame is skipped outright (no update, no render): 120 Hz draws every second tick (60 fps), 144 Hz about
  // 72 fps, and 60 or 90 Hz displays are untouched. `last` is only advanced on a drawn frame, so dt is the true
  // time since the last draw and every module's simulation keeps running at real-time speed.
  const MIN_FRAME_MS = 11;
  let last = performance.now(), slow = 0, fast = 0;
  function frame(now) {
    if (now - last < MIN_FRAME_MS) { requestAnimationFrame(frame); return; }
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    ctx.time += dt;
    model.update(dt);
    for (const m of Object.values(ctx.mod)) m.update?.(ctx, dt);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, ctx.view.pw, ctx.view.ph);
    for (const m of Object.values(ctx.mod)) {
      if (m._phase !== 'render') continue;
      if (fieldCache && m === ctx.mod.field) fieldCache.render(ctx, m); else m.render?.(ctx);
    }

    // governor: sustained >24 ms frames step quality down; sustained <12 ms step it back up
    const ms = dt * 1000;
    if (ms > 24) { slow++; fast = 0; } else if (ms < 12) { fast++; slow = 0; } else { slow = fast = 0; }
    if (pinned) { slow = fast = 0; }
    if (slow > 40 && ctx.quality > 0.5) { ctx.quality = Math.max(0.5, ctx.quality - 0.125); slow = 0; resize(); }
    if (fast > 600 && ctx.quality < 1) { ctx.quality = Math.min(1, ctx.quality + 0.125); fast = 0; resize(); }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot();
