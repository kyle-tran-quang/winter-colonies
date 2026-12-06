// Sunny-day bouquets, as a layer of their own above the colonies and connectors (see shaders/bloom.js).
//
// Each station wears the bouquet its seed picks (gl/shaders/blossoms.js). Here we decide how awake it is and where it
// sits: `life` 0..1 eases toward that station's real sun (daylight x sunshine), so a bouquet opens over several
// seconds when the sun comes out and folds away again under cloud, rather than switching. The cursor's borrowed sun
// opens the bouquet of the colony it is over, as it always did.
//
// Dev: ?flora=snap jumps every bouquet to its target (screenshots); ?bloom=0 hides the layer.

import { createProgram } from '../gl/util.js';
import { VS, FS } from './shaders/bloom.js';

const N_ST = 6;
const SEEDS = [0.137, 0.482, 0.771, 0.329, 0.913, 0.568];   // the same seeds the field gives the colonies (gl/field.js)
const SIZE = 1.62;                                           // bouquet radius as a multiple of the colony radius: it reaches well past the rim

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export default function create(ctx) {
  const { gl } = ctx;
  const q = new URLSearchParams(location.search);
  const off = q.get('bloom') === '0';
  const snap = q.get('flora') === 'snap';
  const prog = createProgram(gl, VS, FS, 'bloom');
  const vao = gl.createVertexArray();
  const uBq = new Float32Array(N_ST * 4), uBs = new Float32Array(N_ST * 4);
  const life = new Float32Array(N_ST);
  const alpha = new Float32Array(N_ST);
  let ptrK = 0, ptrX = -1e4, ptrY = -1e4;

  function update(ctx, dt) {
    const { model, layout } = ctx;
    if (!layout || off) return;
    dt = Math.min(dt, 0.1);
    const p = ctx.pointer;
    const active = !!(p && p.active);
    ptrK += ((active ? 1 : 0) - ptrK) * (1 - Math.exp(-dt / (active ? 0.45 : 1.2)));
    if (active) { ptrX = p.x; ptrY = p.y; }
    const dayK = smooth(0.05, 0.5, model.day);
    const slow = snap ? 0.02 : ctx.overrides?.fast ? 0.25 : ctx.reduced ? 2.5 : 1;
    const lampR = layout.R * 1.05;
    uBq.fill(0); uBs.fill(0);
    for (const s of layout.stations) {
      const i = s.i, w = model.stations[i]; if (!w) continue;
      // the lamp's pool at this colony: strongest when the pointer is on it
      const d = Math.max(0, Math.hypot(ptrX - s.x, ptrY - s.y) - s.r * 0.45);
      const lamp = ptrK * 0.9 * (0.55 + 0.45 * model.day) * Math.exp(-d * d / (2 * lampR * lampR));
      const target = Math.max(w.sun * dayK, lamp * 0.85);
      const up = 7 * slow, dn = 12 * slow;
      life[i] += (target - life[i]) * (snap ? 1 : 1 - Math.exp(-dt / (target > life[i] ? up : dn)));
      alpha[i] += (1 - alpha[i]) * (1 - Math.exp(-dt / 1.5));
      const o = i * 4;
      uBq[o] = s.x; uBq[o + 1] = s.y; uBq[o + 2] = s.r * SIZE; uBq[o + 3] = life[i];
      uBs[o] = SEEDS[i]; uBs[o + 1] = w.cloud; uBs[o + 2] = alpha[i];
    }
  }

  function render(ctx) {
    if (off || gl.isContextLost()) return;
    let any = false;
    for (let i = 0; i < N_ST; i++) if (uBq[i * 4 + 3] > 0.015) { any = true; break; }
    if (!any) return;                                           // clear of sun: nothing to draw, nothing to pay
    const { view, model } = ctx;
    const L = model.lightVector();
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.uniform2f(prog.u('uView'), view.w, view.h);
    gl.uniform2f(prog.u('uRes'), view.pw, view.ph);
    gl.uniform1f(prog.u('uDpr'), view.dpr);
    gl.uniform4f(prog.u('uSky'), model.day, model.dusk, ctx.time * (ctx.reduced ? 0.12 : 1), 0);
    gl.uniform3f(prog.u('uL'), L[0], -L[1], L[2]);              // screen y is down
    gl.uniform4fv(prog.u('uBq'), uBq);
    gl.uniform4fv(prog.u('uBs'), uBs);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);   // premultiplied
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N_ST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  return {
    update, render,
    stats() { return { life: Array.from(life, v => +v.toFixed(2)) }; },
    dispose() { try { gl.deleteProgram(prog); gl.deleteVertexArray(vao); } catch (_) {} },
  };
}
