// Minimal iCalendar (.ics) reader for the island calendar:
// VEVENT with SUMMARY / DTSTART / DTEND / DURATION / RRULE / EXDATE / RECURRENCE-ID / STATUS.
// Recurrence support: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT, UNTIL, BYDAY (weekly).

import { tzOffsetHours } from "./settings-defaults.js";

const DAY = 86400000;

/** Splits "NAME;P=1;Q=\"a:b\":value" at the first colon outside quotes. */
function splitLine(line) {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ":" && !quoted) {
      const head = line.slice(0, i);
      const value = line.slice(i + 1);
      const parts = head.split(";");
      const params = {};
      for (const p of parts.slice(1)) {
        const eq = p.indexOf("=");
        if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
      }
      return { name: parts[0].toUpperCase(), params, value };
    }
  }
  return null;
}

const unescapeText = (s) =>
  s.replace(/\\\\/g, "\u0000").replace(/\\n/gi, "\n").replace(/\\([,;])/g, "$1").replace(/\u0000/g, "\\");

/** Parses DATE / DATE-TIME values. Returns { date: Date, allDay: boolean } or null. */
export function parseDate(value, params = {}) {
  const v = value.trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m || params.VALUE === "DATE") {
    m ??= /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!m) return null;
    return { date: new Date(+m[1], +m[2] - 1, +m[3]), allDay: true };
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (m[7] === "Z") return { date: new Date(Date.UTC(y, mo - 1, d, h, mi, s)), allDay: false };
  if (params.TZID) {
    // Wall-clock time in another zone → absolute time.
    const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
    const off = tzOffsetHours(params.TZID, new Date(asUtc));
    return { date: new Date(asUtc - off * 3600000), allDay: false };
  }
  return { date: new Date(y, mo - 1, d, h, mi, s), allDay: false }; // floating time = local
}

/** "PT1H30M", "P1D" → milliseconds */
function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return 0;
  const [, sign, w, d, h, mi, s] = m;
  const ms = ((+w || 0) * 7 * 24 * 3600 + (+d || 0) * 24 * 3600 + (+h || 0) * 3600 + (+mi || 0) * 60 + (+s || 0)) * 1000;
  return sign === "-" ? -ms : ms;
}

function parseRule(v) {
  const r = {};
  for (const part of v.split(";")) {
    const [k, val] = part.split("=");
    if (k && val) r[k.toUpperCase()] = val;
  }
  return r;
}

/**
 * @param {string} text  .ics file contents
 * @param {{kind: "holiday"|"user", name?: string}} source
 */
export function parseICS(text, source) {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events = [];
  let cur = null;

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = { exdates: [] }; continue; }
    if (line === "END:VEVENT") {
      if (cur?.start && cur.status !== "CANCELLED") events.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const p = splitLine(line);
    if (!p) continue;
    switch (p.name) {
      case "UID": cur.uid = p.value; break;
      case "SUMMARY": cur.summary = unescapeText(p.value); break;
      case "DESCRIPTION": cur.description = unescapeText(p.value); break;
      case "LOCATION": cur.location = unescapeText(p.value); break;
      case "STATUS": cur.status = p.value.toUpperCase(); break;
      case "RRULE": cur.rrule = parseRule(p.value); break;
      case "DURATION": cur.duration = parseDuration(p.value); break;
      case "DTSTART": {
        const d = parseDate(p.value, p.params);
        if (d) { cur.start = d.date; cur.allDay = d.allDay; }
        break;
      }
      case "DTEND": {
        const d = parseDate(p.value, p.params);
        if (d) cur.end = d.date;
        break;
      }
      case "EXDATE":
        for (const v of p.value.split(",")) {
          const d = parseDate(v, p.params);
          if (d) cur.exdates.push(d.date.getTime());
        }
        break;
      case "RECURRENCE-ID": {
        const d = parseDate(p.value, p.params);
        if (d) cur.recurrenceId = d.date.getTime();
        break;
      }
    }
  }

  // An overridden occurrence (RECURRENCE-ID) replaces that date in its series.
  const overrides = new Map();
  for (const e of events) {
    if (e.recurrenceId != null && e.uid) {
      if (!overrides.has(e.uid)) overrides.set(e.uid, []);
      overrides.get(e.uid).push(e.recurrenceId);
    }
  }

  for (const e of events) {
    if (!e.end) e.end = new Date(e.start.getTime() + (e.duration ?? (e.allDay ? DAY : 0)));
    if (e.rrule && e.uid && overrides.has(e.uid)) e.exdates.push(...overrides.get(e.uid));
    e.exdates = new Set(e.exdates);
    e.summary ??= "(tanpa judul)";
    e.source = source.kind;
    // Google's Indonesian holiday calendar: "Hari libur nasional" vs "Perayaan" (observance).
    e.holiday = source.kind === "holiday" && !/perayaan|observance/i.test(e.description ?? "");
  }
  return events;
}

const WEEKDAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function addMonths(d, n) {
  const r = new Date(d);
  r.setMonth(r.getMonth() + n);
  return r.getDate() === d.getDate() ? r : null; // skip e.g. 31 Feb
}

/** All occurrences overlapping [from, to), sorted by start time. */
export function occurrences(events, from, to) {
  const out = [];
  const f = from.getTime(), t = to.getTime();
  const push = (e, start) => {
    const s = start.getTime();
    const len = e.end - e.start;
    if (s < t && s + Math.max(len, 1) > f && !e.exdates.has(s)) out.push({ ...e, start, end: new Date(s + len) });
  };

  for (const e of events) {
    if (!e.rrule) { push(e, e.start); continue; }
    const r = e.rrule;
    const interval = Math.max(1, Number(r.INTERVAL) || 1);
    const count = r.COUNT ? Number(r.COUNT) : Infinity;
    const until = r.UNTIL ? parseDate(r.UNTIL)?.date.getTime() ?? Infinity : Infinity;
    let n = 0;
    const accept = (d) => {
      if (d.getTime() > until || n >= count) return false;
      n++;
      push(e, d);
      return true;
    };

    if (r.FREQ === "WEEKLY" && r.BYDAY) {
      const days = r.BYDAY.split(",").map((x) => WEEKDAYS[x.slice(-2)]).filter((x) => x != null).sort();
      const week0 = new Date(e.start.getFullYear(), e.start.getMonth(), e.start.getDate() - e.start.getDay());
      for (let w = 0; w < 2000; w += interval) {
        let stop = false;
        for (const wd of days) {
          const d = new Date(week0.getFullYear(), week0.getMonth(), week0.getDate() + w * 7 + wd,
            e.start.getHours(), e.start.getMinutes(), e.start.getSeconds());
          if (d < e.start) continue;
          if (d.getTime() >= t || !accept(d)) { stop = true; break; }
        }
        if (stop) break;
      }
      continue;
    }

    let d = new Date(e.start);
    let step = 0; // periods since DTSTART (months/years), so skipped months don't repeat
    for (let i = 0; i < 5000 && d.getTime() < t; i++) {
      if (!accept(d)) break;
      let next = null;
      switch (r.FREQ) {
        case "DAILY": next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + interval, d.getHours(), d.getMinutes(), d.getSeconds()); break;
        case "WEEKLY": next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * interval, d.getHours(), d.getMinutes(), d.getSeconds()); break;
        case "MONTHLY":
          for (let k = 0; !next && k < 48; k++) { step++; next = addMonths(e.start, step * interval); }
          break;
        case "YEARLY":
          for (let k = 0; !next && k < 8; k++) { step++; next = addMonths(e.start, step * interval * 12); } // skips 29 Feb in non-leap years
          break;
      }
      if (!next) break;
      d = next;
    }
  }
  return out.sort((a, b) => a.start - b.start || b.allDay - a.allDay);
}
