// Turns raw feed data + the sun into smoothed, drawable state.
// Everything eases over seconds-to-minutes so a data change reads as growth, not a jump.

import { STATIONS } from './sources.js';
import { sunPosition, sunTimes, dayLengthForDOY } from './solar.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

export const RING_W = 512;          // ring profile texture width (samples across radius)
export const WEEKS = 9;             // 9 weeks = 63 days, one ridge per week, one hairline per day
export const DAYS = WEEKS * 7;

/**
 * Dev-only overrides so the sunny states can be inspected in winter.
 * They are never part of the visible UI; when active the label says "preview".
 *   ?t=2026-06-21T12:00   simulated instant (UTC)
 *   ?sun=0..1  ?cloud=0..1  ?rain=0..1  ?wind=km/h
 */
export function readOverrides() {
  const q = new URLSearchParams(location.search);
  const o = {};
  if (q.has('t')) {
    const s = q.get('t');
    const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z');
    if (!isNaN(d)) o.t = d;
  }
  for (const k of ['sun', 'cloud', 'rain']) if (q.has(k)) o[k] = clamp(parseFloat(q.get(k)));
  if (q.has('wind')) o.wind = parseFloat(q.get('wind'));
  o.active = Object.keys(o).length > 0;
  return o;
}

const DEFAULT = { sun: 0, cloud: 0.8, humidity: 0.85, temp: 9, wind: 10, windDir: 270, precip: 0, pressure: 1015 };

export class Model {
  constructor(feed, overrides) {
    this.feed = feed;
    this.ov = overrides;
    this.stations = STATIONS.map(() => ({ ...DEFAULT, eased: false }));
    this.sunPos = { azimuth: 180, elevation: 0 };
    this.day = 0;           // 0 night … 1 full day
    this.dusk = 0;          // warm twilight weight
    this.now = new Date();
    this.rings = new Uint8Array(RING_W * STATIONS.length * 4);
    this.ringsDirty = true;
    this.ringsVersion = 0;  // bumps each time `rings` is re-baked; GPU consumers re-upload on change
    this._lastRing = 0;
    this.ageSec = null;     // seconds since last good Open-Meteo response
  }

  /** The instant the piece is "at": real time unless previewing. */
  clock() { return this.ov.t ? new Date(this.ov.t.getTime() + (performance.now() - this._t0) ) : new Date(); }

  update(dt) {
    if (this._t0 === undefined) this._t0 = performance.now();
    this.now = this.clock();

    // Sun position is computed for the centre of the island — the field-wide light.
    this.sunPos = sunPosition(this.now, 53.4, -8.0);
    const el = this.sunPos.elevation;
    this.day = smooth(-7, 9, el);
    this.dusk = smooth(-9, -1, el) * (1 - smooth(1, 14, el));

    // ~25 s time constant for live data; the simulator (sim.js) asks for ~3 s so a slider answers while you watch
    const alpha = 1 - Math.exp(-dt / (this.ov.fast ? 3 : 25));
    const f = this.feed;
    this.ageSec = f.omAt ? (Date.now() - f.omAt) / 1000 : null;

    STATIONS.forEach((s, i) => {
      const st = this.stations[i];
      const om = f.om && f.om[i];
      const met = f.met[s.id];
      const tgt = { ...DEFAULT };
      if (om) {
        // "Is the sun actually out": the 15-minute sunshine fraction, softened by direct radiation.
        const direct = clamp(om.direct / 220);
        const sun15 = om.sun15 == null ? direct : om.sun15;
        tgt.sun = om.isDay ? clamp(0.7 * sun15 + 0.3 * direct) : 0;
        tgt.cloud = clamp(om.cloud / 100);
        tgt.humidity = clamp(om.humidity / 100);
        tgt.temp = om.temp;
        tgt.wind = om.wind;
        tgt.windDir = om.windDir;
        tgt.precip = om.precip;
        tgt.pressure = om.pressure;
      }
      if (met && met.temp != null) tgt.temp = met.temp;   // observed beats modelled where we have it

      if (this.ov.sun != null) tgt.sun = this.ov.sun;
      if (this.ov.cloud != null) tgt.cloud = this.ov.cloud;
      if (this.ov.rain != null) tgt.precip = this.ov.rain * 3;
      if (this.ov.wind != null) tgt.wind = this.ov.wind;
      if (this.ov.humidity != null) tgt.humidity = this.ov.humidity;
      if (this.ov.sunScale != null) tgt.sun *= this.ov.sunScale;   // simulator: no sun after dark, whatever the weather says

      const a = st.eased ? alpha : 1;
      st.sun = mix(st.sun, tgt.sun, a);
      st.cloud = mix(st.cloud, tgt.cloud, a);
      st.humidity = mix(st.humidity, tgt.humidity, a);
      st.temp = mix(st.temp, tgt.temp, a);
      st.wind = mix(st.wind, tgt.wind, a);
      st.precip = mix(st.precip, tgt.precip, a);
      st.pressure = mix(st.pressure, tgt.pressure, a);
      // wind direction eased on the unit circle so 359° → 1° doesn't spin the long way
      const ang = tgt.windDir * Math.PI / 180;
      st._wx = mix(st._wx ?? Math.sin(ang), Math.sin(ang), a);
      st._wy = mix(st._wy ?? Math.cos(ang), Math.cos(ang), a);
      st.windDir = (Math.atan2(st._wx, st._wy) * 180 / Math.PI + 360) % 360;
      if (om) st.eased = true;
    });

    // Ring textures: re-bake about once a minute (the outer ring grows with the day).
    const t = performance.now();
    if (this.ringsDirty || t - this._lastRing > 60000) {
      this._bakeRings();
      this.ringsVersion++;
      this._lastRing = t;
      this.ringsDirty = false;
    }
  }

  onData() { this.ringsDirty = true; }

  /**
   * Per-station growth-ring profile: 512 samples from the colony centre (oldest) to its edge (today).
   *   R  weekly ridge   (relief)
   *   G  daily pigment  (sunshine hours / daylight hours, that day)
   *   B  daily hairline (the boundary between two days)
   * Ring width follows that day's real length of daylight.
   */
  _bakeRings() {
    const f = this.feed;
    STATIONS.forEach((s, i) => {
      const row = i * RING_W * 4;
      const om = f.om && f.om[i];
      if (!om) { // no data yet: faint neutral rings, never fabricated "weather"
        for (let x = 0; x < RING_W; x++) {
          const t = x / (RING_W - 1);
          this.rings[row + x * 4] = 128 + 60 * Math.sin(t * 9 * Math.PI * 2);
          this.rings[row + x * 4 + 1] = 90;
          this.rings[row + x * 4 + 2] = 0;
          this.rings[row + x * 4 + 3] = 255;
        }
        return;
      }
      const d = om.daily;
      // index of "today" (UTC date of the data's own timestamp)
      const todayStr = om.time.toISOString().slice(0, 10);
      let ti = d.day.findIndex(x => x.toISOString().slice(0, 10) === todayStr);
      if (ti < 0) ti = d.day.length - 1;
      const start = Math.max(0, ti - (DAYS - 1));
      const idx = []; for (let k = start; k <= ti; k++) idx.push(k);

      // today's ring only exists as far as the day has progressed
      const sr = d.sunrise[ti], ss = d.sunset[ti];
      const prog = clamp((om.time - sr) / (ss - sr), 0.04, 1);
      const widths = idx.map((k, j) => (d.daylight[k] || 27000) * (j === idx.length - 1 ? prog : 1));
      const total = widths.reduce((a, b) => a + b, 0);
      const edges = [0]; widths.forEach(w => edges.push(edges[edges.length - 1] + w / total));

      let j = 0;
      for (let x = 0; x < RING_W; x++) {
        const t = x / (RING_W - 1);
        while (j < idx.length - 1 && t > edges[j + 1]) j++;
        const local = clamp((t - edges[j]) / Math.max(1e-6, edges[j + 1] - edges[j]));
        const k = idx[j];
        const dl = d.daylight[k] || 27000;
        const sunFrac = clamp((d.sunshine[k] || 0) / dl);
        // weekly ridge: position within its week-block of 7 days, counted back from today
        const fromEnd = idx.length - 1 - j;                // 0 = today
        const week = Math.floor(fromEnd / 7);
        const wStartJ = idx.length - 1 - (week * 7 + 6), wEndJ = idx.length - 1 - week * 7;
        const a = edges[Math.max(0, wStartJ)], b = edges[Math.min(idx.length, wEndJ + 1)];
        const wl = clamp((t - a) / Math.max(1e-6, b - a));
        // asymmetric ridge: slow swell, sharp drop (reads like a tree ring / Liesegang band)
        const ridge = Math.pow(wl, 1.6) * (1 - smooth(0.9, 1.0, wl)) + 0.0;
        // hairline where one day ends
        const hair = 1 - smooth(0.0, 0.07, Math.min(local, 1 - local) * 1.0);
        this.rings[row + x * 4] = clamp(ridge) * 255;
        this.rings[row + x * 4 + 1] = sunFrac * 255;
        this.rings[row + x * 4 + 2] = hair * 255;
        this.rings[row + x * 4 + 3] = 255;
      }
    });
  }

  /** Light direction toward the sun in screen space (x east/right, y north/up, z up out of the field). */
  lightVector() {
    const el = this.sunPos.elevation, az = this.sunPos.azimuth * Math.PI / 180;
    // By night, a faint fixed "lichen light" from the upper left so relief never vanishes.
    const nightW = 1 - this.day;
    const e = Math.max(el, 0) * Math.PI / 180;
    let x = Math.sin(az) * Math.cos(e), y = Math.cos(az) * Math.cos(e), z = Math.sin(e);
    x = mix(x, -0.55, nightW); y = mix(y, 0.6, nightW); z = mix(z, 0.5, nightW);
    const n = Math.hypot(x, y, z);
    return [x / n, y / n, z / n];
  }

  /** Daylight facts for the label. */
  facts(i) {
    const f = this.feed, om = f.om && f.om[i];
    if (!om) return null;
    const d = om.daily;
    const todayStr = om.time.toISOString().slice(0, 10);
    const ti = d.day.findIndex(x => x.toISOString().slice(0, 10) === todayStr);
    if (ti < 1) return null;
    const dayLen = d.daylight[ti];
    const delta = dayLen - d.daylight[ti - 1];
    const sunToday = d.sunshine[ti];
    return { dayLen, delta, sunToday, sunrise: d.sunrise[ti], sunset: d.sunset[ti], station: STATIONS[i] };
  }

  /** Days until the winter solstice (positive) or since it (negative) — northern hemisphere. */
  solsticeInfo() {
    const n = this.now;
    const y = n.getUTCFullYear();
    const sol = Date.UTC(y, 11, 21);
    const days = Math.round((sol - Date.UTC(y, n.getUTCMonth(), n.getUTCDate())) / 86400000);
    return days;
  }

  /** Whole-year daylight curve (hours) at a latitude, for the label's hairline. */
  yearCurve(lat, lon, year = this.now.getUTCFullYear(), samples = 53) {
    const out = [];
    for (let k = 0; k < samples; k++) {
      const doy = 1 + Math.round(k * 364 / (samples - 1));
      out.push(dayLengthForDOY(year, doy, lat, lon) / 3600);
    }
    return out;
  }

  doy() {
    const n = this.now;
    return Math.floor((Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - Date.UTC(n.getUTCFullYear(), 0, 0)) / 86400000);
  }

  sunTimesFor(i, date = this.now) {
    const s = STATIONS[i];
    return sunTimes(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), s.lat, s.lon);
  }
}
