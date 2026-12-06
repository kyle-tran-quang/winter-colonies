// Gray-Scott reaction-diffusion, baked once at start-up. No per-frame cost: the result is a static,
// seamlessly tiling atlas (a 2-layer texture array) that the field shader reads and slowly warps.
//
//   layer 0  RGBA = four Pearson regimes of the same chemistry, each normalised to 0..1, 1 = the feature
//            R  mitosis spots   (F .0367 k .0649)   cells that divide: overcast, cool
//            G  labyrinth       (F .0290 k .0570)   maze of walls: grey light
//            B  coral           (F .0545 k .0620)   branching coral: bright sun
//            A  holes           (F .0390 k .0580)   negative spots: wet, glossy colonies
//   layer 1  RGBA = felt fibres (fine), felt mottling (medium), two low-frequency warp fields
//            (cheap and instant; computed on the main thread, no simulation).
//
// Everything here is deterministic (seeded) so every visitor grows the same colonies' fine structure; the
// data (temperature, humidity, sun, wind) only decides which regime shows, at what scale, how fast it breathes.

export const RD_N = 128;          // simulation grid (periodic)
export const AT_N = 256;          // atlas size: the sim is bicubic-upsampled so contours stay smooth when magnified
export const REGIMES = [
  { name: 'spots',     F: 0.0367, k: 0.0649, steps: 5200, seed: 11 },
  { name: 'labyrinth', F: 0.0290, k: 0.0570, steps: 6400, seed: 23 },
  { name: 'coral',     F: 0.0545, k: 0.0620, steps: 5200, seed: 37 },
  { name: 'holes',     F: 0.0390, k: 0.0580, steps: 5600, seed: 51, invert: true },   // 1 = a hole
];

function rng(seed) {                         // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Generator: advances one regime a chunk of steps per yield, so a caller may time-slice it. */
export function* grayScott(reg, N = RD_N, chunk = 100) {
  const n2 = N * N, Du = reg.Du ?? 0.30, Dv = Du * 0.5, F = reg.F, K = reg.k;
  let U = new Float32Array(n2).fill(1), V = new Float32Array(n2);
  let U2 = new Float32Array(n2), V2 = new Float32Array(n2);
  const r = rng(reg.seed);
  const seeds = Math.round(n2 / 150);
  for (let s = 0; s < seeds; s++) {          // sprinkle the chemistry-B inoculum everywhere (periodic domain)
    const cx = Math.floor(r() * N), cy = Math.floor(r() * N), rad = 1 + Math.floor(r() * 2.5);
    for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
      if (dx * dx + dy * dy > rad * rad + 0.5) continue;
      const i = ((cy + dy + N) % N) * N + ((cx + dx + N) % N);
      U[i] = 0.5; V[i] = 0.25;
    }
  }
  for (let i = 0; i < n2; i++) { V[i] += (r() - 0.5) * 0.02; }
  const xm = new Int32Array(N), xp = new Int32Array(N);
  for (let x = 0; x < N; x++) { xm[x] = (x + N - 1) % N; xp[x] = (x + 1) % N; }
  for (let step = 0; step < reg.steps; step++) {
    for (let y = 0; y < N; y++) {
      const rm = ((y + N - 1) % N) * N, r0 = y * N, rp = ((y + 1) % N) * N;
      for (let x = 0; x < N; x++) {
        const a = xm[x], b = xp[x], i = r0 + x;
        const u = U[i], v = V[i];
        const lu = 0.2 * (U[r0 + a] + U[r0 + b] + U[rm + x] + U[rp + x]) + 0.05 * (U[rm + a] + U[rm + b] + U[rp + a] + U[rp + b]) - u;
        const lv = 0.2 * (V[r0 + a] + V[r0 + b] + V[rm + x] + V[rp + x]) + 0.05 * (V[rm + a] + V[rm + b] + V[rp + a] + V[rp + b]) - v;
        const uvv = u * v * v;
        U2[i] = u + Du * lu - uvv + F * (1 - u);
        V2[i] = v + Dv * lv + uvv - (F + K) * v;
      }
    }
    let t = U; U = U2; U2 = t; t = V; V = V2; V2 = t;
    if (step % chunk === chunk - 1) yield step / reg.steps;
  }
  const o = normalise(V, N);
  if (reg.invert) for (let i = 0; i < o.length; i++) o[i] = 255 - o[i];
  return o;
}

/** V -> 0..1 using robust percentiles (so thresholds mean the same thing in every regime), then
 *  bicubic-upsampled (periodic) to AT_N. */
function normalise(V, N) {
  const s = Float32Array.from(V).sort();
  const lo = s[Math.floor(s.length * 0.03)], hi = s[Math.floor(s.length * 0.985)];
  const span = Math.max(hi - lo, 1e-4);
  const f = new Float32Array(N * N);
  for (let i = 0; i < f.length; i++) f[i] = Math.min(1, Math.max(0, (V[i] - lo) / span));
  return upsample(f, N, AT_N);
}
const cr = (t, a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
function upsample(f, N, M) {
  const out = new Uint8Array(M * M), k = N / M, tmp = new Float32Array(M * N);
  for (let y = 0; y < N; y++) for (let X = 0; X < M; X++) {         // horizontal pass
    const x = (X + 0.5) * k - 0.5, x0 = Math.floor(x), t = x - x0, r = y * N;
    tmp[y * M + X] = cr(t, f[r + ((x0 - 1 + N) % N)], f[r + ((x0 + N) % N)], f[r + ((x0 + 1) % N)], f[r + ((x0 + 2) % N)]);
  }
  for (let Y = 0; Y < M; Y++) for (let X = 0; X < M; X++) {         // vertical pass
    const y = (Y + 0.5) * k - 0.5, y0 = Math.floor(y), t = y - y0;
    const v = cr(t, tmp[((y0 - 1 + N) % N) * M + X], tmp[((y0 + N) % N) * M + X], tmp[((y0 + 1) % N) * M + X], tmp[((y0 + 2) % N) * M + X]);
    out[Y * M + X] = Math.round(Math.min(1, Math.max(0, v)) * 255);
  }
  return out;
}

// ---- layer 1: felt fibres + warp, periodic, cheap
const hsh = (x, y, s) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
function periodicNoise(N, cell, seed) {      // smooth value noise with `cell` lattice cells per tile
  const out = new Float32Array(N * N), sc = cell / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const fx = x * sc, fy = y * sc, ix = Math.floor(fx), iy = Math.floor(fy);
    let tx = fx - ix, ty = fy - iy; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    const g = (a, b) => hsh(((a % cell) + cell) % cell, ((b % cell) + cell) % cell, seed);
    const a = g(ix, iy), b = g(ix + 1, iy), c = g(ix, iy + 1), d = g(ix + 1, iy + 1);
    out[y * N + x] = (a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * ty;
  }
  return out;
}
export function feltLayer(N = AT_N) {
  const px = new Uint8Array(N * N * 4);
  // fine fibres: white noise, blurred a hair, plus the 1/2-scale octave; then contrast-stretched
  const w = new Float32Array(N * N);
  for (let i = 0; i < w.length; i++) w[i] = hsh(i % N, (i / N) | 0, 91);
  const bl = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += w[((y + dy + N) % N) * N + ((x + dx + N) % N)] * (dx === 0 && dy === 0 ? 4 : (dx === 0 || dy === 0 ? 2 : 1));
    bl[y * N + x] = s / 16;
  }
  const mid = periodicNoise(N, 32, 5), mid2 = periodicNoise(N, 16, 6), wx = periodicNoise(N, 4, 7), wy = periodicNoise(N, 4, 8), wx2 = periodicNoise(N, 8, 9);
  for (let i = 0; i < N * N; i++) {
    const fine = Math.min(1, Math.max(0, (bl[i] - 0.5) * 3.2 + 0.5));
    const med = Math.min(1, Math.max(0, (mid[i] * 0.6 + mid2[i] * 0.4 - 0.5) * 2.2 + 0.5));
    px[i * 4] = fine * 255; px[i * 4 + 1] = med * 255;
    px[i * 4 + 2] = Math.min(255, Math.max(0, (wx[i] * 0.75 + wx2[i] * 0.25) * 255));
    px[i * 4 + 3] = Math.min(255, Math.max(0, wy[i] * 255));
  }
  return px;
}

export function packRegimes(fields, N = AT_N) {   // fields: 4 x Uint8Array(N*N) -> RGBA
  const px = new Uint8Array(N * N * 4);
  for (let c = 0; c < 4; c++) { const f = fields[c]; for (let i = 0; i < N * N; i++) px[i * 4 + c] = f ? f[i] : 128; }
  return px;
}
