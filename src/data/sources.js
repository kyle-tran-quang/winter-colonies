// Live data. Open-Meteo is primary (one multi-location request), Met Éireann supplements.
// Every value that reaches the screen comes from one of these two responses,
// or from the solar equations in solar.js. Nothing is invented: when a request
// fails we keep the last real response and say how old it is.

export const STATIONS = [
  // morph = which colony form lives at this station (see gl/field.js)
  // coordinates are the stations' approximate positions
  { id: 'dublin',     name: 'Dublin',     met: 'dublin',     lat: 53.43, lon: -6.25,  morph: 0 },
  { id: 'malin',      name: 'Malin Head', met: 'malin-head', lat: 55.37, lon: -7.34,  morph: 1 },
  { id: 'shannon',    name: 'Shannon',    met: 'shannon',    lat: 52.70, lon: -8.92,  morph: 2 },
  { id: 'valentia',   name: 'Valentia',   met: 'valentia',   lat: 51.94, lon: -10.24, morph: 3 },
  { id: 'cork',       name: 'Cork',       met: 'cork',       lat: 51.84, lon: -8.49,  morph: 4 },
  { id: 'belmullet',  name: 'Belmullet',  met: 'belmullet',  lat: 54.23, lon: -10.00, morph: 5 },
];

const OM_URL = 'https://api.open-meteo.com/v1/forecast';
const MET_URL = 'https://prodapi.metweb.ie/observations/';
const CACHE_KEY = 'winter-colonies:v1';
const HISTORY_DAYS = 60;

export const OM_REFRESH_MS = 5 * 60 * 1000;
export const MET_REFRESH_MS = 15 * 60 * 1000;

const HISTORY_REFRESH_MS = 60 * 60 * 1000;   // 60 days of daily values barely change: once an hour is plenty

function locations() {
  return { latitude: STATIONS.map(s => s.lat).join(','), longitude: STATIONS.map(s => s.lon).join(',') };
}

/** Light request (every 5 min): what the sky is doing right now. */
function liveQuery() {
  const q = new URLSearchParams({
    ...locations(),
    current: [
      'temperature_2m', 'relative_humidity_2m', 'precipitation', 'cloud_cover',
      'surface_pressure', 'wind_speed_10m', 'wind_direction_10m', 'is_day',
      'shortwave_radiation', 'direct_radiation', 'uv_index',
    ].join(','),
    minutely_15: 'sunshine_duration',
    past_minutely_15: '4',
    forecast_minutely_15: '1',
    timezone: 'GMT',
    wind_speed_unit: 'kmh',
  });
  return `${OM_URL}?${q}`;
}

/** Heavy request (hourly): the daily diary that grows the rings and feeds the label's day-length facts. */
function historyQuery() {
  const q = new URLSearchParams({
    ...locations(),
    daily: 'sunrise,sunset,daylight_duration,sunshine_duration',
    past_days: String(HISTORY_DAYS),
    forecast_days: '2',
    timezone: 'GMT',
  });
  return `${OM_URL}?${q}`;
}

class RateLimited extends Error {
  constructor(retryAfterSec) { super('429 rate limited'); this.retryAfterSec = retryAfterSec; }
}

async function getJSON(url, timeoutMs = 12000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (res.status === 429) throw new RateLimited(parseInt(res.headers.get('retry-after'), 10) || 600);
    if (!res.ok) throw new Error(`${res.status} ${url.slice(0, 60)}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Open-Meteo (timezone=GMT) times carry no zone: "2026-12-05T11:45" or "2026-12-05". */
function gmt(s) {
  return new Date(s.length === 10 ? s + 'T00:00:00Z' : s + ':00Z');
}

/** Reduce one station's live block + history block to what the model needs. */
function reduceOM(loc, hist) {
  const c = loc.current;
  const m = loc.minutely_15;
  // the 15-min block that matches `current.time` (sunshine seconds out of 900)
  let sun15 = null;
  if (m && m.time) {
    let idx = m.time.indexOf(c.time);
    if (idx < 0) idx = m.time.length - 1;
    const v = m.sunshine_duration[idx];
    if (v != null) sun15 = Math.min(1, Math.max(0, v / 900));
  }
  const d = hist.daily;
  return {
    time: gmt(c.time),
    temp: c.temperature_2m,
    humidity: c.relative_humidity_2m,
    precip: c.precipitation,
    cloud: c.cloud_cover,
    pressure: c.surface_pressure,
    wind: c.wind_speed_10m,
    windDir: c.wind_direction_10m,
    isDay: c.is_day === 1,
    shortwave: c.shortwave_radiation,
    direct: c.direct_radiation,
    uv: c.uv_index,
    sun15,
    daily: {
      day: d.time.map(gmt),
      sunrise: d.sunrise.map(gmt),
      sunset: d.sunset.map(gmt),
      daylight: d.daylight_duration,   // seconds
      sunshine: d.sunshine_duration,   // seconds
    },
  };
}

function num(s) {
  const v = parseFloat(String(s).trim());
  return Number.isFinite(v) ? v : null;
}

/** Latest hourly observation from Met Éireann for one station, or null. */
async function fetchMetStation(slug) {
  const arr = await getJSON(`${MET_URL}${slug}/today`, 9000);
  if (!Array.isArray(arr) || !arr.length) return null;
  // Undocumented endpoint: today it is newest-first, but don't rely on that.
  // "dd-mm-yyyy" + "hh:mm" -> sortable key.
  const key = x => {
    const [d, m, y] = String(x.date).split('-');
    return `${y}${m}${d}${x.reportTime}`;
  };
  const o = arr.reduce((a, b) => (key(b) > key(a) ? b : a));
  return {
    station: o.name,
    reportTime: o.reportTime,
    date: o.date,
    temp: num(o.temperature),
    humidity: num(o.humidity),
    pressure: num(o.pressure),
    description: (o.weatherDescription || '').trim(),
  };
}

export class DataFeed {
  constructor() {
    this.om = null;          // array aligned with STATIONS (live block + daily history merged)
    this.met = {};           // id -> obs
    this.omAt = 0;           // ms epoch of last good live Open-Meteo response
    this.histAt = 0;         // ms epoch of last good history response
    this.metAt = 0;
    this.blockedUntil = 0;   // ms epoch: Open-Meteo asked us to back off (429)
    this.liveRaw = null;
    this.histRaw = null;
    this.onUpdate = () => {};
    this.status = 'idle';    // idle | live | cached | offline
    this._restore();
  }

  _rebuild() {
    if (!this.liveRaw || !this.histRaw) return false;
    this.om = this.liveRaw.map((loc, i) => reduceOM(loc, this.histRaw[i]));
    return true;
  }

  _restore() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return;
      const j = JSON.parse(raw);
      const ok = a => Array.isArray(a) && a.length === STATIONS.length;
      if (!ok(j.live) || !ok(j.hist)) return;
      if (Date.now() - j.omAt > 36 * 3600 * 1000) return; // too old to be honest about
      this.liveRaw = j.live; this.histRaw = j.hist;
      this.met = j.met || {};
      this.omAt = j.omAt; this.histAt = j.histAt || 0; this.metAt = j.metAt || 0;
      this.blockedUntil = j.blockedUntil || 0;
      if (this._rebuild()) this.status = 'cached';
    } catch { /* ignore a corrupt or old-format cache */ }
  }

  _persist() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        live: this.liveRaw, hist: this.histRaw, met: this.met,
        omAt: this.omAt, histAt: this.histAt, metAt: this.metAt, blockedUntil: this.blockedUntil,
      }));
    } catch { /* storage full / disabled */ }
  }

  _fail(e) {
    if (e instanceof RateLimited) {
      this.blockedUntil = Date.now() + e.retryAfterSec * 1000;
      this._persist();   // remember across reloads so a refresh doesn't hammer a limited API
      console.warn(`[winter-colonies] Open-Meteo rate limit; keeping last real data for ${e.retryAfterSec}s`);
    } else {
      console.warn('[winter-colonies] Open-Meteo fetch failed:', e.message);
    }
    this.status = this.om ? 'cached' : 'offline';
    this.onUpdate('error');
  }

  async _fetchStations(url) {
    const j = await getJSON(url);
    const arr = Array.isArray(j) ? j : [j];
    if (arr.length !== STATIONS.length) throw new Error('shape');
    return arr;
  }

  /** Light, frequent. Also pulls history first if we don't have it yet or it's an hour old. */
  async refreshOM() {
    if (Date.now() < this.blockedUntil) { this.status = this.om ? 'cached' : 'offline'; return; }
    try {
      if (!this.histRaw || Date.now() - this.histAt > HISTORY_REFRESH_MS) {
        const h = await this._fetchStations(historyQuery());
        if (h.some(x => !x.daily)) throw new Error('shape');
        this.histRaw = h; this.histAt = Date.now();
      }
      const l = await this._fetchStations(liveQuery());
      if (l.some(x => !x.current)) throw new Error('shape');
      this.liveRaw = l;
      if (!this._rebuild()) throw new Error('shape');
      this.omAt = Date.now();
      this.status = 'live';
      this._persist();
      this.onUpdate('om');
    } catch (e) {
      this._fail(e);
    }
  }

  async refreshMet() {
    const results = await Promise.allSettled(STATIONS.map(s => fetchMetStation(s.met)));
    let any = false;
    results.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value) {
        this.met[STATIONS[i].id] = r.value;
        any = true;
      }
    });
    if (any) {
      this.metAt = Date.now();
      this._persist();
      this.onUpdate('met');
    }
  }

  start() {
    this.refreshOM();
    this.refreshMet();
    this._t1 = setInterval(() => this.refreshOM(), OM_REFRESH_MS);
    this._t2 = setInterval(() => this.refreshMet(), MET_REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - this.omAt > OM_REFRESH_MS) this.refreshOM();
    });
  }
}
