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
  let lite = false;          // governor's last-resort mode; declared here because __wc (polled during boot) reads it
  window.__ctx = ctx;
  window.__wc = () => ({
    status: feed.status, day: +model.day.toFixed(3), sunEl: +model.sunPos.elevation.toFixed(1),
    q: ctx.quality, lite, mods: Object.keys(ctx.mod),
    st: model.stations.map((s, i) => `${STATIONS[i].id}: sun ${s.sun.toFixed(2)} cloud ${s.cloud.toFixed(2)} ${s.temp.toFixed(1)}°`),
  });

  // ── Starting resolution ────────────────────────────────────────────────────────────────────────────────────
  // The field is one full-screen fragment shader, so cost is ~proportional to pixels. The governor below finds the
  // right scale by itself, but starting at 1.0 on a weak device means the first seconds are a slideshow. So: start
  // from a pixel budget implied by what the browser tells us (cores, memory, software renderer), or from the scale
  // this browser settled on last time. All hints are advisory; the governor has the last word.
  const Q_FLOOR = 0.4;
  const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
  const softwareGL = (() => {
    try {
      const x = gl.getExtension('WEBGL_debug_renderer_info');
      return !!x && /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(gl.getParameter(x.UNMASKED_RENDERER_WEBGL)));
    } catch { return false; }
  })();
  const lowEnd = softwareGL || (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;
  const store = { get() { try { return parseFloat(localStorage.getItem('wc.q')); } catch { return NaN; } },
                  set(v) { try { localStorage.setItem('wc.q', v.toFixed(3)); } catch { /* private mode */ } } };
  if (!pinned) {
    const saved = store.get();
    if (saved >= Q_FLOOR && saved <= 1) ctx.quality = saved;
    else {
      const budget = softwareGL ? 0.45e6 : lowEnd ? 1.3e6 : Infinity;      // device pixels
      const px = window.innerWidth * window.innerHeight * baseDpr * baseDpr;
      ctx.quality = Math.min(1, Math.max(Q_FLOOR, Math.sqrt(budget / px)));
    }
  }

  // Sets the drawing-buffer size from ctx.quality. Cheap: no layout work. Modules read view.dpr every frame, and
  // the field cache reallocates itself when pw/ph change, so a pure scale change needs nothing else.
  function setBuffer() {
    const dpr = baseDpr * ctx.quality;
    const w = window.innerWidth, h = window.innerHeight;
    ctx.view = { w, h, dpr, pw: Math.round(w * dpr), ph: Math.round(h * dpr) };
    canvas.width = ctx.view.pw; canvas.height = ctx.view.ph;
  }
  // Full resize (window changed): also rebuilds the layout and lets modules re-place things. That includes the
  // flora placement search and the swarm remap, which is a visible hitch, so the governor never calls this.
  function resize() {
    setBuffer();
    ctx.layout = computeLayout(ctx.view.w, ctx.view.h);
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

  // Frame loop with an adaptive-resolution governor.
  //
  // Frame pacing: this piece moves at breathing speed, so it gains nothing from 120 fps and the field shader
  // is a full-screen pass. A display refresh tick that arrives less than minFrameMs after the last drawn
  // frame is skipped outright (no update, no render): 120 Hz draws every second tick (60 fps), 144 Hz about
  // 72 fps, and 60 or 90 Hz displays are untouched. `last` is only advanced on a drawn frame, so dt is the true
  // time since the last draw and every module's simulation keeps running at real-time speed.
  //
  // Governor. Frames are averaged over ~0.6 s windows (a single long frame, such as a field-cache refresh, means
  // nothing; the mean is what the viewer sees). A slow window lowers the scale in proportion to how far over
  // budget it was (cost ~ pixels, so scale ~ sqrt of the time ratio), down to Q_FLOOR. If it is still slow at the
  // floor, "lite" mode caps the piece at ~30 fps and refreshes the cached field less often. Going back up is a
  // probe: after a calm stretch, try one step up; if the very next windows are slow, undo it, remember that scale
  // as a ceiling, and wait twice as long before trying again. So a borderline device settles instead of flapping.
  const BASE_FRAME_MS = 11, LITE_FRAME_MS = 30;
  const SLOW_MS = 22, LITE_SLOW_MS = 45, FAST_MS = 18.5, WINDOW_S = 0.6;
  let minFrameMs = BASE_FRAME_MS, ceil = 1;
  let last = performance.now(), wT = 0, wN = 0, wBad = false, skipWindows = 3;   // skip: shader compile, atlas bake
  let calm = 0, upNeed = 16, probe = null, probeWatch = 0, slowAtFloor = 0;
  const gov = window.__gov = { avg: 0, windows: 0, changes: [] };
  const restPeriod0 = fieldCache ? fieldCache.restPeriod : 0;

  function applyLite(on) {
    lite = on; minFrameMs = on ? LITE_FRAME_MS : BASE_FRAME_MS;
    if (fieldCache) fieldCache.restPeriod = on ? Math.max(restPeriod0, 0.15) : restPeriod0;
  }
  function setQuality(q) {
    ctx.quality = Math.min(1, Math.max(Q_FLOOR, q));
    setBuffer(); skipWindows = 1;
    store.set(Math.min(ctx.quality, ceil));
  }
  function govern(avg) {
    gov.avg = avg; gov.windows++;
    const slowMs = lite ? LITE_SLOW_MS : SLOW_MS;

    if (avg > slowMs) {
      calm = 0;
      if (probe) {                                   // the probe made things worse: undo it and back off
        ceil = probe.q; upNeed = Math.min(256, upNeed * 2);
        applyLite(probe.lite); setQuality(probe.q); probe = null;
        gov.changes.push(['undo', +ctx.quality.toFixed(3), lite]);
        return;
      }
      if (ctx.quality > Q_FLOOR + 1e-3) {
        slowAtFloor = 0;
        ceil = Math.min(ceil, ctx.quality - 0.05); upNeed = Math.min(256, upNeed * 2);   // this scale was too much
        setQuality(ctx.quality * Math.min(0.92, Math.max(0.7, Math.sqrt(16.7 / avg))));
        gov.changes.push(['down', +ctx.quality.toFixed(3), lite]);
      } else if (!lite && ++slowAtFloor >= 3) {
        applyLite(true); skipWindows = 1; slowAtFloor = 0;
        gov.changes.push(['lite', +ctx.quality.toFixed(3), lite]);
      }
      return;
    }

    if (probe && ++probeWatch >= 4) { probe = null; upNeed = Math.max(16, upNeed >> 1); }   // the probe held
    const headroom = lite || ctx.quality < Math.min(1, ceil) - 1e-3;      // anything left to win back?
    if (headroom && avg < (lite ? slowMs : FAST_MS)) calm++; else calm = 0;
    if (calm >= upNeed && !probe) {
      calm = 0; probe = { q: ctx.quality, lite }; probeWatch = 0;
      if (lite) applyLite(false); else setQuality(Math.min(ceil, ctx.quality + 0.1));
      skipWindows = 1;
      gov.changes.push(['up', +ctx.quality.toFixed(3), lite]);
    }
  }

  function frame(now) {
    if (now - last < minFrameMs) { requestAnimationFrame(frame); return; }
    const raw = (now - last) / 1000;          // true time since the last drawn frame (the governor needs it unclamped)
    const dt = Math.min(0.1, raw); last = now;
    ctx.time += dt;
    model.update(dt);
    for (const m of Object.values(ctx.mod)) m.update?.(ctx, dt);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, ctx.view.pw, ctx.view.ph);
    for (const m of Object.values(ctx.mod)) {
      if (m._phase !== 'render') continue;
      if (fieldCache && m === ctx.mod.field) fieldCache.render(ctx, m); else m.render?.(ctx);
    }

    if (!pinned) {
      // dt is clamped to 0.1 s for the simulation, but a slow GPU really does produce 150-400 ms frames and those
      // are exactly what must be measured. Only a multi-second gap (hidden tab, debugger, sleep) is not its fault.
      if (raw > 2) wBad = true;
      wT += Math.min(raw, 2); wN++;
      if (wT >= WINDOW_S) {
        if (wBad || skipWindows > 0) { if (skipWindows > 0 && !wBad) skipWindows--; }
        else govern(wT / wN * 1000);
        wT = 0; wN = 0; wBad = false;
      }
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot();
