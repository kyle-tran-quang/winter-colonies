// The ground: full-bleed substrate + six colonies + cursor buds, drawn in a single fragment pass.
// Only this module clears the framebuffer. See gl/shaders/*.js for the GLSL.
//
// Data -> pixels (all values arrive already eased from model.js):
//   model.day / dusk / now / lightVector()  -> substrate colour, illumination, raking-light relief, shadows
//   model.rings (63-day diary per colony)   -> concentric ridges, band tone, pigment, hairlines (gl/shaders/morphs.js)
//   stations[i].sun        -> pigment saturation / warmth, specular strength
//   stations[i].cloud      -> softer light, mist veil, duller highlights
//   stations[i].humidity   -> gloss, fuzz sheen, Valentia fold depth
//   stations[i].precip     -> condensation droplets that lens the surface, suminagashi strength
//   stations[i].temp       -> slight hue warmth
//   stations[i].wind/dir   -> Malin's frosted fringe leans downwind; breath spores drift downwind
//
// Living micro-pattern (baked-sim): four Gray-Scott regimes (spots, labyrinth, coral, holes) are simulated once
// in a worker (rd-worker.js, 128x128, tiling) and uploaded as a 2-layer texture array. Per frame there is no
// simulation: the shader reads the atlas twice per pixel and warps / breathes the lookup. Per station:
//   sun         -> regime ladder (overcast: spots / pores  ->  sun: labyrinth -> coral)
//   temperature -> growth speed: drift + breathing rate, how fat the pattern grows
//   humidity    -> texel size (pattern scale) and wetness (soft round pattern, sheen)
//   wind        -> pattern is drawn out downwind (mild anisotropy)
import { createProgram, FULLSCREEN_VS, drawFullscreen, createTexture } from './util.js';
import { FIELD_FS } from './shaders/field-frag.js';
import { grayScott, feltLayer, REGIMES, RD_N, AT_N } from './rd-core.js';

const N_ST = 6, N_BUD = 12, N = N_ST + N_BUD;
const SEEDS = [0.137, 0.482, 0.771, 0.329, 0.913, 0.568];
const RING_W = 512;
const OUT_W = 256;
const TAU = Math.PI * 2;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };


// ---- irregular organic outlines, evaluated on the CPU and baked into a lookup texture each frame
const hash21 = (x, y) => {                     // same hash as GLSL hash21
  let a = (x * 0.1031) % 1, b = (y * 0.1031) % 1, c = (x * 0.1031) % 1;
  a = a < 0 ? a + 1 : a; b = b < 0 ? b + 1 : b; c = c < 0 ? c + 1 : c;
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d; b += d; c += d;
  const r = (a + b) * c; return r - Math.floor(r);
};
const mod = (a, n) => ((a % n) + n) % n;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function pn(th, n, s) {                        // periodic value noise on the circle, -1..1
  const x = (th / TAU + 0.5) * n, i = Math.floor(x); let f = x - i;
  f = f * f * (3 - 2 * f);
  const a = hash21(mod(i, n), s), b = hash21(mod(i + 1, n), s);
  return (a + (b - a) * f) * 2 - 1;
}
function outlineK(th, m, seed) {
  const ph = seed * TAU;
  let k = 1 + 0.050 * pn(th, 5, seed) + 0.026 * pn(th, 11, seed + 3) + 0.010 * pn(th, 23, seed + 7);
  if (m === 0) k += 0.040 * (Math.abs(Math.sin(6.5 * th + ph)) - 0.64) + 0.010 * Math.sin(27 * th + 2 * ph + 3 * pn(th, 9, seed + 4));
  else if (m === 1) k += -0.030 * Math.pow(Math.abs(Math.cos(3.5 * th + 3.5 * Math.PI)), 14) + 0.008 * Math.sin(14 * th + ph);
  else if (m === 2) k += 0.028 * Math.sin(10 * th + ph) + 0.014 * Math.sin(17 * th + 2 * ph);
  else if (m === 3) k += 0.060 * pn(th, 17, seed + 9) + 0.040 * Math.sin(13 * th + ph) + 0.026 * pn(th, 33, seed + 1);
  else if (m === 4) k += 0.050 * (Math.abs(Math.sin(5.5 * th + 5.5 * Math.PI)) - 0.64);
  else k = 1 + 0.070 * pn(th, 3, seed) + 0.045 * pn(th, 7, seed + 2) + 0.014 * pn(th, 13, seed + 4);
  return k * 0.93;
}

export default function create(ctx) {
  const { gl } = ctx;
  const prog = createProgram(gl, FULLSCREEN_VS, FIELD_FS, 'field');
  const vao = gl.createVertexArray();

  const ringTex = createTexture(gl, RING_W, N_ST, {
    internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR, wrap: gl.CLAMP_TO_EDGE,
    data: new Uint8Array(RING_W * N_ST * 4).fill(90),
  });
  let ringsSeen = -1;

  // ---- baked Gray-Scott atlas: GL texture array 256x256x2 RGBA8, REPEAT, mip-mapped.
  //      layer 0 = four regimes (R spots, G labyrinth, B coral, A holes), layer 1 = felt fibres, felt mottle, two warp fields
  const atlasTex = gl.createTexture();
  const atlas0 = new Uint8Array(AT_N * AT_N * 4).fill(128);      // flat until the worker delivers
  const atlas1 = feltLayer(AT_N);
  const atlasAll = new Uint8Array(AT_N * AT_N * 4 * 2);
  let atlasDirty = true, regimesDone = 0, patReady = 0, readyAt = 0, worker = null, fallbackGens = null, destroyed = false;
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlasTex);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, AT_N, AT_N, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.activeTexture(gl.TEXTURE0);

  function uploadAtlas() {
    atlasAll.set(atlas0, 0); atlasAll.set(atlas1, AT_N * AT_N * 4);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlasTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, AT_N, AT_N, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlasAll);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.activeTexture(gl.TEXTURE0);
    atlasDirty = false;
  }
  function putRegime(c, data) {
    for (let i = 0; i < AT_N * AT_N; i++) atlas0[i * 4 + c] = data[i];
    regimesDone++; atlasDirty = true;
  }
  function startBake() {
    const slice = () => {                       // fallback: time-sliced on the main thread, ~4 ms per frame
      fallbackGens = REGIMES.map(r => grayScott(r, RD_N, 50));
    };
    try {
      worker = new Worker(new URL('./rd-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = e => { if (!destroyed && e.data && e.data.data) putRegime(e.data.c, e.data.data); };
      worker.onerror = () => { try { worker.terminate(); } catch (_) {} worker = null; if (regimesDone === 0) slice(); };
    } catch (_) { slice(); }
  }
  function sliceBake() {
    if (!fallbackGens) return;
    const t0 = performance.now();
    while (fallbackGens.length && performance.now() - t0 < 4) {
      const r = fallbackGens[0].next();
      if (r.done) { putRegime(REGIMES.length - fallbackGens.length, r.value); fallbackGens.shift(); }
    }
    if (!fallbackGens.length) fallbackGens = null;
  }
  startBake();

  // outline lookup: 256 angular samples x 18 colony slots, wrapped in angle
  const floatLinear = !!gl.getExtension('OES_texture_float_linear');
  const outData = new Float32Array(OUT_W * N).fill(0.93);
  const outTex = createTexture(gl, OUT_W, N, {
    internal: gl.R32F, format: gl.RED, type: gl.FLOAT, filter: floatLinear ? gl.LINEAR : gl.NEAREST,
    wrap: gl.REPEAT, data: outData,
  });
  const outKey = new Float64Array(N * 3).fill(-1);       // seed, morph, active -> skip re-bake when unchanged

  const uCol = new Float32Array(N * 4), uCB = new Float32Array(N * 4);
  const uW = new Float32Array(N_ST * 4), uW2 = new Float32Array(N_ST * 4);
  const uPD = new Float32Array(N_ST * 4), uPE = new Float32Array(N_ST * 4), uPA = new Float32Array(N_ST * 4), uPB = new Float32Array(N_ST * 4), uPC = new Float32Array(N_ST * 4);
  let ptrK = 0, ptrX = -1e4, ptrY = -1e4;
  let lastT = 0;
  // Each colony's own light after dark. glow: how much it shines by itself (from its real weather: clear, dry, still
  // air lets it show, mist and cloud smother it). lift: raised while the pointer is over this colony. Both ease slowly.
  const uLt = new Float32Array(N_ST * 4);
  const glowK = new Float32Array(N_ST), liftK = new Float32Array(N_ST);

  // locations resolved once
  gl.useProgram(prog);
  const U = n => prog.u(n);

  function nearestStation(layout, x, y) {
    let bi = 0, bd = Infinity;
    for (const s of layout.stations) {
      const d = (s.x - x) ** 2 + (s.y - y) ** 2;
      if (d < bd) { bd = d; bi = s.i; }
    }
    return bi;
  }

  // regime ladder per colony form [low, mid, high sun], base position on the ladder, pattern strength
  const MORPH = [
    { r: [3, 1, 2], z: 0.10, amp: 0.85 },     // Dublin   pearl: pores, then maze, then coral on the skirt
    { r: [0, 1, 2], z: 0.12, amp: 0.55 },     // Malin    velvet: mostly felt, faint spots
    { r: [0, 1, 2], z: 0.20, amp: 0.80 },     // Shannon  zonate: spores between the bands
    { r: [1, 1, 2], z: 0.30, amp: 0.85 },     // Valentia cerebriform: always a maze, coral in sun
    { r: [0, 1, 2], z: 0.06, amp: 0.80 },     // Cork     ribbed: spots, felted
    { r: [3, 3, 0], z: 0.20, amp: 0.60 },     // Belmullet honey: bubbles under the skin
  ];
  const num = (x, d) => (Number.isFinite(x) ? x : d);
  function patParams(i, m, w, R) {
    const sun = clamp(num(w.sun, 0)), hum = clamp(num(w.humidity, 0.8)), temp = num(w.temp, 9), wind = Math.max(0, num(w.wind, 8));
    const tempK = clamp((temp - 4) / 14);
    const hum01 = clamp((hum - 0.4) / 0.55);
    const g = 0.30 + 1.40 * tempK;                                   // growth speed
    const M = MORPH[m] || MORPH[0];
    const z = clamp(M.z + 1.25 * sun + 0.35 * (tempK - 0.4), 0, 1.999);
    const idx = Math.floor(z);
    const a = i * 4;
    uPA[a] = M.r[idx]; uPA[a + 1] = M.r[idx + 1]; uPA[a + 2] = z - idx; // anti-aliasing: fade the pattern out where its wavelength (~20 texels) drops under ~7-15 device px
    const lamPx = 20 * R * (0.0034 + 0.0020 * hum01) * ctx.view.dpr;
    uPA[a + 3] = M.amp * patReady * smooth(7, 15, lamPx);
    uPB[a] = R * (0.0034 + 0.0020 * hum01);                          // css px per texel: wetter = coarser
    uPB[a + 1] = 0.055 * g;                                          // drift of the warp
    uPB[a + 2] = 0.20 * g;                                           // breathing of the threshold
    uPB[a + 3] = (tempK - 0.4) * 0.07;                               // warm: the pattern grows fatter
    const ang = num(w.windDir, 0) * Math.PI / 180;
    uPC[a] = -Math.sin(ang); uPC[a + 1] = Math.cos(ang);
    uPC[a + 2] = 0.30 * clamp(wind / 45);
    uPC[a + 3] = hum01;
    // regime weights + strength + mip level, resolved here so the shader does no indexing / log2
    uPD.fill(0, a, a + 4);
    uPD[a + (uPA[a] | 0)] += 1 - uPA[a + 2]; uPD[a + (uPA[a + 1] | 0)] += uPA[a + 2];
    uPE[a] = uPA[a + 3]; uPE[a + 1] = Math.max(-Math.log2(uPB[a] * ctx.view.dpr) - 0.30, 0);
    uPE[a + 2] = 1 - 2 * uPD[a + 3]; uPE[a + 3] = 0;
  }

  function fillColonies(ctx) {
    const { layout, STATIONS, model } = ctx;
    uCol.fill(0); uCB.fill(0);
    if (!layout) return;
    for (const s of layout.stations) {
      const o = s.i * 4;
      uCol[o] = s.x; uCol[o + 1] = s.y; uCol[o + 2] = s.r; uCol[o + 3] = STATIONS[s.i].morph;
      uCB[o] = SEEDS[s.i]; uCB[o + 1] = s.i; uCB[o + 2] = 1; uCB[o + 3] = 1;
      const w = model.stations[s.i];
      uW[s.i * 4] = w.sun; uW[s.i * 4 + 1] = w.cloud; uW[s.i * 4 + 2] = w.humidity; uW[s.i * 4 + 3] = w.temp;
      uW2[s.i * 4] = w.wind; uW2[s.i * 4 + 1] = w.windDir; uW2[s.i * 4 + 2] = w.precip; uW2[s.i * 4 + 3] = w.pressure;
      patParams(s.i, STATIONS[s.i].morph, w, layout.R);
    }
    // cursor buds: young colonies of the nearest station's morph
    const buds = ctx.mod?.cursor?.buds;
    if (Array.isArray(buds)) {
      const rMax = layout.R * 0.40;
      for (let k = 0, n = Math.min(buds.length, N_BUD); k < n; k++) {
        const b = buds[k];
        if (!b || !isFinite(b.x) || !isFinite(b.y)) continue;
        const age = Math.max(0, ctx.time - (b.born ?? ctx.time));
        const grow = 1 - Math.exp(-age / 95);                          // grows over a few minutes
        const r0 = Math.max(2, b.r0 || 5);
        const r = r0 + (rMax - r0) * grow;
        const alpha = smooth(0, 4, age) * (1 - smooth(300, 420, age)); // eases in, fades out
        const st = nearestStation(layout, b.x, b.y);
        const o = (N_ST + k) * 4;
        uCol[o] = b.x; uCol[o + 1] = b.y; uCol[o + 2] = r; uCol[o + 3] = STATIONS[st].morph;
        uCB[o] = (b.seed ?? 0.5) % 1 || 0.5; uCB[o + 1] = st; uCB[o + 2] = grow; uCB[o + 3] = alpha;
      }
    }
  }

  let liveN = N_ST;
  function compact() {
    let n = N_ST;
    for (let k = N_ST; k < N; k++) {
      if (uCB[k * 4 + 3] < 0.002) continue;
      if (n !== k) {
        for (let j = 0; j < 4; j++) { uCol[n * 4 + j] = uCol[k * 4 + j]; uCB[n * 4 + j] = uCB[k * 4 + j]; }
      }
      n++;
    }
    for (let k = n; k < N; k++) { for (let j = 0; j < 4; j++) { uCol[k * 4 + j] = 0; uCB[k * 4 + j] = 0; } }
    liveN = n;
  }

  function bakeOutlines() {
    let dirty = false;
    for (let i = 0; i < N; i++) {
      const alive = uCB[i * 4 + 3] > 0.002, seed = uCB[i * 4], m = uCol[i * 4 + 3];
      const key0 = alive ? seed : -2, key1 = m;
      if (outKey[i * 3] === key0 && outKey[i * 3 + 1] === key1) continue;
      outKey[i * 3] = key0; outKey[i * 3 + 1] = key1; dirty = true;
      const o = i * OUT_W;
      for (let x = 0; x < OUT_W; x++) {
        const th = ((x + 0.5) / OUT_W - 0.5) * TAU;
        outData[o + x] = alive ? outlineK(th, m, seed) : 0.93;
      }
    }
    if (dirty) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, outTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, OUT_W, N, 0, gl.RED, gl.FLOAT, outData);
      gl.activeTexture(gl.TEXTURE0);
    }
  }

  function uploadRings(model) {
    if (model.ringsVersion === ringsSeen) return;
    ringsSeen = model.ringsVersion;
    gl.bindTexture(gl.TEXTURE_2D, ringTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, RING_W, N_ST, 0, gl.RGBA, gl.UNSIGNED_BYTE, model.rings);
  }

  return {
    update(ctx, dt) {
      const p = ctx.pointer;
      const want = p && p.active ? 1 : 0;
      ptrK += (want - ptrK) * (1 - Math.exp(-dt / (want ? 0.45 : 1.2)));
      if (p && p.active) { ptrX = p.x; ptrY = p.y; }
      // colony light: from each station's real weather, plus a lift for the colony under the pointer
      const night = 1 - smooth(0.05, 0.55, ctx.model.day);
      const hov = ctx.mod?.cursor?.hover ?? -1;
      const reducedK = ctx.reduced ? 0.15 : 1;
      for (let i = 0; i < N_ST; i++) {
        const w = ctx.model.stations[i]; if (!w) continue;
        // a colony glows more in dry, clear air (little cloud, lower humidity); mist and cloud smother it; never zero
        const clear = 1 - 0.40 * Math.min(1, w.cloud) - 0.25 * smooth(0.6, 1, w.humidity);
        const gT = night * (0.55 + 0.45 * Math.max(0, clear));
        glowK[i] += (gT - glowK[i]) * (1 - Math.exp(-dt * reducedK / 3.0));
        const lT = (hov === i ? 1 : 0) * (0.35 + 0.65 * night);        // hover lifts any time, most of all in the dark
        liftK[i] += (lT - liftK[i]) * (1 - Math.exp(-dt * reducedK / (lT > liftK[i] ? 0.5 : 1.4)));
        uLt[i * 4] = glowK[i]; uLt[i * 4 + 1] = liftK[i];
      }
      sliceBake();
      if (regimesDone >= REGIMES.length) {                                              // fade the pattern in over ~3 s of wall clock, never pop
        if (!readyAt) readyAt = performance.now();
        patReady = smooth(0, 3000, performance.now() - readyAt);
      }
    },

    render(ctx) {
      const { view, model, layout } = ctx;
      if (!layout || gl.isContextLost()) return;
      fillColonies(ctx);
      compact();
      bakeOutlines();

      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
      gl.clearColor(0.06, 0.08, 0.06, 1); gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      uploadRings(model);
      gl.bindTexture(gl.TEXTURE_2D, ringTex);
      gl.uniform1i(U('uRings'), 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, outTex); gl.uniform1i(U('uOut'), 1);
      if (atlasDirty) uploadAtlas();
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlasTex); gl.uniform1i(U('uAtlas'), 2);
      gl.activeTexture(gl.TEXTURE0);

      const tScale = ctx.reduced ? 0.12 : 1;
      const L = model.lightVector();
      gl.uniform2f(U('uRes'), view.pw, view.ph);
      gl.uniform1f(U('uDpr'), view.dpr);
      gl.uniform1f(U('uScale'), layout.R);
      gl.uniform4f(U('uSky'), model.day, model.dusk, ctx.time * tScale, 0);
      gl.uniform3f(U('uL'), L[0], -L[1], L[2]);           // screen y is down in p-space
      gl.uniform1i(U('uN'), liveN);
      gl.uniform4fv(U('uCol'), uCol);
      gl.uniform4fv(U('uCB'), uCB);
      gl.uniform4fv(U('uW'), uW);
      gl.uniform4fv(U('uW2'), uW2);
      gl.uniform4fv(U('uPA'), uPA);
      gl.uniform4fv(U('uPB'), uPB);
      gl.uniform4fv(U('uPC'), uPC);
      gl.uniform4fv(U('uPD'), uPD);
      gl.uniform4fv(U('uPE'), uPE);
      gl.uniform4fv(U('uLt'), uLt);

      // borrowed sun under the cursor
      const dayK = 0.55 + 0.45 * model.day;
      gl.uniform4f(U('uPtr'), ptrX, ptrY, ptrK * 0.9 * dayK, layout.R * 1.05);

      // breath ripple + spore burst
      const br = ctx.mod?.cursor?.breath;
      let age = -1;
      if (br && isFinite(br.t) && br.i >= 0) {
        const a = ctx.time - br.t;
        if (a >= 0 && a < 3.6) age = a;
      }
      gl.uniform4f(U('uBr'), br ? br.x : 0, br ? br.y : 0, age, br ? clamp(br.i, 0, 5) : 0);

      drawFullscreen(gl);
      gl.bindVertexArray(null);
    },

    dispose() {
      destroyed = true; if (worker) { worker.terminate(); worker = null; }
      gl.deleteTexture(atlasTex);
      gl.deleteTexture(ringTex); gl.deleteTexture(outTex); gl.deleteProgram(prog); gl.deleteVertexArray(vao);
    },
  };
}
