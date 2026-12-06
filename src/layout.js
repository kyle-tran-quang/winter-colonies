// Where each colony lives on screen. All values are CSS pixels, origin top-left.
// The stations keep their true bearing (Malin Head north, Cork south, Dublin east, Valentia
// south-west…) on a loosely stretched map, then a few rounds of relaxation keep a clear
// zone of "inhibition" between neighbours.

import { STATIONS } from './data/sources.js';

const LON = [-10.6, -5.9];
const LAT = [51.6, 55.7];

export function computeLayout(w, h) {
  const portrait = h > w * 1.05;
  const m = Math.min(w, h);
  const R = m * (portrait ? 0.125 : 0.105);       // base colony radius
  const gap = R * 0.16;                            // clear zone between colonies

  // map area (leaves the bottom-right corner free for the specimen tag)
  const area = portrait
    ? { x0: w * 0.12, x1: w * 0.88, y0: h * 0.10, y1: h * 0.80 }
    : { x0: w * 0.10, x1: w * 0.90, y0: h * 0.13, y1: h * 0.86 };

  const radius = { dublin: 1.0, malin: 0.92, shannon: 1.08, valentia: 0.95, cork: 1.0, belmullet: 0.9 };

  const pts = STATIONS.map(s => ({
    id: s.id,
    x: area.x0 + ((s.lon - LON[0]) / (LON[1] - LON[0])) * (area.x1 - area.x0),
    y: area.y1 - ((s.lat - LAT[0]) / (LAT[1] - LAT[0])) * (area.y1 - area.y0),
    r: R * radius[s.id],
    hx: 0, hy: 0,
  }));
  pts.forEach(p => { p.hx = p.x; p.hy = p.y; });

  // relaxation: push apart when closer than r_i + r_j + gap, spring gently back to the true bearing
  for (let it = 0; it < 60; it++) {
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1e-3;
        const want = a.r + b.r + gap;
        if (d < want) {
          const k = (want - d) / d * 0.5;
          dx *= k; dy *= k;
          a.x -= dx; a.y -= dy; b.x += dx; b.y += dy;
        }
      }
    }
    for (const p of pts) {
      p.x += (p.hx - p.x) * 0.02; p.y += (p.hy - p.y) * 0.02;
      p.x = Math.min(area.x1 + p.r * 0.4, Math.max(area.x0 - p.r * 0.4, p.x));
      p.y = Math.min(area.y1 + p.r * 0.2, Math.max(area.y0 - p.r * 0.2, p.y));
    }
  }

  const labelRect = portrait
    ? { x: w * 0.06, y: h * 0.84, w: w * 0.88, h: h * 0.13 }
    : { x: w - Math.min(340, w * 0.28) - 28, y: h - 150 - 26, w: Math.min(340, w * 0.28), h: 150 };

  return {
    w, h, portrait, R,
    stations: pts.map(({ id, x, y, r }, i) => ({ id, i, x, y, r })),
    labelRect,
    // edges of the slime-mould network (station indices into STATIONS)
    edges: [[0, 2], [2, 4], [2, 5], [5, 1], [1, 0], [4, 3], [3, 5]],
  };
}

/** Index of the colony under a point (within 1.05 × radius), or -1. */
export function stationAt(layout, x, y) {
  let best = -1, bd = Infinity;
  for (const s of layout.stations) {
    const d = Math.hypot(x - s.x, y - s.y);
    if (d < s.r * 1.05 && d < bd) { best = s.i; bd = d; }
  }
  return best;
}
