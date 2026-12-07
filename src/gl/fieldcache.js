// Field cache. The substrate pass (gl/field.js) is ~85 % of GPU frame cost, but at rest it barely moves:
// between two 60 fps frames 99.9 % of its pixels differ by 0 or 1 of 255 levels, and that one level is the
// shader's own anti-banding dither, not motion. So instead of re-running it every frame we render it into a
// texture every REST_PERIOD seconds and copy that texture to the screen every frame (a single texel fetch per
// pixel). Veins and swarm still draw on top at the full frame rate, so everything that visibly moves still does.
//
// Whenever something DOES visibly move the field, it is drawn straight to the screen every frame, exactly as
// without this module: the pointer lamp (while the pointer moves or is held, and while the lamp fades after
// it leaves), a breath ripple, a freshly planted bud, or a fast-moving sky (time scrub, simulator). The
// holds below are deliberately longer than the easing constants in field.js (lamp 0.45 s in / 1.2 s out,
// bud fade-in 4 s, breath 3.6 s); if those are retuned upward, raise these.
//
// This sits in the composition root's render phase, not inside field.js, so the field module is untouched.
// Dev: ?fieldcache=0 turns it off (reference rendering); ?fcperiod=<ms> overrides the rest period
// (0 = refresh every frame through the texture, which must be pixel-identical to rendering directly).

import { createProgram, FULLSCREEN_VS, drawFullscreen, createTexture, createFBO } from './util.js';

const REST_PERIOD = 0.06;       // s between refreshes at rest. 60 fps => every 4th frame (15 Hz)
const HOLD_MOVE = 3.0;          // s of full-rate drawing after the pointer last moved / was pressed
const HOLD_LEAVE = 8.0;         // s after the pointer leaves or arrives (lamp eases over ~7 s on the way out)
const HOLD_BREATH = 4.0;        // s after a breath starts (field.js ripple lasts 3.6 s)
const HOLD_BUD = 5.0;           // s after a bud is planted (field.js fade-in lasts 4 s)
const HOLD_SKY = 0.6;           // s of full-rate drawing after the sky was last seen moving fast
const SKY_RATE = 0.03;          // per second. At the rest period this is a staleness of 0.002 (< 1 level)

const BLIT_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
out vec4 o;
void main() { o = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0); }`;

export function createFieldCache(ctx, opts = {}) {
  const { gl } = ctx;
  let period = opts.period != null ? opts.period : REST_PERIOD;   // main.js raises it on slow devices (see `restPeriod`)
  const prog = createProgram(gl, FULLSCREEN_VS, BLIT_FS, 'fieldcache');

  let tex = null, fbo = null, w = 0, h = 0;
  let valid = false, lastT = -1, broken = false;
  let activeUntil = 0, wasActive = false, px = NaN, py = NaN, lastLayout = null;
  let lastSkyT = -1;
  const sky = new Float32Array(5), skyPrev = new Float32Array(5);
  const stats = { direct: 0, refreshed: 0, blitted: 0 };

  function release() {
    if (fbo) gl.deleteFramebuffer(fbo);
    if (tex) gl.deleteTexture(tex);
    fbo = tex = null; valid = false;
  }

  function alloc(pw, ph) {
    release();
    w = pw; h = ph;
    tex = createTexture(gl, w, h, { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, filter: gl.NEAREST });
    fbo = createFBO(gl, tex);            // throws if the framebuffer is incomplete; caller falls back to direct
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  // Marks the next `hold` seconds as "the field is moving: draw it every frame".
  const hold = (t, s) => { if (t + s > activeUntil) activeUntil = t + s; };

  function track(t) {
    const p = ctx.pointer, m = ctx.mod, model = ctx.model;

    if (p) {
      if (p.active !== wasActive) { wasActive = p.active; hold(t, p.active ? HOLD_MOVE : HOLD_LEAVE); }
      if (p.active && (p.down || Math.abs(p.x - px) > 0.5 || Math.abs(p.y - py) > 0.5)) hold(t, HOLD_MOVE);
      px = p.x; py = p.y;
    }

    const cur = m.cursor;
    if (cur) {
      const br = cur.breath;
      if (br && Number.isFinite(br.t) && t - br.t < HOLD_BREATH) hold(t, HOLD_BREATH - (t - br.t));
      const buds = cur.buds;
      if (buds) for (let k = 0; k < buds.length; k++) { const a = t - buds[k].born; if (a < HOLD_BUD) hold(t, HOLD_BUD - a); }
    }

    // Sky: compare with the previous frame's sky and turn it into a rate, so slow real-time dawn and dusk
    // (about 4e-4 per second) stay on the cheap path while a scrub or simulator glide (>0.1 per second) does not.
    const L = model.lightVector();
    sky[0] = model.day; sky[1] = model.dusk; sky[2] = L[0]; sky[3] = L[1]; sky[4] = L[2];
    if (lastSkyT >= 0 && t > lastSkyT) {
      let d = 0;
      for (let k = 0; k < 5; k++) d = Math.max(d, Math.abs(sky[k] - skyPrev[k]));
      if (d / (t - lastSkyT) > SKY_RATE) hold(t, HOLD_SKY);
    }
    skyPrev.set(sky); lastSkyT = t;

    if (ctx.layout !== lastLayout) { lastLayout = ctx.layout; valid = false; }
  }

  function blit() {
    gl.disable(gl.BLEND);
    gl.useProgram(prog);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);   // the sampler uniform defaults to unit 0
    drawFullscreen(gl);
    gl.bindTexture(gl.TEXTURE_2D, null);  // never leave the cache bound while it is also a framebuffer attachment
  }

  return {
    stats,
    // Seconds between rest-state refreshes. On a slow GPU every refresh is a long frame, so fewer of them is smoother.
    get restPeriod() { return period; },
    set restPeriod(s) { period = Math.max(0, s); },
    /** Draws the field module's output for this frame. `field` is the loaded field module instance. */
    render(ctx, field) {
      if (broken || !ctx.layout || gl.isContextLost()) { field.render(ctx); return; }
      const t = ctx.time;
      track(t);

      if (t < activeUntil) {              // the field is moving: draw it straight to the screen, as before
        field.render(ctx); valid = false; stats.direct++;
        return;
      }

      try {
        if (!tex || w !== ctx.view.pw || h !== ctx.view.ph) alloc(ctx.view.pw, ctx.view.ph);
        if (!valid || t - lastT >= period) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          try { field.render(ctx); }
          finally { gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
          lastT = t; valid = true; stats.refreshed++;
        }
        blit(); stats.blitted++;
      } catch (e) {                       // out of memory, incomplete framebuffer, ...: stop caching, keep drawing
        broken = true; release();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        console.warn('[winter-colonies] field cache disabled:', e.message);
        field.render(ctx);
      }
    },
    dispose() { release(); gl.deleteProgram(prog); },
  };
}
