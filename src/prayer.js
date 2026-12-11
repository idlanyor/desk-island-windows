// Prayer-time calculation (PrayTimes.org algorithm). Pure computation, no network needed.
// Defaults are Kemenag RI: Subuh 20°, Isya 18°, Ashar Syafi'i, ihtiyat +2 min, Imsak = Subuh − 10 min.

const RAD = Math.PI / 180;
const dsin = (d) => Math.sin(d * RAD);
const dcos = (d) => Math.cos(d * RAD);
const dtan = (d) => Math.tan(d * RAD);
const darcsin = (x) => Math.asin(x) / RAD;
const darccos = (x) => Math.acos(x) / RAD;
const darctan2 = (y, x) => Math.atan2(y, x) / RAD;
const darccot = (x) => Math.atan(1 / x) / RAD;
const fix = (a, b) => { a -= b * Math.floor(a / b); return a < 0 ? a + b : a; };

function julian(y, m, d) {
  if (m <= 2) { y -= 1; m += 12; }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
}

function sunPosition(jd) {
  const D = jd - 2451545.0;
  const g = fix(357.529 + 0.98560028 * D, 360);
  const q = fix(280.459 + 0.98564736 * D, 360);
  const L = fix(q + 1.915 * dsin(g) + 0.02 * dsin(2 * g), 360);
  const e = 23.439 - 0.00000036 * D;
  const RA = darctan2(dcos(e) * dsin(L), dcos(L)) / 15;
  return { decl: darcsin(dsin(e) * dsin(L)), eqt: q / 15 - fix(RA, 24) };
}

const KEMENAG = { fajrAngle: 20, ishaAngle: 18, asrFactor: 1, ihtiyat: 2 };

/**
 * @param {Date} date  local calendar day
 * @param {{lat:number, lon:number, tz:number}} loc  tz = UTC offset in hours (WIB = 7)
 * @param {{fajrAngle?:number, ishaAngle?:number, ishaMinutes?:number, asrFactor?:number, ihtiyat?:number}} [params]
 *        ishaMinutes: Isya = Maghrib + N minutes (Umm al-Qura) instead of an angle
 */
export function prayerTimes(date, { lat, lon, tz }, params = {}) {
  const p = { ...KEMENAG, ...params };
  const y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
  const jd = julian(y, m + 1, d) - lon / (15 * 24);

  const midDay = (t) => fix(12 - sunPosition(jd + t / 24).eqt, 24);
  const angleTime = (angle, t, before) => {
    const { decl } = sunPosition(jd + t / 24);
    const h = darccos((-dsin(angle) - dsin(decl) * dsin(lat)) / (dcos(decl) * dcos(lat))) / 15;
    return midDay(t) + (before ? -h : h);
  };
  const asrTime = (factor, t) => {
    const { decl } = sunPosition(jd + t / 24);
    return angleTime(-darccot(factor + dtan(Math.abs(lat - decl))), t, false);
  };

  const shift = tz - lon / 15;
  const maghrib = angleTime(0.833, 18, false) + shift;
  const hours = {
    subuh: angleTime(p.fajrAngle, 5, true) + shift,
    terbit: angleTime(0.833, 6, true) + shift,
    dzuhur: midDay(12) + shift,
    ashar: asrTime(p.asrFactor, 13) + shift,
    maghrib,
    isya: p.ishaMinutes ? maghrib + p.ishaMinutes / 60 : angleTime(p.ishaAngle, 18, false) + shift,
  };

  const toDate = (h, addMin) => new Date(y, m, d, 0, Math.ceil(h * 60 + addMin)); // round up to whole minute

  const subuh = toDate(hours.subuh, p.ihtiyat);
  return {
    imsak: new Date(subuh.getTime() - 10 * 60000),
    subuh,
    terbit: toDate(hours.terbit, -p.ihtiyat),
    dzuhur: toDate(hours.dzuhur, p.ihtiyat),
    ashar: toDate(hours.ashar, p.ihtiyat),
    maghrib: toDate(hours.maghrib, p.ihtiyat),
    isya: toDate(hours.isya, p.ihtiyat),
  };
}
