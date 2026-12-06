// Solar position + sunrise/sunset (NOAA general solar position equations).
// Pure functions, no DOM — runs in the browser and in Node for verification.

const RAD = Math.PI / 180;

/** Julian day from a JS Date (UTC). */
export function julianDay(date) {
  return date.getTime() / 86400000 + 2440587.5;
}

/** Core solar quantities for a given instant. */
function sunCore(date) {
  const jd = julianDay(date);
  const T = (jd - 2451545.0) / 36525.0;

  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);

  const Mr = M * RAD;
  const C =
    Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * Mr) * 0.000289;

  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);

  const eps0 =
    23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);

  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD)); // radians

  const y = Math.tan((eps * RAD) / 2) ** 2;
  const L0r = L0 * RAD;
  const eqTime =
    4 *
    (y * Math.sin(2 * L0r) -
      2 * e * Math.sin(Mr) +
      4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) -
      0.5 * y * y * Math.sin(4 * L0r) -
      1.25 * e * e * Math.sin(2 * Mr)) /
    RAD; // minutes

  return { decl, eqTime };
}

/**
 * Sun azimuth/elevation at an instant and place.
 * @returns {{azimuth:number, elevation:number}} degrees; azimuth clockwise from north.
 */
export function sunPosition(date, latDeg, lonDeg) {
  const { decl, eqTime } = sunCore(date);
  const minutesUTC =
    date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const trueSolarTime = (minutesUTC + eqTime + 4 * lonDeg + 1440) % 1440;
  const hourAngle = (trueSolarTime / 4 - 180) * RAD;
  const lat = latDeg * RAD;

  const cosZenith =
    Math.sin(lat) * Math.sin(decl) +
    Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  const zenith = Math.acos(Math.min(1, Math.max(-1, cosZenith)));
  const elevation = 90 - zenith / RAD;

  const sinAz =
    (-Math.sin(hourAngle) * Math.cos(decl)) / Math.max(1e-9, Math.sin(zenith));
  const cosAz =
    (Math.sin(decl) - Math.sin(lat) * Math.cos(zenith)) /
    Math.max(1e-9, Math.cos(lat) * Math.sin(zenith));
  let azimuth = Math.atan2(sinAz, cosAz) / RAD;
  azimuth = (azimuth + 360) % 360;
  return { azimuth, elevation };
}

/**
 * Sunrise, sunset and day length for a calendar day at a place.
 * `year/month/day` describe the *local civil date* at the location; the
 * returned Dates are real instants (UTC). Uses the standard -0.833° horizon.
 * @returns {{sunrise:Date|null, sunset:Date|null, solarNoon:Date, dayLengthSec:number}}
 */
export function sunTimes(year, month, day, latDeg, lonDeg) {
  // Evaluate the sun at local solar noon of that date, then solve the hour angle.
  const noonGuess = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  // Two-pass refinement: shift to the true solar noon, re-evaluate declination.
  let t = new Date(noonGuess.getTime() - lonDeg * 4 * 60000);
  for (let i = 0; i < 2; i++) {
    const { decl, eqTime } = sunCore(t);
    const solarNoonUTCmin = 720 - 4 * lonDeg - eqTime;
    t = new Date(Date.UTC(year, month - 1, day, 0, 0, 0) + solarNoonUTCmin * 60000);
    void decl;
  }
  const { decl, eqTime } = sunCore(t);
  const lat = latDeg * RAD;
  const cosH =
    (Math.cos(90.833 * RAD) - Math.sin(lat) * Math.sin(decl)) /
    (Math.cos(lat) * Math.cos(decl));

  const solarNoonUTCmin = 720 - 4 * lonDeg - eqTime;
  const solarNoon = new Date(Date.UTC(year, month - 1, day, 0, 0, 0) + solarNoonUTCmin * 60000);

  if (cosH > 1 || cosH < -1) {
    return { sunrise: null, sunset: null, solarNoon, dayLengthSec: cosH > 1 ? 0 : 86400 };
  }
  const H = Math.acos(cosH) / RAD; // degrees
  const sunrise = new Date(solarNoon.getTime() - H * 4 * 60000);
  const sunset = new Date(solarNoon.getTime() + H * 4 * 60000);
  return { sunrise, sunset, solarNoon, dayLengthSec: (sunset - sunrise) / 1000 };
}

/** Day length in seconds for the *day of year* `doy` (1-366) at a latitude — used for the year curve. */
export function dayLengthForDOY(year, doy, latDeg, lonDeg = 0) {
  const d = new Date(Date.UTC(year, 0, 1) + (doy - 1) * 86400000);
  return sunTimes(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), latDeg, lonDeg).dayLengthSec;
}
