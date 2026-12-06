// Winter Colonies — veins: a slime-mould (Physarum-like) network linking the six colonies.
//
// Geometry is generated ONCE on the CPU (seeded, deterministic) as tapering ribbons: for every layout
// edge a wandering trunk, a few braided strands, and fine self-avoiding branches / capillaries that
// grow out from the colony edges. Nothing here loops per pixel.
//
// Data (all real):
//   pulses   slow travelling thickening waves; speed ~ mean wind of the two end stations,
//            direction = downwind (windDir is where wind comes FROM)
//   tint     the pulse crest turns warm where an end station's `sun` is out — interpolated along the vein
//   swelling base thickness grows with the mean humidity of the end stations
//   colour   ink on parchment by day, faint lichen threads by night (palette.js, blended by model.day)

import { createProgram } from './util.js';
import { VEINS_VS, VEINS_FS } from './shaders/veins.js';
import { PAL, rgb01 } from '../palette.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mixv = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const hash1 = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
function noise1(x, seed) {                       // smooth value noise, -1..1
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f), o = seed * 17.31;
  return mix(hash1(i + o), hash1(i + 1 + o), u) * 2 - 1;
}

const MAX_EDGES = 16;
const SEED = 0x57c01;                            // the whole network is a function of this + the layout
const CELLS = 64;                                // streaming-texture lattice period (cells)
const MK1 = 0.045, MK2 = 0.13;                   // streaming-texture frequencies (must match the shader)

export default function create(ctx) {
  const { gl } = ctx;
  const prog = createProgram(gl, VEINS_VS, VEINS_FS, 'veins');

  const cols = {
    dayT: mixv(mixv(rgb01(PAL.ink), rgb01(PAL.tan), 0.40), rgb01(PAL.amberDeep), 0.18),   // warm umber ink
    dayC: mixv(rgb01(PAL.tan), rgb01(PAL.sageDeep), 0.30),
    dayPulse: mixv(rgb01(PAL.tan), rgb01(PAL.amber), 0.62),                                // crest carries the amber
    dayWarm: rgb01(PAL.amber),
    nightT: mixv(rgb01(PAL.lichen), rgb01(PAL.moss), 0.28),
    nightC: mixv(rgb01(PAL.lichen), rgb01(PAL.moss), 0.45),
    nightPulse: mixv(rgb01(PAL.lichen), rgb01(PAL.paper), 0.5),
    nightWarm: rgb01(PAL.dusk),
    dayShadow: [0.20, 0.17, 0.12],
    nightShadow: [0.02, 0.03, 0.02],
  };

  let vao = null, vbo = null, ibo = null, indexCount = 0;
  let sig = '';
  let info = [];                                 // per edge: {a, b, ux, uy, ph, dir}
  let lam = 240, stats = null;
  const phase = [];                              // persistent per-edge state (survives resize)
  let lastMs = performance.now();
  let grow = ctx.reduced ? 1.5 : 0;              // reveal progress (first load only)
  const Ea = new Float32Array(MAX_EDGES * 4);
  const Eb = new Float32Array(MAX_EDGES * 4);

  // ───────────────────────────────────────────────────────────── geometry
  function build() {
    const t0 = performance.now();
    const { w, h } = ctx.view, L = ctx.layout;
    const stn = L.stations, edges = (L.edges || []).slice(0, MAX_EDGES);
    const sc = clamp(Math.min(w, h) / 900, 0.55, 1.7);
    const U = clamp(L.R * 0.019, 1.3, 3.0);     // trunk half-width (~1.8 px at R=95): thin, near-constant tubes
    lam = clamp(Math.min(w, h) * 0.27, 150, 380);
    const lr = L.labelRect;

    const verts = [];                            // 13 floats / vertex
    const idx = [];
    let vcount = 0;
    let nextId = 1;
    const CELL = 5;                              // occupancy grid for self-avoidance / fusion
    const grid = new Map();
    const key = (x, y) => (Math.floor(x / CELL) + 16) * 4096 + (Math.floor(y / CELL) + 16);
    const BK = 26;                               // coarse buckets of existing vein points, for anastomosis steering
    const pool = new Map();
    const bkey = (x, y) => (Math.floor(x / BK) + 8) * 1024 + (Math.floor(y / BK) + 8);
    function register(P, id, every = 2) {
      for (let i = 0; i < P.length; i++) {
        grid.set(key(P[i][0], P[i][1]), id);
        if (i % every === 0) {
          const k = bkey(P[i][0], P[i][1]);
          let a = pool.get(k); if (!a) pool.set(k, a = []);
          a.push(P[i][0], P[i][1], id);
        }
      }
    }
    function target(x, y, heading, selfId, parentId, walked) {
      let best = null, bd = 1e9;
      const cx = Math.floor(x / BK), cy = Math.floor(y / BK);
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) {
        const arr = pool.get((cx + a + 8) * 1024 + (cy + b + 8));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i += 3) {
          const id = arr[i + 2];
          if (id === selfId || (id === parentId && walked < 70)) continue;
          const dx = arr[i] - x, dy = arr[i + 1] - y, d = Math.hypot(dx, dy);
          if (d < 14 || d > 60 || d >= bd) continue;
          const diff = Math.atan2(Math.sin(Math.atan2(dy, dx) - heading), Math.cos(Math.atan2(dy, dx) - heading));
          if (Math.abs(diff) > 1.0) continue;
          bd = d; best = diff;
        }
      }
      return best;
    }

    function emit(P, HW, S, T, F, G, edge, seed, cls) {
      const n = P.length; if (n < 2) return;
      const base = vcount;
      for (let i = 0; i < n; i++) {
        const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
        let tx = b[0] - a[0], ty = b[1] - a[1]; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
        const nx = -ty, ny = tx;
        for (let sd = -1; sd <= 1; sd += 2) {
          verts.push(P[i][0], P[i][1], nx, ny, HW[i], sd, S[i], T[i], edge, seed, cls, F[i], G[i]);
        }
        vcount += 2;
      }
      for (let i = 0; i < n - 1; i++) {
        const o = base + i * 2;
        idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
      }
    }

    function nearStation(x, y, pad) {
      for (const s of stn) if (Math.hypot(x - s.x, y - s.y) < s.r * 1.03 + pad) return s;
      return null;
    }

    // A self-avoiding, persistently-curling random path that leans toward nearby veins (so loops form).
    function walk(x, y, heading, maxLen, step, selfId, parentId, rng, wander) {
      const pts = [[x, y]];
      let hit = false, omega = (rng() - 0.5) * 0.06;
      const n = Math.max(2, Math.floor(maxLen / step));
      for (let k = 1; k <= n; k++) {
        omega = omega * 0.90 + (rng() - 0.5) * 0.075 * wander;
        for (const s of stn) {                    // slide around colonies instead of ramming them
          const dx = x - s.x, dy = y - s.y, d = Math.hypot(dx, dy);
          if (d < s.r * 1.55) {
            const away = Math.atan2(dy, dx);
            const diff = Math.atan2(Math.sin(away - heading), Math.cos(away - heading));
            omega += 0.05 * Math.sin(diff) * clamp((s.r * 1.55 - d) / (s.r * 0.55));
          }
        }
        if (k * step > 18) {
          const df = target(x, y, heading, selfId, parentId, k * step);
          if (df !== null) omega += 0.07 * Math.sign(df) * Math.min(1, Math.abs(df) * 2);
        }
        omega = clamp(omega, -0.12, 0.12);
        heading += omega;
        x += Math.cos(heading) * step; y += Math.sin(heading) * step;
        if (x < -6 || y < -6 || x > w + 6 || y > h + 6) break;
        if (nearStation(x, y, 3)) break;
        if (lr && x > lr.x - 14 && x < lr.x + lr.w + 14 && y > lr.y - 14 && y < lr.y + lr.h + 14) break;
        const id = grid.get(key(x, y));
        if (id !== undefined && id !== selfId && !(id === parentId && k * step < 26)) { pts.push([x, y]); hit = true; break; }
        pts.push([x, y]);
      }
      return { pts, hit };
    }

    function headingAt(pts, i) {
      const a = pts[Math.max(0, i - 2)], b = pts[Math.min(pts.length - 1, i + 2)];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    }

    // A branch off `par`, starting at sample index `pi`. Returns nothing; emits the ribbon and its children.
    function branch(par, pi, edge, seed, depth, dirSign, rng, maxLen, parentId) {
      const sp = par.P[pi], parHw = par.HW[pi];
      const step = depth >= 2 ? 2.4 : 3;
      const heading = headingAt(par.P, pi) + (0.45 + rng() * 0.7) * dirSign;
      const id = nextId++;
      const wk = walk(sp[0], sp[1], heading, maxLen, step, id, parentId, rng, depth >= 2 ? 1.5 : 1.0);
      const P = wk.pts;
      if (P.length < 6) return;
      const n = P.length;
      const hw0 = clamp(parHw * (depth === 1 ? 0.62 : 0.66), 0.62, 1.1 * U) * (0.88 + rng() * 0.24);
      const tipW = wk.hit ? 0.8 : 0.32;          // a branch that fuses with another vein keeps its calibre
      const HW = [], S = [], T = [], F = [], G = [];
      const fadeLen = Math.max(9, parHw * 2.6);
      let acc = 0;
      for (let i = 0; i < n; i++) {
        if (i) acc += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
        const u = i / (n - 1);
        const taper = (1 - smooth(0.4, 1.0, u)) * (0.92 + 0.16 * noise1(acc / 14, seed + depth));
        HW.push(Math.max(0.1, hw0 * (tipW + (1 - tipW) * taper)));
        S.push(par.S[pi] + acc);
        T.push(par.T[pi]);
        F.push(smooth(0, fadeLen, acc));
        G.push(Math.min(1, par.G[pi] + 0.04 + 0.22 * u + depth * 0.03));
      }
      emit(P, HW, S, T, F, G, edge, seed, depth >= 2 ? 2 : 1);
      register(P, id, 2);

      if (depth >= 3) return;
      const totalLen = acc;
      const perLen = depth === 1 ? 20 + rng() * 14 : 18 + rng() * 9;
      let cnt = Math.floor(totalLen / perLen);
      if (depth === 2 && rng() < 0.3) cnt = 0;
      let side = rng() < 0.5 ? 1 : -1;
      const res = { P, HW, S, T, G };
      for (let c = 0; c < cnt; c++) {
        const u = 0.18 + 0.78 * ((c + 0.2 + rng() * 0.6) / Math.max(1, cnt));
        const ci = Math.min(n - 3, Math.floor(u * (n - 1)));
        if (ci < 3) continue;
        const clen = totalLen * (0.22 + rng() * 0.32) * (1 - 0.45 * u) + 6;
        branch(res, ci, edge, seed * 1.37 + c * 0.113 + 0.07, depth + 1, side, rng, clen, id);
        side = rng() < 0.7 ? -side : side;
      }
    }

    // ── one trunk per edge
    info = edges.map(([ai, bi], ei) => {
      const A = stn[ai], B = stn[bi];
      const dx = B.x - A.x, dy = B.y - A.y, D = Math.hypot(dx, dy) || 1;
      const rng = mulberry32(SEED + ei * 7919);
      const ang = Math.atan2(dy, dx);
      const gap = D - A.r - B.r;
      const short = gap < 110 * sc;
      const spread = short ? 0.1 : 0.9;
      const exA = ang + (rng() - 0.5) * spread, exB = ang + Math.PI + (rng() - 0.5) * spread;
      const inset = 0.84;                          // drawn field rims sit at ~0.93-0.98 of layout r; start tucked inside
      const p0 = [A.x + Math.cos(exA) * A.r * inset, A.y + Math.sin(exA) * A.r * inset];
      const p1 = [B.x + Math.cos(exB) * B.r * inset, B.y + Math.sin(exB) * B.r * inset];
      const Lc = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const k1 = Lc * (0.26 + rng() * 0.16), k2 = Lc * (0.26 + rng() * 0.16);
      const dA = [Math.cos(mix(exA, ang, 0.35)), Math.sin(mix(exA, ang, 0.35))];
      const dB = [Math.cos(mix(exB, ang + Math.PI, 0.35)), Math.sin(mix(exB, ang + Math.PI, 0.35))];
      const c1 = [p0[0] + dA[0] * k1, p0[1] + dA[1] * k1];
      const c2 = [p1[0] + dB[0] * k2, p1[1] + dB[1] * k2];
      const N = Math.max(40, Math.round(Lc / 2));
      const f1 = Lc / (200 * sc), f2 = Lc / (62 * sc), o1 = rng() * 50, o2 = rng() * 50;
      const A1 = short ? 0 : Lc * 0.050, A2 = short ? 0 : Lc * 0.013;
      const nx = -dy / D, ny = dx / D;
      const pts = [];
      for (let i = 0; i <= N; i++) {
        const t = i / N, m = 1 - t;
        const x = m * m * m * p0[0] + 3 * m * m * t * c1[0] + 3 * m * t * t * c2[0] + t * t * t * p1[0];
        const y = m * m * m * p0[1] + 3 * m * m * t * c1[1] + 3 * m * t * t * c2[1] + t * t * t * p1[1];
        const env = smooth(0, 0.18, t) * smooth(0, 0.18, 1 - t);
        const d = env * (A1 * noise1(t * f1 + o1, ei) + A2 * noise1(t * f2 + o2, ei + 9));
        pts.push([x + nx * d, y + ny * d]);
      }
      // keep clear of colony interiors: soft repulsion + smoothing
      if (!short) for (let it = 0; it < 10; it++) {
        for (let i = 1; i < N; i++) {
          const p = pts[i], t = i / N;
          for (let j = 0; j < stn.length; j++) {
            const s = stn[j], own = j === ai || j === bi;
            if (own && (t < 0.07 || t > 0.93)) continue;
            const hard = s.r * (own ? 1.04 : 1.14), softR = hard + (own ? s.r * 0.12 : s.r * 0.6);
            const ddx = p[0] - s.x, ddy = p[1] - s.y, d = Math.hypot(ddx, ddy) || 1e-3;
            if (d < softR) {
              const push = d < hard ? hard - d : (softR - d) * 0.35;
              p[0] += ddx / d * push; p[1] += ddy / d * push;
            }
          }
        }
        const q = pts.map(p => p.slice());
        for (let i = 1; i < N; i++) {
          pts[i][0] = q[i][0] * 0.5 + (q[i - 1][0] + q[i + 1][0]) * 0.25;
          pts[i][1] = q[i][1] * 0.5 + (q[i - 1][1] + q[i + 1][1]) * 0.25;
        }
      }
      // uniform arc-length resample (~2.4 px)
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      const Ltot = cum[cum.length - 1];
      const M = Math.max(10, Math.round(Ltot / 2.4));
      const P = [], S = [];
      for (let i = 0, k = 0; i <= M; i++) {
        const s = Ltot * i / M;
        while (k < cum.length - 2 && cum[k + 1] < s) k++;
        const f = (s - cum[k]) / Math.max(1e-6, cum[k + 1] - cum[k]);
        P.push([mix(pts[k][0], pts[k + 1][0], f), mix(pts[k][1], pts[k + 1][1], f)]);
        S.push(s);
      }
      // thickness: flares toward each colony, lumpy in between; shorter links are stronger
      const ew = clamp(Math.pow(420 / Math.max(160, Ltot), 0.28), 0.8, 1.2) * (0.92 + 0.16 * rng());
      const HW = [], T = [], F = [], G = [];
      const endFade = Math.min(8 * sc, Ltot * 0.25);
      const slim = short ? clamp(Ltot / 90, 0.55, 0.9) : 1;
      for (let i = 0; i <= M; i++) {
        const s = S[i], dEnd = Math.min(s, Ltot - s);
        const flare = Math.exp(-dEnd / (18 * sc));
        HW.push(U * ew * slim * (0.92 + 0.38 * flare + 0.10 * noise1(s / 40, ei + 3)));
        T.push(s / Ltot);
        F.push(smooth(0, endFade, dEnd));
        G.push(Math.min(dEnd / Ltot, 0.5) * 1.1);
      }
      const trunkId = nextId++;
      const trunk = { P, HW, S, T, G };
      const junc = [];                          // trunk indices where something joins: they swell slightly
      for (let i = 0; i <= M; i++) {              // thick occupancy so neighbours fuse into the trunk, not cross it
        const [x, y] = P[i], r = Math.ceil(HW[i] / CELL);
        for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) grid.set(key(x + a * CELL, y + b * CELL), trunkId);
      }
      register(P, trunkId, 2);

      // feeding fans: several tubes leave the colony rim and converge on the trunk (Physarum fronts)
      if (!short) for (const atEnd of [false, true]) {
        const C = atEnd ? B : A, ex = atEnd ? exB : exA, nf = 3 + Math.floor(rng() * 2);
        for (let q = 0; q < nf; q++) {
          const off = (q - (nf - 1) / 2) * (0.38 + rng() * 0.16) + (rng() - 0.5) * 0.12;
          const th = ex + off;
          const E = [C.x + Math.cos(th) * C.r * 0.86, C.y + Math.sin(th) * C.r * 0.86];
          const sj = (34 + rng() * 70 + Math.abs(off) * 40) * sc;
          const ji = clamp(Math.round((atEnd ? Ltot - sj : sj) / Ltot * M), 4, M - 4);
          junc.push(ji);
          const J = P[ji];
          const tg = (() => { const a = P[ji - 2], b = P[ji + 2]; const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; })();
          const sgn = atEnd ? 1 : -1;               // direction of the trunk tangent as the fan arrives
          const len = Math.hypot(J[0] - E[0], J[1] - E[1]);
          const c1f = [E[0] + Math.cos(th) * len * 0.45, E[1] + Math.sin(th) * len * 0.45];
          const c2f = [J[0] + tg[0] * sgn * len * 0.4, J[1] + tg[1] * sgn * len * 0.4];
          const K = Math.max(8, Math.round(len / 2.6));
          const fp = [], fhw = [], fs = [], ft = [], ff = [], fg = [];
          let acc = 0;
          for (let i = 0; i <= K; i++) {
            const t = i / K, m = 1 - t;
            const wob = 1.8 * sc * noise1(t * 4 + q * 3.3 + ei * 5, 21) * Math.sin(Math.PI * t);
            const x = m * m * m * E[0] + 3 * m * m * t * c1f[0] + 3 * m * t * t * c2f[0] + t * t * t * J[0];
            const y = m * m * m * E[1] + 3 * m * m * t * c1f[1] + 3 * m * t * t * c2f[1] + t * t * t * J[1];
            const px = -(c2f[1] - c1f[1]), py = c2f[0] - c1f[0], pl = Math.hypot(px, py) || 1;
            fp.push([x + px / pl * wob, y + py / pl * wob]);
          }
          for (let i = 0; i <= K; i++) {
            if (i) acc += Math.hypot(fp[i][0] - fp[i - 1][0], fp[i][1] - fp[i - 1][1]);
            const t = i / K;
            fhw.push(Math.max(0.7, HW[ji] * (0.58 + 0.10 * Math.sin(Math.PI * t)) * (0.92 + 0.16 * noise1(acc / 20 + q, 13))));
            fs.push(0); ft.push(mix(atEnd ? 1 : 0, T[ji], t));
            fg.push(0.03 + 0.12 * t + 0.02 * q);
          }
          for (let i = 0; i <= K; i++) {
            let c2 = 0; for (let k = i; k < K; k++) c2 += Math.hypot(fp[k + 1][0] - fp[k][0], fp[k + 1][1] - fp[k][1]);
            fs[i] = S[ji] + (atEnd ? c2 : -c2);       // arc length along the flow axis, continuous with the trunk
          }
          // fade in over the first 16 px from the colony rim
          let run = 0;
          for (let i = 0; i <= K; i++) { if (i) run += Math.hypot(fp[i][0] - fp[i - 1][0], fp[i][1] - fp[i - 1][1]); ff.push(smooth(0, 8, run)); }
          const fid = nextId++;
          emit(fp, fhw, fs, ft, ff, fg, ei, 0.21 + q * 0.19 + (atEnd ? 0.5 : 0), 1);
          register(fp, fid, 2);
          const fres = { P: fp, HW: fhw, S: fs, T: ft, G: fg };
          if (rng() < 0.7) {
            const ci = Math.floor(K * (0.25 + rng() * 0.4));
            branch(fres, ci, ei, 0.3 + q * 0.13 + (atEnd ? 0.4 : 0), 2, off > 0 ? 1 : -1, rng, (20 + rng() * 38) * sc, fid);
          }
        }
      }

      // short links between touching colonies: a few thin strands bow across the gap like a neck of hyphae
      if (short) for (let q = 0; q < 3; q++) {
        const off = (q - 1) * (0.32 + rng() * 0.1);
        const q0 = [A.x + Math.cos(exA + off) * A.r * 0.88, A.y + Math.sin(exA + off) * A.r * 0.88];
        const q1 = [B.x + Math.cos(exB - off) * B.r * 0.88, B.y + Math.sin(exB - off) * B.r * 0.88];
        const bow = (rng() - 0.5) * 7 * sc;
        const mx = (q0[0] + q1[0]) / 2 + nx * bow, my = (q0[1] + q1[1]) / 2 + ny * bow;
        const K = Math.max(10, Math.round(Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) / 2.4) + 8);
        const bp = [], bh = [], bs = [], bt = [], bf = [], bg = [];
        let run = 0;
        for (let i = 0; i <= K; i++) {
          const t = i / K, m = 1 - t;
          bp.push([m * m * q0[0] + 2 * m * t * mx + t * t * q1[0], m * m * q0[1] + 2 * m * t * my + t * t * q1[1]]);
          if (i) run += Math.hypot(bp[i][0] - bp[i - 1][0], bp[i][1] - bp[i - 1][1]);
          bs.push(run); bt.push(t);
        }
        for (let i = 0; i <= K; i++) {
          const t = i / K;
          bh.push(Math.max(0.7, U * (0.55 + 0.2 * Math.sin(Math.PI * t)) * (q === 1 ? 1.0 : 0.8)));
          bf.push(Math.min(smooth(0, 8, bs[i]), smooth(0, 8, run - bs[i])));
          bg.push(0.03 + 0.05 * q);
        }
        emit(bp, bh, bs, bt, bf, bg, ei, 0.61 + q * 0.17, 1);
        register(bp, nextId++, 2);
      }

      // braided strand: a lens-shaped loop that peels off the trunk and rejoins it
      if (rng() < 0.7 && Ltot > 200) {
        const t1 = 0.22 + rng() * 0.2, t2 = t1 + 0.2 + rng() * 0.14;
        const i1 = Math.round(t1 * M), i2 = Math.min(M - 4, Math.round(t2 * M));
        const side = rng() < 0.5 ? 1 : -1, amp = (9 + rng() * 11) * sc * (Ltot / 420 + 0.4);
        const lp = [], lhw = [], ls = [], lt = [], lf = [], lg = [];
        let ok = true, cs = 0;
        for (let i = i1; i <= i2; i++) {
          const u = (i - i1) / (i2 - i1);
          const a = P[Math.max(0, i - 1)], b = P[Math.min(M, i + 1)];
          let tx = b[0] - a[0], ty = b[1] - a[1]; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
          const off = side * amp * Math.pow(Math.sin(Math.PI * u), 1.15) * (1 + 0.28 * noise1(u * 3.1 + ei, 5));
          const x = P[i][0] - ty * off, y = P[i][1] + tx * off;
          if (nearStation(x, y, 4)) ok = false;
          lp.push([x, y]); ls.push(S[i]); lt.push(T[i]); lg.push(G[i]);
          if (lp.length > 1) cs += Math.hypot(x - lp[lp.length - 2][0], y - lp[lp.length - 2][1]);
          lhw.push(HW[i] * (0.52 + 0.12 * noise1(cs / 30, ei + 11)) * (0.7 + 0.3 * Math.sin(Math.PI * u)));
          lf.push(smooth(0, 16, cs));
        }
        for (let i = 0; i < lp.length; i++) {
          let c2 = 0;
          for (let k = i; k < lp.length - 1; k++) c2 += Math.hypot(lp[k + 1][0] - lp[k][0], lp[k + 1][1] - lp[k][1]);
          lf[i] = Math.min(lf[i], smooth(0, 16, c2));
        }
        if (ok && lp.length > 8 && cs > 40) {
          emit(lp, lhw, ls, lt, lf, lg, ei, 0.37, 1);
          const lid = nextId++;
          register(lp, lid, 2);
          const lres = { P: lp, HW: lhw, S: ls, T: lt, G: lg };
          for (let c = 0; c < 3; c++) {
            const ci = 6 + Math.floor(rng() * (lp.length - 14));
            if (ci > 3 && ci < lp.length - 4) branch(lres, ci, ei, 0.9 + c * 0.17, 2, side, rng, (22 + rng() * 40) * sc, lid);
          }
        }
      }

      // primary branches: clustered, denser near the colonies
      let s = (10 + rng() * 14) * sc, side = rng() < 0.5 ? 1 : -1;
      while (s < Ltot - 8 * sc) {
        const t = s / Ltot, prox = Math.exp(-Math.min(t, 1 - t) * Ltot / (95 * sc));
        const i = clamp(Math.round(s / Ltot * M), 3, M - 3);
        if (rng() < 0.88) {
          const len = (30 + rng() * 85) * sc * (1 + 0.5 * prox) * (0.6 + 0.8 * (0.5 + 0.5 * noise1(t * 6 + ei * 3, 2)));
          junc.push(i);
          branch(trunk, i, ei, 0.07 + (s * 0.0131 + ei * 0.31) % 1, 1, side, rng, len, trunkId);
        }
        side = rng() < 0.82 ? -side : side;
        s += ((11 + rng() * 22) * (1 - 0.5 * prox)) * sc;
      }

      // junction swellings: a short, soft bulge (~25%) where a branch leaves, like a Physarum node
      for (const ji of junc) for (let k = -5; k <= 5; k++) {
        const q = ji + k; if (q < 0 || q > M) continue;
        HW[q] *= 1 + 0.26 * Math.exp(-(k * k) / 8);
      }
      emit(P, HW, S, T, F, G, ei, 0.5, 0);

      return { a: ai, b: bi, ux: dx / D, uy: dy / D };
    });

    // upload
    const vd = new Float32Array(verts);
    const id32 = new Uint32Array(idx);
    if (!vao) { vao = gl.createVertexArray(); vbo = gl.createBuffer(); ibo = gl.createBuffer(); }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vd, gl.STATIC_DRAW);
    const STR = 13 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, STR, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STR, 16);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, STR, 32);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, STR, 48);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, id32, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    indexCount = id32.length;
    stats = { verts: vcount, tris: idx.length / 3, ms: +(performance.now() - t0).toFixed(1) };
    while (phase.length < info.length) phase.push({ ph: 0, dir: 0 });
  }

  function ensure() {
    const L = ctx.layout;
    if (!L) return false;
    const s = `${ctx.view.w}x${ctx.view.h}|` + L.stations.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)},${q.r.toFixed(1)}`).join(';') + '|' + JSON.stringify(L.edges);
    if (s !== sig) { sig = s; build(); }
    return indexCount > 0;
  }

  // ───────────────────────────────────────────────────────────── flow
  function update(ctx, dt) {
    try {
      if (!ensure()) return;
      const { model } = ctx;
      dt = Math.min(dt, 0.1);
      const nowMs = performance.now(), real = Math.min(0.5, (nowMs - lastMs) / 1000); lastMs = nowMs;
      if (!ctx.reduced) grow = Math.min(1.5, grow + real / 2.2); else grow = 1.5;
      const rate = ctx.reduced ? 0.04 : 1;
      const vs = clamp(Math.min(ctx.view.w, ctx.view.h) / 900, 0.7, 1.4);
      const P1 = CELLS / MK1, P2 = CELLS / MK2;
      info.forEach((e, k) => {
        const sa = model.stations[e.a], sb = model.stations[e.b];
        const wa = Number.isFinite(sa.wind) ? sa.wind : 0, wb = Number.isFinite(sb.wind) ? sb.wind : 0;
        // wind blows TOWARD windDir+180 (windDir = where it comes from); screen y is down
        const ra = (sa.windDir || 0) * Math.PI / 180, rb = (sb.windDir || 0) * Math.PI / 180;
        const wx = (-Math.sin(ra) * wa - Math.sin(rb) * wb) * 0.5, wy = (Math.cos(ra) * wa + Math.cos(rb) * wb) * 0.5;
        const mag = Math.hypot(wx, wy);
        const meanW = (wa + wb) * 0.5;
        // positive = pulses run A→B, i.e. toward the downwind end
        const f = mag > 1e-3 ? (wx * e.ux + wy * e.uy) / mag : 0;
        const st = phase[k];
        let target = Math.abs(f) < 0.015 ? st.dir * 0.5 : Math.sign(f) * (0.35 + 0.65 * Math.abs(f));
        if (mag < 0.5) target = st.dir * 0.8;
        st.dir += (target - st.dir) * (1 - Math.exp(-dt / 3));
        const speed = clamp(5 + 0.6 * meanW, 6, 20) * vs;         // px/s: calm, breathing pace (one swell crosses in ~15-40 s)
        st.ph += st.dir * speed * dt * rate;
        if (!Number.isFinite(st.ph)) st.ph = 0;
        const hum = ((Number.isFinite(sa.humidity) ? sa.humidity : 0.8) + (Number.isFinite(sb.humidity) ? sb.humidity : 0.8)) * 0.5;
        const m = mod;
        Ea[k * 4] = m(st.ph, lam);
        Ea[k * 4 + 1] = m(st.ph * 0.86, lam * 0.57);
        Ea[k * 4 + 2] = 0.84 + 0.38 * clamp(hum);
        Ea[k * 4 + 3] = clamp(sa.sun || 0);
        Eb[k * 4] = clamp(sb.sun || 0);
        Eb[k * 4 + 1] = m(st.ph, P1);
        Eb[k * 4 + 2] = m(st.ph * 0.7, P2);
        Eb[k * 4 + 3] = (mossWetOf(sa, model.day, ctx) + mossWetOf(sb, model.day, ctx)) * 0.5;
      });
    } catch (err) { /* never take the frame loop down */ }
  }
  function mod(a, n) { return ((a % n) + n) % n; }

  // The same signal the colonies use for their moss (field-frag.js mossWet): damp and no sun. Zero in clear weather.
  function mossWetOf(st, day, ctx) {
    const hum = Number.isFinite(st.humidity) ? st.humidity : 0.8;
    const sunNow = (Number.isFinite(st.sun) ? st.sun : 0) * smooth(0.05, 0.5, day);
    const rain = smooth(0.12, 1.2, Number.isFinite(st.precip) ? st.precip : 0);
    const damp = smooth(0.62, 0.95, hum) * (1 - smooth(0.12, 0.55, sunNow));
    return clamp(Math.max(damp, rain * (1 - smooth(0.2, 0.6, sunNow))));
  }

  // ───────────────────────────────────────────────────────────── draw
  function render(ctx) {
    try {
      if (gl.isContextLost() || !ensure()) return;
      const { view, model } = ctx;
      const day = clamp(model.day), dusk = clamp(model.dusk);
      // No gl.getParameter / gl.isEnabled here: reading GL state back is a synchronous round trip to the GPU
      // process (~0.9 ms of main thread per frame). The contract's baseline is "blending disabled" (field disables
      // it every frame, swarm sets its own func and disables after), so restoring to that needs no query.
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.uniform2f(prog.u('uView'), view.w, view.h);
      gl.uniform1f(prog.u('uDpr'), view.dpr);
      gl.uniform1f(prog.u('uLam'), lam);
      gl.uniform1f(prog.u('uGrow'), grow);
      gl.uniform1f(prog.u('uPulseAmp'), 1);
      gl.uniform4fv(prog.u('uEa'), Ea);
      gl.uniform4fv(prog.u('uEb'), Eb);

      const lv = model.lightVector();
      gl.uniform3f(prog.u('uLight'), lv[0], -lv[1], lv[2]);   // y flipped: screen space is y-down
      const k = 1.6 / Math.max(lv[2], 0.28);
      let ox = -lv[0] * k, oy = lv[1] * k; const ol = Math.hypot(ox, oy);
      if (ol > 6) { ox *= 6 / ol; oy *= 6 / ol; }
      gl.uniform2f(prog.u('uShadowOff'), ox, oy);

      const warmDay = mixv(cols.dayWarm, rgb01(PAL.dusk), dusk * 0.5);
      gl.uniform3fv(prog.u('uInkT'), mixv(cols.nightT, cols.dayT, day));
      gl.uniform3fv(prog.u('uInkC'), mixv(cols.nightC, cols.dayC, day));
      gl.uniform3fv(prog.u('uPulse'), mixv(cols.nightPulse, cols.dayPulse, day));
      gl.uniform3fv(prog.u('uWarm'), mixv(cols.nightWarm, warmDay, day));
      gl.uniform3fv(prog.u('uShadow'), mixv(cols.nightShadow, cols.dayShadow, day));
      gl.uniform1f(prog.u('uShadowA'), mix(0.14, 0.05, day));
      gl.uniform3f(prog.u('uAlpha'), mix(0.50, 0.50, day), mix(0.40, 0.36, day), mix(0.30, 0.26, day));

      gl.uniform1f(prog.u('uPass'), 0);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
      gl.uniform1f(prog.u('uPass'), 1);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
      gl.uniform1f(prog.u('uMossLit'), mix(0.30, 1, day));    // moss is lit like everything else: dim by night
      gl.uniform1f(prog.u('uPass'), 2);                       // moss on the connectors (weather-driven, absent in clear skies)
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);

      gl.bindVertexArray(null);
      gl.blendFuncSeparate(gl.ONE, gl.ZERO, gl.ONE, gl.ZERO);   // GL default; swarm sets its own func before it draws
      gl.disable(gl.BLEND);
    } catch (err) { /* lost context etc.: skip this frame */ }
  }

  function resize() { try { ensure(); } catch (e) { console.warn('[veins] resize', e.message); } }

  function dispose() {
    if (vao) gl.deleteVertexArray(vao);
    if (vbo) gl.deleteBuffer(vbo);
    if (ibo) gl.deleteBuffer(ibo);
    gl.deleteProgram(prog);
    vao = vbo = ibo = null; indexCount = 0;
  }

  resize();
  return { update, render, resize, dispose, get stats() { return stats; }, get flow() { return info.map((e, k) => ({ a: e.a, b: e.b, dir: +phase[k].dir.toFixed(2), ph: +phase[k].ph.toFixed(1) })); } };
}
