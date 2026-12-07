// The fauna. ~400-1200 organisms, one instanced draw call, wings painted procedurally in the fragment shader.
//
// Default state in overcast winter is MOTHS (winter moth, mottled beauty: dusty, matte, folded roof wings,
// resting often). Each organism owns a random sun threshold; when the real sun at its station (or the
// pointer's borrowed-sun lamp) exceeds it, it goes through a ~1.5 s chrysalis shimmer and opens as a
// BUTTERFLY (peacock, small tortoiseshell, brimstone, common blue, orange tip). When the sun fades it folds
// back, more slowly. The swarm therefore transforms as a ripple, not all at once.
//
// Simulation is on the CPU (typed arrays, a few hundred flops per organism). The GPU gets one interleaved
// instance buffer per frame.  Dev: ?swarm=sheet lays out a specimen sheet instead of the simulation.

import { createProgram } from '../gl/util.js';
import { SPECIES, rgb01 } from '../palette.js';
import { VS, FS } from './shaders/swarm.js';

const CAP = 1200;
const BUTTERFLY_SHARE = 0.32;   // even in full sun only about a third of organisms become butterflies
const FLOATS = 16;                 // per instance: aA(4) aB(4) aC(4) aD(4)
const TAU = Math.PI * 2;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const wrapPi = a => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };

function rng(seed) {                // mulberry32: same flock on every load, so the piece has a stable character
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// butterfly species 0..4 (shader order), moth species 0..1
const B_SIZE = [1.12, 0.95, 1.06, 0.82, 0.9];
const B_WEIGHT = [0.22, 0.26, 0.18, 0.18, 0.16];
const M_SIZE = [0.97, 1.04];
const M_WEIGHT = [0.62, 0.38];
const PAL_ORDER = ['peacock', 'tortoiseshell', 'brimstone', 'commonBlue', 'orangeTip', 'wintermoth', 'mottledBeauty'];

const MOTH_KEEP = 0;               // moths are not drawn at all (see ALPHA in update)
const LAMP_CAP = 36;               // the borrowed sun never converts more than this many at once

export default function create(ctx) {
  const { gl } = ctx;
  const prog = createProgram(gl, VS, FS, 'swarm');
  const vao = gl.createVertexArray();
  const buf = gl.createBuffer();
  const data = new Float32Array(CAP * FLOATS);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.STREAM_DRAW);
  for (let a = 0; a < 4; a++) {
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS * 4, a * 16);
    gl.vertexAttribDivisor(a, 1);
  }
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  const pal = new Float32Array(21 * 3);
  PAL_ORDER.forEach((k, i) => SPECIES[k].forEach((hex, j) => pal.set(rgb01(hex), (i * 3 + j) * 3)));

  const dbg = new URLSearchParams(location.search).get('swarm');

  // ------------------------------------------------------------------ organism state (struct of arrays)
  const F = () => new Float32Array(CAP);
  const st = new Uint8Array(CAP);
  const X = F(), Y = F(), VX = F(), VY = F(), HD = F();
  const A0 = F(), RHO = F(), OM = F(), WA = F(), WP1 = F(), WP2 = F(), WW1 = F(), WW2 = F();
  const SEED = F(), THR = F(), DLY = F(), SZ = F();
  const BSP = new Uint8Array(CAP), MSP = new Uint8Array(CAP);
  const MODE = new Uint8Array(CAP);       // 0 moth, 1 butterfly (settled form)
  const TP = F(), TDIR = new Uint8Array(CAP), TDUR = F();   // transform progress 0..1 (TP<0 none), destination
  const HOLD = F(), TRIG = F(), SINCE = F(), LAMPD = new Uint8Array(CAP);
  const OPEN = F(), BEAT = F(), LIFT = F(), REST = new Uint8Array(CAP), RT = F(), SPEED = F();
  const AGE = F(), LIFE = F(), ALPHA = F(), BURST = F();
  const MV = F(), PRES = F(), FB = F(), RHOM = F();   // moth visibility draw, presence, form blend, moth halo radius

  let n = 0;                               // active organisms
  let seenQ = ctx.quality;                 // last ctx.quality the count was computed for
  let lay = null;                          // layout snapshot for resize remapping
  let lampCount = 0;
  const lastEmitSt = new Float32Array(6).fill(-9);
  let lastEmit = -9;
  const dustSt = new Float32Array(6);

  const r = rng(20261205);
  const rr = (a, b) => a + (b - a) * r();
  const pick = w => { let u = r(), k = 0; while (k < w.length - 1 && u > w[k]) { u -= w[k]; k++; } return k; };

  function placeBorn(k, S, near) {
    const ang = r() * TAU;
    const d = near ? S.r * rr(0.2, 0.85) : S.r * (MODE[k] ? RHO[k] : RHOM[k]);
    X[k] = S.x + Math.cos(ang) * d; Y[k] = S.y + Math.sin(ang) * d;
  }

  function initOrganism(k, stations) {
    // station weights: bigger colonies breed more
    const w = stations.map(s => Math.pow(s.r, 1.5)); const tot = w.reduce((a, b) => a + b, 0);
    let u = r() * tot, s = 0; while (s < stations.length - 1 && u > w[s]) { u -= w[s]; s++; }
    st[k] = s;
    SEED[k] = r(); THR[k] = r() < BUTTERFLY_SHARE ? r() : 2; DLY[k] = rr(0.2, 3.0);   // threshold 2 = stays a moth whatever the sun does
    BSP[k] = pick(B_WEIGHT); MSP[k] = pick(M_WEIGHT);
    SZ[k] = r(); MV[k] = r(); PRES[k] = MV[k] < MOTH_KEEP ? 1 : 0; FB[k] = 0; RHOM[k] = 1.15 + 1.05 * Math.pow(r(), 0.85);
    A0[k] = r() * TAU; OM[k] = rr(-0.045, 0.045);
    RHO[k] = 0.7 + 1.5 * Math.pow(r(), 1.1);
    WA[k] = rr(0.22, 0.5); WW1[k] = rr(0.10, 0.30); WW2[k] = rr(0.10, 0.30); WP1[k] = r() * TAU; WP2[k] = r() * TAU;
    LIFE[k] = rr(80, 240); AGE[k] = r() * LIFE[k];
    REST[k] = r() < 0.5 ? 1 : 0; RT[k] = rr(1, 10);
    BEAT[k] = r() * TAU;
    SINCE[k] = rr(5, 30);
    TP[k] = -1; HOLD[k] = 0; TRIG[k] = 0; BURST[k] = 0; LAMPD[k] = 0;
    placeBorn(k, stations[s], false);
    VX[k] = VY[k] = 0; HD[k] = r() * TAU;
    OPEN[k] = 0.3; LIFT[k] = 0.1; ALPHA[k] = 1; SPEED[k] = 0;
    MODE[k] = 0;
  }

  function rebirth(k, S, fast) {
    placeBorn(k, S, true);
    const a = Math.atan2(Y[k] - S.y, X[k] - S.x);
    const sc = Math.min(ctx.view.w, ctx.view.h) / 900;
    VX[k] = Math.cos(a) * 9 * sc; VY[k] = Math.sin(a) * 9 * sc;
    HD[k] = a;
    AGE[k] = 0; LIFE[k] = rr(80, 240);
    THR[k] = r() < BUTTERFLY_SHARE ? r() : 2; DLY[k] = rr(0.2, 3.0); LAMPD[k] = 0;   // threshold 2 = stays a moth whatever the sun does
    TP[k] = -1; HOLD[k] = 0; TRIG[k] = 0;
    RHO[k] = 0.7 + 1.5 * Math.pow(r(), 1.1); RHOM[k] = 1.15 + 1.05 * Math.pow(r(), 0.85);
    if (fast) AGE[k] = 1.3;
  }

  function wantCount() {
    const { w, h } = ctx.view;
    const q = clamp(ctx.quality ?? 1, 0.4, 1);
    // Deliberately sparse: the colonies are the subject, the fauna is an accent. Fewer on a struggling device.
    return Math.round(clamp(w * h / 5200, 200, 560) * mix(0.6, 1, (q - 0.4) / 0.6));
  }

  function remap(layout) {
    if (!lay) {
      for (let k = 0; k < CAP; k++) initOrganism(k, layout.stations);
    } else {
      for (let k = 0; k < CAP; k++) {
        const o = lay.stations[st[k]], s = layout.stations[st[k]];
        const sc = s.r / o.r;
        X[k] = s.x + (X[k] - o.x) * sc; Y[k] = s.y + (Y[k] - o.y) * sc;
        VX[k] *= sc; VY[k] *= sc;
      }
    }
    lay = { stations: layout.stations.map(s => ({ x: s.x, y: s.y, r: s.r })) };
    n = wantCount();
  }
  remap(ctx.layout);

  // ------------------------------------------------------------------ sun, lamp, wind
  function sunFor(k, lampBoost) {
    const stn = ctx.model.stations[st[k]];
    return Math.max(stn ? stn.sun : 0, lampBoost);
  }

  function sunOf(k) { const s = ctx.model.stations[st[k]]; return s ? s.sun : 0; }

  // ------------------------------------------------------------------ events
  const offBreathe = ctx.bus?.on('breathe', e => {
    try {
      if (!e || e.i == null || !lay) return;
      const S = ctx.layout.stations[e.i]; if (!S) return;
      let c = 0;
      const sc = Math.min(ctx.view.w, ctx.view.h) / 900;
      for (let k = 0; k < n && c < 26; k++) {
        if (st[k] !== e.i || r() > 0.3) continue;
        const a = r() * TAU;
        X[k] = S.x + Math.cos(a) * S.r * rr(0.25, 0.8); Y[k] = S.y + Math.sin(a) * S.r * rr(0.25, 0.8);
        const sp = rr(26, 48) * sc;
        VX[k] = Math.cos(a) * sp; VY[k] = Math.sin(a) * sp; HD[k] = a;
        AGE[k] = 1.1; BURST[k] = rr(5, 9); REST[k] = 0; RT[k] = rr(6, 12);
        RHO[k] = rr(1.3, 2.1);
        c++;
      }
    } catch (_) { /* a burst is a gift, never a fault */ }
  });

  function emitTransform(k, to) {
    const t = ctx.time;
    if (t < 3) return;                                   // no burst at load
    const i = st[k];
    if (t - lastEmit < 0.15 || t - lastEmitSt[i] < 0.5) return;
    lastEmit = t; lastEmitSt[i] = t;
    ctx.bus?.emit('transform', { i, x: X[k], y: Y[k], to: to ? 'butterfly' : 'moth' });
  }

  // ------------------------------------------------------------------ soft separation (uniform grid)
  const GH = new Int32Array(64 * 64), GN = new Int32Array(CAP);
  let gcell = 24, gw = 1, gh = 1;
  function buildGrid(sc) {
    gcell = Math.max(14, 26 * sc); gw = Math.min(64, Math.ceil(ctx.view.w / gcell) + 1); gh = Math.min(64, Math.ceil(ctx.view.h / gcell) + 1);
    GH.fill(-1, 0, gw * gh);
    for (let k = 0; k < n; k++) {
      const cx = clamp(Math.floor(X[k] / gcell), 0, gw - 1), cy = clamp(Math.floor(Y[k] / gcell), 0, gh - 1);
      GN[k] = GH[cy * gw + cx]; GH[cy * gw + cx] = k;
    }
  }
  const sepOut = [0, 0];
  function separation(k, sc) {
    let sx = 0, sy = 0;
    const cx = clamp(Math.floor(X[k] / gcell), 0, gw - 1), cy = clamp(Math.floor(Y[k] / gcell), 0, gh - 1);
    const rk = (MODE[k] ? 13.5 : 13) * sc;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const gx = cx + ox, gy = cy + oy; if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
      for (let j = GH[gy * gw + gx]; j >= 0; j = GN[j]) {
        if (j === k || (MODE[j] === 0 && PRES[j] < 0.15)) continue;
        const dx = X[k] - X[j], dy = Y[k] - Y[j], d2 = dx * dx + dy * dy;
        const rm = rk + (MODE[j] ? 13.5 : 13) * sc;
        if (d2 < rm * rm) {
          const d = Math.sqrt(d2) || 0.01, f = (1 - d / rm) * ((MODE[k] || MODE[j]) ? 9 : 15) * sc;
          const ux = d2 < 1e-6 ? Math.cos(k) : dx / d, uy = d2 < 1e-6 ? Math.sin(k) : dy / d;
          sx += ux * f; sy += uy * f;
        }
      }
    }
    // keep clear of the specimen tag: a soft wall around labelRect
    const L = ctx.layout && ctx.layout.labelRect;
    if (L) {
      const pad = 26 * sc, x0 = L.x - pad, x1 = L.x + L.w + pad, y0 = L.y - pad, y1 = L.y + L.h + pad;
      const px = X[k], py = Y[k];
      if (px > x0 && px < x1 && py > y0 && py < y1) {
        const dl = px - x0, dr = x1 - px, dt = py - y0, db = y1 - py;
        const mn = Math.min(dl, dr, dt, db), f = 16 * sc + (pad - Math.min(mn, pad)) * 0.0 + 14 * sc * (1 - Math.min(1, mn / (pad * 2)));
        if (mn === dl) sx -= f; else if (mn === dr) sx += f; else if (mn === dt) sy -= f; else sy += f;
      }
    }
    sepOut[0] = sx; sepOut[1] = sy;
  }

  // ------------------------------------------------------------------ simulation
  function update(ctx, dt) {
    if (!lay) return;
    dt = Math.min(dt, 0.1);
    if (dbg === 'sheet') return;
    if (ctx.quality !== seenQ) { seenQ = ctx.quality; n = wantCount(); }   // the governor changed the resolution
    const reduced = !!ctx.reduced;
    const mdt = dt * (reduced ? 0.5 : 1);
    const t = ctx.time;
    const { view, layout, model } = ctx;
    const sc = Math.min(view.w, view.h) / 900;
    const stations = layout.stations;

    // wind per station: blow-to direction (windDir is where it comes FROM), north up, east right
    const wx = new Float32Array(6), wy = new Float32Array(6), wn = new Float32Array(6);
    for (let i = 0; i < 6; i++) {
      const s = model.stations[i]; if (!s) continue;
      const m = clamp(s.wind / 38);               // calm cap
      const to = (s.windDir + 180) * Math.PI / 180;
      wx[i] = Math.sin(to) * m; wy[i] = -Math.cos(to) * m; wn[i] = m;
      dustSt[i] = clamp(s.cloud);
    }

    // pointer lamp
    const p = ctx.pointer;
    const lampOn = !!(p && p.active && isFinite(p.x) && isFinite(p.y));
    const lampR = 0.12 * Math.min(view.w, view.h);
    const settling = t < 3;
    const dayGate = smooth(0.05, 0.45, model.day);   // no butterflies by night, whatever the sensor says
    let lampN = 0;
    buildGrid(sc);

    for (let k = 0; k < n; k++) {
      const i = st[k], S = stations[i], stn = model.stations[i];
      const isB = MODE[k] === 1;

      // ---- lifecycle: born at the colony, drift out, fade, are born again
      AGE[k] += dt;
      if (AGE[k] >= LIFE[k]) rebirth(k, S, false);
      const cd = Math.hypot(X[k] - S.x, Y[k] - S.y) / S.r;
      FB[k] += (MODE[k] - FB[k]) * (1 - Math.exp(-dt * 1.5));
      // over a colony core: butterflies dim a little, moths nearly vanish so the colony texture stays readable
      let fade = mix(mix(0.2, 1, smooth(0.8, 1.25, cd)), mix(0.5, 1, smooth(0.45, 1.05, cd)), FB[k]);
      const LR = layout.labelRect;
      if (LR) {
        const ex = Math.max(LR.x - X[k], 0, X[k] - (LR.x + LR.w)), ey = Math.max(LR.y - Y[k], 0, Y[k] - (LR.y + LR.h));
        fade *= smooth(0, 40 * sc, Math.hypot(ex, ey));
      }
      // Only butterflies are ever drawn. The moth form is the resting state and is invisible: a butterfly
      // emerges from the chrysalis shimmer and folds away to nothing, so there are no grey clusters on the field.
      const vis = TP[k] >= 0 ? (TDIR[k] ? smooth(0.3, 0.55, TP[k]) : 1 - smooth(0.45, 0.7, TP[k])) : (MODE[k] === 1 ? 1 : 0);
      PRES[k] = vis;
      ALPHA[k] = smooth(0, 2.2, AGE[k]) * (1 - smooth(LIFE[k] - 4, LIFE[k], AGE[k])) * fade * vis;

      // ---- sun at this organism
      let lamp = 0;
      if (lampOn) {
        const d = Math.hypot(X[k] - p.x, Y[k] - p.y);
        lamp = 0.9 * (1 - smooth(0.3 * lampR, lampR, d));
      }
      const sunS = stn ? stn.sun * dayGate : 0;
      const sunE = Math.max(sunS, lamp);
      SINCE[k] += dt;
      if (LAMPD[k] && MODE[k] === 1) lampN++;

      // ---- state machine
      if (TP[k] < 0) {
        if (MODE[k] === 0) {
          if (sunE > THR[k]) {
            const byLamp = sunS <= THR[k];
            if (settling && !byLamp) { MODE[k] = 1; HOLD[k] = 0; }
            else if (SINCE[k] > 4 && !(byLamp && lampCount >= LAMP_CAP)) {
              TRIG[k] += dt;
              if (TRIG[k] > DLY[k] * (byLamp ? 0.35 : 1)) {
                TP[k] = 0; TDIR[k] = 1; TDUR[k] = reduced ? 2.4 : 1.5; LAMPD[k] = byLamp ? 1 : 0; TRIG[k] = 0;
              }
            }
          } else TRIG[k] = 0;
        } else {
          if (sunE < THR[k] - 0.06) {
            HOLD[k] += dt;
            const need = (LAMPD[k] && sunS < THR[k]) ? 3 : 7;       // fold back slowly when the sun fades
            if (settling) { MODE[k] = 0; HOLD[k] = 0; LAMPD[k] = 0; }
            else if (HOLD[k] > need && SINCE[k] > 4) { TP[k] = 0; TDIR[k] = 0; TDUR[k] = reduced ? 5 : 3.2; HOLD[k] = 0; }
          } else { HOLD[k] = 0; if (sunS > THR[k]) LAMPD[k] = 0; }
        }
      } else {
        const prev = TP[k];
        TP[k] = prev + mdt / TDUR[k];
        if (prev < 0.5 && TP[k] >= 0.5) MODE[k] = TDIR[k];       // the flip happens while the wings are shut
        if (TP[k] >= 1) {
          TP[k] = -1; SINCE[k] = 0; if (!TDIR[k]) LAMPD[k] = 0;
          emitTransform(k, TDIR[k]);
        }
      }
      const chry = TP[k] >= 0;
      const isButterfly = MODE[k] === 1;

      // ---- rest / fly cycle
      RT[k] -= mdt;
      if (RT[k] <= 0) {
        if (REST[k]) { REST[k] = 0; RT[k] = isButterfly ? rr(9, 22) : rr(3, 9); }
        else { REST[k] = 1; RT[k] = isButterfly ? rr(2, 6) : rr(5, 15); }
      }
      if (BURST[k] > 0) { BURST[k] -= mdt; REST[k] = 0; }
      const still = chry || REST[k] === 1;

      // ---- movement: seek a wandering point on the orbit of the colony; wind leans the whole thing downwind
      const ang = A0[k] + OM[k] * t;
      const rho = mix(RHOM[k], RHO[k], FB[k]) * S.r;
      const tx = S.x + Math.cos(ang) * rho + WA[k] * S.r * Math.sin(WW1[k] * t + WP1[k]) + wx[i] * 0.55 * S.r;
      const ty = S.y + Math.sin(ang) * rho * 0.88 + WA[k] * S.r * Math.cos(WW2[k] * t + WP2[k]) + wy[i] * 0.55 * S.r;
      const vmax = (isButterfly ? 25 : 15) * sc;
      let dx = tx - X[k], dy = ty - Y[k];
      let dvx = dx * 0.32, dvy = dy * 0.32;
      // gusts: slow turbulence, scaled by the (capped) wind
      const gz = 5 * sc * wn[i];
      dvx += gz * Math.sin(t * 0.7 + SEED[k] * 40) * Math.sin(t * 0.31 + k);
      dvy += gz * Math.cos(t * 0.6 + SEED[k] * 31) * Math.sin(t * 0.27 + k * 1.7);
      dvx += wx[i] * 7 * sc; dvy += wy[i] * 7 * sc;
      const dist = Math.hypot(X[k] - S.x, Y[k] - S.y);
      if (dist > 2.3 * S.r) { const pull = (dist - 2.3 * S.r) * 0.1 + 6 * sc; dvx -= (X[k] - S.x) / dist * pull; dvy -= (Y[k] - S.y) / dist * pull; }
      const dm = Math.hypot(dvx, dvy);
      const lim = vmax * (BURST[k] > 0 ? 1.8 : 1) * (isButterfly ? 1 + 0.18 * Math.sin(BEAT[k] * 2) : 1);
      if (dm > lim) { dvx *= lim / dm; dvy *= lim / dm; }
      if (still) { dvx = 0; dvy = 0; }
      const kv = 1 - Math.exp(-mdt * (still ? 1.6 : 1.2));
      VX[k] += (dvx - VX[k]) * kv; VY[k] += (dvy - VY[k]) * kv;
      separation(k, sc);
      X[k] += (VX[k] + sepOut[0]) * mdt; Y[k] += (VY[k] + sepOut[1]) * mdt;
      const spd = Math.hypot(VX[k], VY[k]);
      SPEED[k] = spd;
      if (spd > 2.5 * sc) HD[k] += wrapPi(Math.atan2(VY[k], VX[k]) - HD[k]) * (1 - Math.exp(-mdt * 2.4));

      // ---- wings: moths flutter slowly and fold; butterflies beat slowly and bask
      let openT, lift, hz;
      if (isButterfly) {
        if (REST[k]) { hz = 0.45; openT = 0.9 + 0.08 * Math.sin(BEAT[k]); lift = 0.25; }
        else {
          hz = 1.05; const s = 0.5 + 0.5 * Math.sin(BEAT[k]);
          openT = 1 - 0.78 * Math.pow(s, 1.7); lift = 0.85;
        }
      } else {
        if (REST[k]) {
          hz = 0.3; openT = 0.62 + 0.035 * Math.sin(BEAT[k]) + 0.5 * Math.max(0, Math.sin(BEAT[k] * 0.17 + SEED[k] * 9) - 0.93); lift = 0.1;
        } else { hz = 1.7; openT = 0.76 + 0.22 * Math.sin(BEAT[k]); lift = 0.5; }
      }
      BEAT[k] += mdt * hz * TAU * (0.9 + 0.2 * SEED[k]);
      OPEN[k] += (openT - OPEN[k]) * (1 - Math.exp(-dt * 7));
      LIFT[k] += (lift - LIFT[k]) * (1 - Math.exp(-dt * 1.4));
    }
    lampCount = lampN;
  }

  // ------------------------------------------------------------------ render
  const shadow = [0, 0];
  function sheet() {
    const { w, h } = ctx.view;
    const cols = [1.0, 0.72, 0.56, 0.12]
    const shims = [0, 0.35, 0.8, 0], rows = 7;
    const cw = w / (cols.length + 1), ch = h / (rows + 1);
    let c = 0;
    for (let ri = 0; ri < rows; ri++) for (let ci = 0; ci < cols.length; ci++) {
      const o = c * FLOATS, isB = ri < 5;
      data[o] = cw * (ci + 1); data[o + 1] = ch * (ri + 1); data[o + 2] = -Math.PI / 2; data[o + 3] = Math.min(cw, ch) * 1.5;
      data[o + 4] = isB ? 1 : 0; data[o + 5] = shims[ci]; data[o + 6] = cols[ci]; data[o + 7] = 0.5;
      data[o + 8] = 0.37 + ri * 0.05; data[o + 9] = isB ? ri : 0; data[o + 10] = isB ? 0 : ri - 5; data[o + 11] = 0;
      data[o + 12] = 1; data[o + 13] = ctx.model.stations[0]?.cloud ?? 0.5; data[o + 14] = 0; data[o + 15] = 0;
      c++;
    }
    return c;
  }

  function pack(t) {
    const { view, model } = ctx;
    const m = Math.min(view.w, view.h);
    for (let k = 0; k < n; k++) {
      const o = k * FLOATS;
      const chry = TP[k] >= 0;
      const tp = chry ? TP[k] : 0;
      const form = MODE[k];
      // closing / opening: shut for the middle of the chrysalis, shimmer peaks there
      let open = OPEN[k], shim = 0, fsz = form;
      if (chry) {
        const cl = 1 - smooth(0.0, 0.42, tp) * (1 - smooth(0.58, 1.0, tp));
        open = OPEN[k] * cl;
        shim = Math.pow(Math.sin(Math.PI * tp), 1.3);
        fsz = smooth(0.35, 0.65, TDIR[k] ? tp : 1 - tp);
      }
      const sizeM = (0.0255 + 0.0035 * SZ[k]) * M_SIZE[MSP[k]];
      const sizeB = (0.0255 + 0.0135 * SZ[k]) * B_SIZE[BSP[k]];
      const span = m * mix(sizeM, sizeB, fsz);
      data[o] = X[k]; data[o + 1] = Y[k]; data[o + 2] = HD[k]; data[o + 3] = span;
      data[o + 4] = form; data[o + 5] = shim; data[o + 6] = open; data[o + 7] = LIFT[k];
      data[o + 8] = SEED[k]; data[o + 9] = BSP[k]; data[o + 10] = MSP[k]; data[o + 11] = st[k];
      data[o + 12] = ALPHA[k]; data[o + 13] = dustSt[st[k]]; data[o + 14] = 0; data[o + 15] = 0;
    }
    return n;
  }

  function render(ctx) {
    if (!lay || gl.isContextLost()) return;
    const { view, model } = ctx;
    const count = dbg === 'sheet' ? sheet() : pack(ctx.time);
    if (!count) return;

    const L = model.lightVector();
    const lz = Math.max(L[2], 0.3);
    let sx = -L[0] / lz, sy = L[1] / lz;                 // away from the light, screen y down
    const sl = Math.hypot(sx, sy); if (sl > 1.2) { sx *= 1.2 / sl; sy *= 1.2 / sl; }
    shadow[0] = sx * 0.16; shadow[1] = sy * 0.16;

    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS);
    gl.uniform2f(prog.u('uView'), view.w, view.h);
    gl.uniform2f(prog.u('uShadow'), shadow[0], shadow[1]);
    gl.uniform3f(prog.u('uLight'), L[0], L[1], L[2]);
    gl.uniform3fv(prog.u('uPal[0]'), pal);
    gl.uniform1f(prog.u('uDpr'), view.dpr);
    gl.uniform1f(prog.u('uTime'), ctx.time);
    gl.uniform1f(prog.u('uDay'), model.day);
    gl.uniform1f(prog.u('uDusk'), model.dusk);
    gl.uniform1f(prog.u('uGlobalA'), smooth(0.2, 2.8, ctx.time));

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);   // premultiplied
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  return {
    stats() { let b = 0, c = 0, tr = 0; for (let k = 0; k < n; k++) { b += MODE[k]; if (TP[k] >= 0) c++; if (sunOf(k) > THR[k]) tr++; } return { n, butterflies: b, inChrysalis: c, wantButterfly: tr }; },
    update,
    render,
    resize(ctx) { if (ctx.layout) remap(ctx.layout); },
    dispose() {
      try { offBreathe?.(); gl.deleteProgram(prog); gl.deleteBuffer(buf); gl.deleteVertexArray(vao); } catch (_) {}
    },
  };
}
