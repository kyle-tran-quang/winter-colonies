// The flora: small plants and fungi that live on the agar between the colonies. Where the swarm is the
// fauna that answers to the sun, these answer to the *kind of weather*, so each sky has its own cast.
//
//   overcast   moss swells and greens, lichen turns green and glossy, snowdrop and celandine leaves stand up,
//              flower heads stay shut, bell caps of Mycena push up in the damp
//   sunny      celandine / daisy heads open to the light, snowdrop bell lifts, moss dries: it contracts, its leaves
//              curl and it goes ochre; lichen shows its usnic yellow; sunlit moss tips catch the light
//   night      flowers close, dew beads on every leaf, and Mycena glows its dim bluish foxfire
//   rain       earthstar rays open flat and puff spores when a drop lands; bird's-nest cups throw their
//              lens-shaped 'eggs' when a drop hits them; moss and lichen are at their plumpest
//
// Nothing here is a switch between four modes: each organism reads its own station's real weather (and the
// date) and eases toward its own target, so a sky that is half sun, half cloud gives a half-open flower.
//
// What is sourced, what is a design choice (kept honest, see README "Flora"):
//   sourced     moss and lichen revive within hours of rewetting; lichen is green and glossy wet, grey/brown dry,
//               usnic yellows/oranges in exposed lichen; earthstar rays open wet and close dry (hygroscopic);
//               daisy heads close at night and follow the sun; bird's-nest cups are splash-cups; Mycena glows
//               (foxfire, very dim); celandine flowers late Feb-May and its foliage is gone by end of May;
//               snowdrop flowers Jan-Apr; gorse-style winter bloom is not drawn.
//   chosen      response speeds (real rewetting takes hours, here seconds-to-minutes so you can watch), the
//               temperature at which a snowdrop opens, the sporophyte season, per-plant sizes and positions.
//
// One instanced draw call. Dev: ?flora=snap makes every state jump to its target (screenshots), and the
// returned object has splash(i) / puff(i) to fire a rain event by hand.

import { createProgram, FULLSCREEN_VS, drawFullscreen } from '../gl/util.js';
import { VS, FS } from './shaders/flora.js';

const TAU = Math.PI * 2;
const FLOATS = 20;
const SPECIES = ['moss', 'lichen', 'snowdrop', 'celandine', 'daisy', 'mycena', 'earthstar', 'nest'];
// What lives round each colony (one entry per site): a sparse accent, never a lawn.
// Free-standing moss cushions (kind 0) are gone: moss now grows on the colonies and the connectors (gl/shaders/moss.js).
const CAST = [1, 1, 2, 3, 4, 5, 5, 6, 7];
const KIND_R = [0.25, 0.17, 0.16, 0.16, 0.16, 0.22, 0.17, 0.115];   // radius, as a fraction of the base colony radius
const EGG_R = 0.048;
const EGG_CAP = 28;
const N_ST = 6;
const N_SITE = N_ST * CAST.length;
const CAP = N_SITE + EGG_CAP;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
// deterministic hash of three ints -> 0..1, so the same plants grow in the same places on every load
const hf = (a, b, c) => {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) % 100000 / 100000;
};
// 1 inside the day-of-year window [a, b] (b may run past 365 to wrap the new year), soft ramp r days each side
const win = (d, a, b, r) => {
  let m = 0;
  for (const k of [-365, 0, 365]) { const x = d + k; m = Math.max(m, smooth(a - r, a, x) * (1 - smooth(b, b + r, x))); }
  return m;
};

export default function create(ctx) {
  const { gl } = ctx;
  const prog = createProgram(gl, VS, FS, 'flora');
  const vao = gl.createVertexArray();
  const buf = gl.createBuffer();
  const data = new Float32Array(CAP * FLOATS);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.STREAM_DRAW);
  for (let a = 0; a < 5; a++) {
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS * 4, a * 16);
    gl.vertexAttribDivisor(a, 1);
  }
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  const q = new URLSearchParams(location.search);
  const snap = q.get('flora') === 'snap';
  let r = 20261205;                                     // mulberry32 for events (rain is not repeatable, by design)
  const rnd = () => { r = (r + 0x6D2B79F5) >>> 0; let t = r; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // ---------------------------------------------------------------- organisms (struct of arrays)
  const F = n => new Float32Array(n);
  const X = F(CAP), Y = F(CAP), RAD = F(CAP), ROT = F(CAP), SEED = F(CAP);
  const KIND = new Uint8Array(CAP), STN = new Uint8Array(CAP), LIVE = new Uint8Array(CAP);
  const G = F(CAP), W = F(CAP), O = F(CAP), B = F(CAP), AUX = F(CAP), PUF = F(CAP).fill(99), LUM = F(CAP), ALPHA = F(CAP);
  const cupOf = new Int16Array(N_ST).fill(-1), starOf = new Int16Array(N_ST).fill(-1);
  for (let i = 0; i < N_ST; i++) for (let j = 0; j < CAST.length; j++) {
    const k = i * CAST.length + j;
    KIND[k] = CAST[j]; STN[k] = i; SEED[k] = 0.02 + 0.96 * hf(i, j, 901); ROT[k] = hf(i, j, 902) * TAU;
    AUX[k] = KIND[k] === 7 ? 1 : 0;                      // a cup starts full
    if (CAST[j] === 7) cupOf[i] = k;
    if (CAST[j] === 6) starOf[i] = k;
  }

  // thrown 'eggs' (bird's-nest peridioles) live in the tail of the arrays
  const E = { x0: F(EGG_CAP), y0: F(EGG_CAP), x1: F(EGG_CAP), y1: F(EGG_CAP), age: F(EGG_CAP), life: F(EGG_CAP), fl: F(EGG_CAP), on: new Uint8Array(EGG_CAP), st: new Uint8Array(EGG_CAP) };

  // ---------------------------------------------------------------- placement
  let lay = null;
  function place(layout) {
    lay = layout;
    const { stations, R, labelRect: L, w, h } = layout;
    const placed = [];
    for (let i = 0; i < N_ST; i++) {
      const S = stations[i];
      for (let j = 0; j < CAST.length; j++) {
        const k = i * CAST.length + j;
        const rad = R * KIND_R[CAST[j]] * (0.88 + 0.26 * hf(i, j, 903));
        let ok = false;
        for (let at = 0; at < 70 && !ok; at++) {
          const ang = hf(i, j, 10 + at * 3) * TAU;
          const d = S.r * (1.17 + 1.15 * Math.pow(hf(i, j, 11 + at * 3), 0.85)) + rad * 0.4;
          const x = S.x + Math.cos(ang) * d, y = S.y + Math.sin(ang) * d * (0.92 + 0.16 * hf(i, j, 12 + at * 3));
          if (x < rad * 1.6 + 8 || y < rad * 1.6 + 8 || x > w - rad * 1.6 - 8 || y > h - rad * 1.6 - 8) continue;
          let bad = false;
          for (const T of stations) if (Math.hypot(x - T.x, y - T.y) < T.r * 1.14 + rad * 1.2) { bad = true; break; }
          if (bad) continue;
          if (L && x > L.x - rad - 16 && x < L.x + L.w + rad + 16 && y > L.y - rad - 16 && y < L.y + L.h + rad + 16) continue;
          for (const p of placed) if (Math.hypot(x - p.x, y - p.y) < (rad + p.r) * 1.25 + 6) { bad = true; break; }
          if (bad) continue;
          X[k] = x; Y[k] = y; RAD[k] = rad; LIVE[k] = 1; ok = true;
          placed.push({ x, y, r: rad });
        }
        if (!ok) { LIVE[k] = 0; RAD[k] = 0; }
      }
    }
    E.on.fill(0);
  }
  place(ctx.layout);

  // ---------------------------------------------------------------- per-station weather -> shared state
  const hyd = new Float32Array(N_ST);                    // hydration: rises fast in rain, falls slowly as it dries
  const hydInit = new Uint8Array(N_ST);
  const dew = new Float32Array(N_ST);
  const wx = new Float32Array(N_ST), wy = new Float32Array(N_ST);
  const sunE = new Float32Array(N_ST);
  const lichenSun = new Float32Array(N_ST);
  let ringsSeen = -1;

  const ease = (cur, tgt, dt, up, dn) => cur + (tgt - cur) * (1 - Math.exp(-dt / Math.max(0.05, tgt > cur ? up : dn)));
  const slow = () => (snap ? 0.02 : ctx.overrides?.fast ? 0.2 : ctx.reduced ? 2.5 : 1);

  function lichenExposure() {
    const m = ctx.model;
    if (m.ringsVersion === ringsSeen) return;
    ringsSeen = m.ringsVersion;
    const have = !!(ctx.feed && ctx.feed.om);            // before real data the rings are placeholders: show no yellow
    for (let i = 0; i < N_ST; i++) {
      if (!have || !ctx.feed.om[i]) { lichenSun[i] = 0; continue; }
      let s = 0; const row = i * 512 * 4;
      for (let x = 0; x < 512; x++) s += m.rings[row + x * 4 + 1];
      lichenSun[i] = clamp(s / 512 / 255 / 0.45);        // mean sunshine fraction over the last 63 days
    }
  }

  // ---------------------------------------------------------------- rain events
  function spawnEgg(i, k) {
    for (let e = 0; e < EGG_CAP; e++) {
      if (E.on[e]) continue;
      const a = rnd() * TAU, d = RAD[k] * (2.2 + 3.6 * rnd());
      E.x0[e] = X[k] + (rnd() - 0.5) * RAD[k] * 0.5; E.y0[e] = Y[k] + (rnd() - 0.5) * RAD[k] * 0.5;
      E.x1[e] = E.x0[e] + Math.cos(a) * d; E.y1[e] = E.y0[e] + Math.sin(a) * d;
      E.age[e] = 0; E.life[e] = 55 + 30 * rnd(); E.fl[e] = 0.85 + 0.4 * rnd(); E.on[e] = 1; E.st[e] = i;
      return;
    }
  }
  function splash(i) {
    const k = cupOf[i];
    if (k < 0 || !LIVE[k] || G[k] < 0.3) return;
    PUF[k] = 0;
    if (AUX[k] > 0.17 && rnd() < 0.7) { AUX[k] -= 1 / 6; if (!ctx.reduced) spawnEgg(i, k); }
  }
  function puff(i) {
    const k = starOf[i];
    if (k < 0 || !LIVE[k] || O[k] < 0.35) return;        // a closed star has nothing to say
    PUF[k] = 0;
  }


  // What one kind of organism does in a given weather. Shared by the live piece and the specimen sheet,
  // so the sheet can only show what the piece would really do.
  //   w   {H hydration, sun, cloud, hum, temp, day, dusk}   sn  season weights   sl  time scale   aux  carried state
  function target(kind, w, sn, sl, auxIn, lichSun, dt) {
    const { H, sun, cloud, hum, temp, day, dusk } = w;
    const dayK = smooth(0.05, 0.5, day);
    let gT = 1, oT = 0, bT = 0, aux = auxIn, lumT = 0;
    let up = 30 * sl, dn = 45 * sl, oUp = 9 * sl, oDn = 16 * sl;
    switch (kind) {
      case 0:   // moss: plump and green wet; contracts, curls and goes ochre dry (it revives within hours)
        gT = mix(0.62, 1, H); bT = sn.spor * (0.35 + 0.65 * H); up = 40 * sl; dn = 55 * sl; break;
      case 1:   // lichen: swells and greens wet; its yellow is the sun it has really had over 63 days
        gT = mix(0.80, 1, H); aux = lichSun; break;
      case 2:   // snowdrop: leaves in winter, a bell in Jan-Apr that lifts when it is warm and bright
        gT = sn.snowLeaf * mix(0.7, 1, H); bT = sn.snowBloom;
        oT = smooth(6, 11, temp) * (0.35 + 0.65 * sun) * dayK; break;
      case 3:   // celandine: heart leaves, glossy star flowers Feb-May that open only in the sun
        gT = sn.celLeaf * mix(0.7, 1, H); bT = sn.celBloom;
        oT = dayK * smooth(0.10, 0.55, sun * 0.85 + (1 - cloud) * 0.25) * smooth(2, 9, temp); break;
      case 4:   // daisy: an evergreen rosette; the head opens in daylight, shuts at night, leans to the sun
        gT = mix(0.75, 1, H);
        bT = Math.max(sn.daisyBloom, 0.16 * smooth(8.5, 12, temp));       // 'a few flowers in mild winters'
        oT = dayK * (0.35 + 0.65 * smooth(0.10, 0.60, sun + 0.3 * (1 - cloud))); break;
      case 5:   // Mycena: pushes up in damp, collapses when dry; glows dim foxfire only in the dark
        gT = smooth(0.74, 0.94, hum) * (0.35 + 0.65 * H) * smooth(1, 5, temp); up = 25 * sl; dn = 60 * sl;
        lumT = (1 - smooth(0.05, 0.6, day)) * (0.55 + 0.45 * (1 - dusk)); break;
      case 6:   // earthstar: always there; rays lay open when wet, fold over the sac when dry
        gT = 1; oT = H; oUp = 15 * sl; oDn = 120 * sl; break;
      case 7:   // bird's-nest cup: it holds; it refills slowly after rain throws its eggs out
        gT = mix(0.78, 1, smooth(0.5, 0.9, hum)); aux = Math.min(1, auxIn + dt / (45 * sl) * (hum > 0.7 ? 1 : 0.3)); break;
    }
    return { gT, oT, bT, lumT, aux, up, dn, oUp, oDn };
  }

  // hydration target for a station: humidity and rain wet it, direct sun dries it
  const hydTarget = (S, sun) => clamp(smooth(0.70, 0.96, S.humidity) * 0.78 + clamp(S.precip / 0.8) * 0.45) * (1 - 0.30 * sun);

  // ---------------------------------------------------------------- update
  let ptrK = 0, ptrX = -1e4, ptrY = -1e4;
  function update(ctx, dt) {
    if (!lay) return;
    dt = Math.min(dt, 0.1);
    const { model, view, layout } = ctx;
    const sl = slow();
    const day = model.day, dayK = smooth(0.05, 0.5, day);
    const dusk = model.dusk;
    const doy = model.doy();
    const sc = Math.min(view.w, view.h) / 900;
    lichenExposure();

    const p = ctx.pointer;
    ptrK += ((p && p.active ? 1 : 0) - ptrK) * (1 - Math.exp(-dt / (p && p.active ? 0.45 : 1.2)));
    if (p && p.active) { ptrX = p.x; ptrY = p.y; }

    // season (date only; no data is invented): flowers and foliage have real windows in the year
    const sn = {
      snowLeaf: win(doy, 340, 495, 25), snowBloom: win(doy, 372, 460, 20),
      celLeaf: win(doy, 372, 515, 35), celBloom: win(doy, 421, 500, 15),
      daisyBloom: win(doy, 60, 273, 20),
      spor: mix(0.3, 1, 1 - win(doy, 125, 265, 40)),
    };

    for (let i = 0; i < N_ST; i++) {
      const S = model.stations[i]; if (!S) continue;
      const hum = S.humidity, sun = S.sun * dayK;
      sunE[i] = sun;
      // wetness: humidity and rain wet it, direct sun dries it
      const hT = hydTarget(S, sun);
      if (!hydInit[i] || snap) { hyd[i] = hT; hydInit[i] = 1; }
      else hyd[i] = ease(hyd[i], hT, dt, 14 * sl, 70 * sl);
      dew[i] = ease(dew[i], Math.min(1, clamp((hum - 0.82) * 6) * (1 - dayK * 0.75) + clamp(S.precip / 0.5) * 0.5), dt, 25 * sl, 40 * sl);
      const a = (S.windDir ?? 270) * Math.PI / 180, wm = clamp((S.wind ?? 0) / 38);
      wx[i] = -Math.sin(a) * wm; wy[i] = Math.cos(a) * wm;     // direction the wind blows toward, y down (as the field)

      // rain events: drops land on cups and earthstars (a rate, never a rhythm)
      const lam = 0.14 * clamp(S.precip / 1.2) * (ctx.reduced ? 0.35 : 1) * (snap ? 5 : 1);
      if (lam > 0 && ctx.time > 2 && rnd() < 1 - Math.exp(-lam * dt)) { if (rnd() < 0.58) splash(i); else puff(i); }
    }

    // ---- each organism eases toward what its own kind does in this weather
    const budS = ctx.mod?.cursor?.buds;
    const LR = layout.labelRect;
    for (let k = 0; k < N_SITE; k++) {
      if (!LIVE[k]) { ALPHA[k] = 0; continue; }
      const i = STN[k], S = model.stations[i]; if (!S) continue;
      const H = hyd[i], sun = sunE[i], cloud = S.cloud, hum = S.humidity, temp = S.temp;
      const T = target(KIND[k], { H, sun, cloud, hum, temp, day, dusk }, sn, sl, AUX[k], lichenSun[i], dt);
      const { gT, oT, bT, lumT, aux, up, dn, oUp, oDn } = T;
      G[k] = ease(G[k] === 0 && ctx.time < 0.5 ? gT : G[k], gT, dt, snap ? 0.05 : up, snap ? 0.05 : dn);
      W[k] = H;
      O[k] = ease(O[k], oT, dt, oUp, oDn);
      B[k] = ease(B[k], bT, dt, 40 * sl, 40 * sl);
      LUM[k] = ease(LUM[k], lumT, dt, 18 * sl, 25 * sl);
      AUX[k] = aux;
      PUF[k] = Math.min(99, PUF[k] + dt);
      if (snap) { O[k] = oT; B[k] = bT; LUM[k] = lumT; }

      // fade near the specimen tag and under the cursor's buds, so the plants never fight the text or a new colony
      let al = smooth(0.4, 3.2, ctx.time);
      if (LR) {
        const ex = Math.max(LR.x - X[k], 0, X[k] - (LR.x + LR.w)), ey = Math.max(LR.y - Y[k], 0, Y[k] - (LR.y + LR.h));
        al *= smooth(0, 30 * sc + RAD[k], Math.hypot(ex, ey));
      }
      if (Array.isArray(budS)) {
        const rMax = layout.R * 0.40;
        for (let b = 0; b < budS.length; b++) {
          const bd = budS[b]; if (!bd || !isFinite(bd.x)) continue;
          const age = Math.max(0, ctx.time - (bd.born ?? ctx.time)), r0 = Math.max(2, bd.r0 || 5);
          const rr = r0 + (rMax - r0) * (1 - Math.exp(-age / 95));
          al *= smooth(rr * 0.95, rr * 1.3 + RAD[k], Math.hypot(X[k] - bd.x, Y[k] - bd.y));
        }
      }
      ALPHA[k] = al;
    }

    // ---- thrown eggs: a short arc, then a long rest where they landed, then they are gone
    for (let e = 0; e < EGG_CAP; e++) {
      if (!E.on[e]) continue;
      E.age[e] += dt;
      if (E.age[e] >= E.life[e]) E.on[e] = 0;
    }
  }


  // ---------------------------------------------------------------- specimen sheet (dev): ?flora=sheet&rows=a|b
  // Four columns, one per sky, each with its own light and a flat ground colour; every organism's state comes
  // from target(), the same function the live piece uses. Season is forced "in bloom" so every flower can show.
  // Weather per column is a fixed, plainly typical value, not data: this is a lookbook, and says so.
  const sheetMode = q.get('flora') === 'sheet';
  const SKY = [
    { name: 'overcast', sun: 0.0, cloud: 1.0, hum: 0.93, temp: 9, precip: 0.03, day: 1, dusk: 0, dew: 0.25, bg: [0.835, 0.832, 0.795] },
    { name: 'sunny',    sun: 0.9, cloud: 0.1, hum: 0.55, temp: 15, precip: 0, day: 1, dusk: 0, dew: 0.0, bg: [0.870, 0.862, 0.815] },
    { name: 'night',    sun: 0.0, cloud: 0.8, hum: 0.92, temp: 6, precip: 0, day: 0, dusk: 0, dew: 0.9, bg: [0.075, 0.098, 0.078] },
    { name: 'rain',     sun: 0.0, cloud: 1.0, hum: 0.98, temp: 8, precip: 1.4, day: 0.9, dusk: 0, dew: 0.6, bg: [0.745, 0.757, 0.727] },
  ];
  let bgProg = null, bgVao = null;
  function renderSheet(ctx) {
    const { view, model } = ctx;
    if (!bgProg) {
      bgProg = createProgram(gl, FULLSCREEN_VS, `#version 300 es
precision highp float; uniform vec3 uC; uniform vec2 uRes; out vec4 o;
float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
void main(){ vec2 p = gl_FragCoord.xy; o = vec4(uC*(.985 + .03*h(floor(p*.5))) + (h(p + fract(${'1.0'}))-.5)/255., 1.); }`, 'flora-bg');
      bgVao = gl.createVertexArray();
    }
    const rows = q.get('rows') === 'b' ? [4, 5, 6, 7] : [0, 1, 2, 3];
    const colW = view.w / SKY.length, rowH = view.h / rows.length;
    const R = Math.min(colW * 0.26, rowH * 0.40);
    const nightL = (() => { const v = [-0.55, 0.6, 0.5], n = Math.hypot(...v); return v.map(x => x / n); })();
    const L0 = model.lightVector();
    const sn = { snowLeaf: 1, snowBloom: 1, celLeaf: 1, celBloom: 1, daisyBloom: 1, spor: 1 };
    gl.enable(gl.SCISSOR_TEST);
    SKY.forEach((sk, ci) => {
      gl.scissor(Math.round(ci * colW * view.dpr), 0, Math.round(colW * view.dpr) + 1, view.ph);
      gl.useProgram(bgProg); gl.bindVertexArray(bgVao);
      gl.uniform3f(bgProg.u('uC'), ...sk.bg); gl.uniform2f(bgProg.u('uRes'), view.pw, view.ph);
      drawFullscreen(gl);

      const H = hydTarget({ humidity: sk.hum, precip: sk.precip }, sk.sun);
      let n = 0;
      const put = (x, y, rad, rot, kind, seed, g, o, b, aux, puf, lum, w = H) => {
        const j = n * FLOATS;
        data.set([x, y, rad, rot, kind, seed, 1, sk.cloud, g, w, o, b, sk.sun, aux, puf, 0, 0.30, 0.10, sk.dew, lum], j);
        n++;
      };
      rows.forEach((kind, ri) => {
        const T = target(kind, { H, sun: sk.sun, cloud: sk.cloud, hum: sk.hum, temp: sk.temp, day: sk.day, dusk: sk.dusk }, sn, 1, kind === 7 ? (sk.name === 'rain' ? 0.5 : 1) : 0, 0.55, 0);
        const cx = (ci + 0.5) * colW, cy = (ri + 0.5) * rowH;
        const puf = kind === 6 && sk.name === 'rain' ? 0.7 : (kind === 7 && sk.name === 'rain' ? 0.4 : 99);
        put(cx, cy, R, 0.4, kind, 0.37 + kind * 0.07, T.gT, T.oT, T.bT, T.aux, puf, T.lumT);
        if (kind === 7 && sk.name === 'rain') for (let e = 0; e < 4; e++) put(cx + R * (1.15 + 0.5 * e) * (e % 2 ? -1 : 1), cy + R * (0.4 - 0.35 * e), R * 0.30, e * 1.9, 8, e * 0.2, 1, 0, 0, e === 3 ? 0.8 : 0, 99, 0, 0);
      });
      const Ls = sk.day < 0.3 ? nightL : L0;
      const lz = Math.max(Ls[2], 0.3); let sx = -Ls[0] / lz, sy = Ls[1] / lz; const sl = Math.hypot(sx, sy); if (sl > 1.2) { sx *= 1.2 / sl; sy *= 1.2 / sl; }
      gl.useProgram(prog); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * FLOATS);
      gl.uniform2f(prog.u('uView'), view.w, view.h); gl.uniform2f(prog.u('uShadow'), sx, sy);
      gl.uniform3f(prog.u('uLight'), Ls[0], Ls[1], Ls[2]);
      gl.uniform1f(prog.u('uDpr'), view.dpr); gl.uniform1f(prog.u('uTime'), ctx.time);
      gl.uniform1f(prog.u('uDay'), sk.day); gl.uniform1f(prog.u('uDusk'), sk.dusk);
      gl.uniform4f(prog.u('uPtr'), -1e4, -1e4, 0, 1);
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      gl.disable(gl.BLEND);
    });
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  // ---------------------------------------------------------------- render
  const shadow = [0, 0];
  function pack() {
    const { model, view } = ctx;
    let n = 0;
    const put = (x, y, rad, rot, kind, seed, alpha, cloud, g, w, o, b, sun, aux, puf, wxv, wyv, dw, lum) => {
      const j = n * FLOATS;
      data[j] = x; data[j + 1] = y; data[j + 2] = rad; data[j + 3] = rot;
      data[j + 4] = kind; data[j + 5] = seed; data[j + 6] = alpha; data[j + 7] = cloud;
      data[j + 8] = g; data[j + 9] = w; data[j + 10] = o; data[j + 11] = b;
      data[j + 12] = sun; data[j + 13] = aux; data[j + 14] = puf; data[j + 15] = 0;
      data[j + 16] = wxv; data[j + 17] = wyv; data[j + 18] = dw; data[j + 19] = lum;
      n++;
    };
    for (let k = 0; k < N_SITE; k++) {
      if (!LIVE[k] || ALPHA[k] < 0.003 || G[k] < 0.02) continue;
      const i = STN[k], S = model.stations[i];
      put(X[k], Y[k], RAD[k], ROT[k], KIND[k], SEED[k], ALPHA[k], S ? S.cloud : 0.5,
        G[k], W[k], O[k], B[k], sunE[i], AUX[k], PUF[k], wx[i], wy[i], dew[i], LUM[k]);
    }
    const eR = lay.R * EGG_R;
    for (let e = 0; e < EGG_CAP; e++) {
      if (!E.on[e]) continue;
      const age = E.age[e], FL = E.fl[e];
      const t = clamp(age / FL), ease = 1 - Math.pow(1 - t, 2.2);
      const h = age < FL ? 4 * t * (1 - t) : 0;
      const al = smooth(0, 0.08, age) * (1 - smooth(E.life[e] - 12, E.life[e], age));
      put(mix(E.x0[e], E.x1[e], ease), mix(E.y0[e], E.y1[e], ease), eR * (1 + 0.5 * h), age * 3.1 * (age < FL ? 1 : 0) + e * 1.7, 8, (e * 0.137) % 1, al, 0.5,
        1, 0, 0, 0, 0, h, 0, 0, 0, 0, 0);
    }
    return n;
  }

  function render(ctx) {
    if (!lay || gl.isContextLost()) return;
    if (sheetMode) return renderSheet(ctx);
    const { view, model, layout } = ctx;
    const count = pack();
    if (!count) return;
    const L = model.lightVector();
    const lz = Math.max(L[2], 0.3);
    let sx = -L[0] / lz, sy = L[1] / lz;                 // the direction shadows fall, screen y down
    const sl = Math.hypot(sx, sy); if (sl > 1.2) { sx *= 1.2 / sl; sy *= 1.2 / sl; }
    shadow[0] = sx; shadow[1] = sy;

    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS);
    gl.uniform2f(prog.u('uView'), view.w, view.h);
    gl.uniform2f(prog.u('uShadow'), shadow[0], shadow[1]);
    gl.uniform3f(prog.u('uLight'), L[0], L[1], L[2]);
    gl.uniform1f(prog.u('uDpr'), view.dpr);
    gl.uniform1f(prog.u('uTime'), ctx.time);
    gl.uniform1f(prog.u('uDay'), model.day);
    gl.uniform1f(prog.u('uDusk'), model.dusk);
    const dayK = 0.55 + 0.45 * model.day;
    gl.uniform4f(prog.u('uPtr'), ptrX, ptrY, ptrK * 0.9 * dayK, layout.R * 1.05);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);   // premultiplied
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  return {
    update, render, splash, puff,
    resize(ctx) { if (ctx.layout) place(ctx.layout); },
    stats() {
      const by = {}; SPECIES.forEach(s => by[s] = 0);
      for (let k = 0; k < N_SITE; k++) if (LIVE[k] && G[k] > 0.02) by[SPECIES[KIND[k]]]++;
      const myc = [];
      for (let k = 0; k < N_SITE; k++) if (LIVE[k] && KIND[k] === 5 && G[k] > 0.02) myc.push({ x: Math.round(X[k]), y: Math.round(Y[k]), r: Math.round(RAD[k]), g: +G[k].toFixed(2), lum: +LUM[k].toFixed(2) });
      const mean = (kind, A) => { let t = 0, c = 0; for (let k = 0; k < N_SITE; k++) if (LIVE[k] && KIND[k] === kind) { t += A[k]; c++; } return c ? +(t / c).toFixed(2) : null; };
      const probe = { mossGrowth: mean(0, G), celandineOpen: mean(3, O), daisyOpen: mean(4, O), starOpen: mean(6, O), mycenaGlow: mean(5, LUM) };
      const byKind = {};
      SPECIES.forEach((name, kind) => {
        let g = 0, o = 0, b = 0, l = 0, c = 0;
        for (let k = 0; k < N_SITE; k++) if (LIVE[k] && KIND[k] === kind) { g += G[k]; o += O[k]; b += B[k]; l += LUM[k]; c++; }
        byKind[name] = c ? { grow: +(g / c).toFixed(2), open: +(o / c).toFixed(2), bloom: +(b / c).toFixed(2), glow: +(l / c).toFixed(2) } : null;
      });
      return { byKind, probe, shown: by, eggs: E.on.reduce((a, b) => a + b, 0), hydration: Array.from(hyd, v => +v.toFixed(2)), mycena: myc };
    },
    dispose() {
      try { gl.deleteProgram(prog); gl.deleteBuffer(buf); gl.deleteVertexArray(vao); if (bgProg) gl.deleteProgram(bgProg); } catch (_) {}
    },
  };
}
