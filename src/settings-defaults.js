// Shared by the island (main.js) and the settings window (settings.js).
// Saved settings are merged over these defaults, so new options get sensible values.

export const DEFAULTS = {
  windows: { hideFullscreen: true, syncTheme: true, syncAccent: true },
  dock: {
    enabled: true, hideTaskbar: true, autoHide: false, hideDelay: 500, align: "center", blur: true, controls: true,
    size: 48, gap: 6, offset: 4, radius: 18, zoom: 160,
    color: "#2c2c30", opacity: 55, search: true, running: true, trash: true, downloads: true, badges: true, bounce: true, clock: true, cornerText: "auto",
    // Hot corners: none | taskview | desktop | quick | notifications | search | lock
    corners: { tl: "none", tr: "none", bl: "none", br: "none" },
    hover: "preview", previewWidth: 240, previewDelay: 300, previewOpacity: 94, previewRadius: 16,
  },
  location: { name: "Purbalingga", region: "Jawa Tengah, Indonesia", lat: -7.3886, lon: 109.3636, timezone: "Asia/Jakarta" },
  weather: { enabled: true, unit: "celsius", refreshMin: 15 },
  prayer: {
    enabled: true,
    method: "kemenag",
    fajrAngle: 20,     // used when method = "custom"
    ishaAngle: 18,     // used when method = "custom"
    asr: "shafii",     // shafii | hanafi
    ihtiyat: 2,        // minutes of safety margin
    remindBefore: 10,  // minutes, 0 = off
    sound: "adzan",    // adzan | ding | none
    volume: 80,
    quietSubuh: false,
  },
  notifications: { enabled: true, peekSeconds: 6, ignore: "" },
  media: { enabled: true, peekOnTrack: true, volumeHud: true },
  calendar: {
    holidays: true,  // Indonesian national holidays (Google public calendar)
    icalUrls: "",    // one .ics URL per line (e.g. Google Calendar "secret address in iCal format")
    agenda: true,    // agenda lines under the calendar
  },
  panel: { disk: true, gpu: true, net: true, status: true, clipboard: true },
  appearance: { accent: "#30d158", background: "black", clock24: true, showSeconds: true, weekStart: "mon" },
  behavior: { triggerWidth: 380, revealDelay: 150, hideDelay: 350 },
};

export const HOLIDAY_ICS =
  "https://calendar.google.com/calendar/ical/id.indonesian%23holiday%40group.v.calendar.google.com/public/basic.ics";

/** Prayer calculation methods: Subuh/Isya sun angles (or Isya minutes after Maghrib). */
export const METHODS = {
  kemenag: { label: "Kemenag RI (Indonesia)", fajr: 20, isha: 18 },
  mwl: { label: "Muslim World League", fajr: 18, isha: 17 },
  egypt: { label: "Mesir (Egyptian General Authority)", fajr: 19.5, isha: 17.5 },
  isna: { label: "ISNA (Amerika Utara)", fajr: 15, isha: 15 },
  ummalqura: { label: "Umm al-Qura (Makkah)", fajr: 18.5, ishaMinutes: 90 },
  custom: { label: "Kustom" },
};

/** Island background presets → CSS variables. */
export const BACKGROUNDS = {
  black: { label: "Hitam pekat", bg: "#000000", hover: "#1c1c1e", track: "#2c2c2e", line: "#1c1c1e" },
  graphite: { label: "Grafit", bg: "#1c1c1e", hover: "#2c2c2e", track: "#3a3a3c", line: "#2c2c2e" },
  midnight: { label: "Biru malam", bg: "#0b1220", hover: "#16203a", track: "#22304f", line: "#16203a" },
  plum: { label: "Ungu tua", bg: "#160b1f", hover: "#24132f", track: "#341d43", line: "#24132f" },
};

export const ACCENTS = ["#30d158", "#0a84ff", "#ff9f0a", "#ff375f", "#bf5af2", "#64d2ff", "#ffd60a", "#f5f5f7"];

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

/** Deep-merges saved settings over the defaults (unknown keys are dropped). */
export function mergeSettings(saved, base = DEFAULTS) {
  const out = {};
  for (const [k, def] of Object.entries(base)) {
    const v = saved?.[k];
    if (isObj(def)) out[k] = mergeSettings(isObj(v) ? v : {}, def);
    else out[k] = v === undefined || v === null || typeof v !== typeof def ? def : v;
  }
  if (base === DEFAULTS && saved?.dock?.labels === false && !saved.dock.hover) {
    out.dock.hover = "off";
  }
  return out;
}

/** Prayer parameters for prayerTimes() from the settings. */
export function prayerParams(p) {
  const m = METHODS[p.method] ?? METHODS.kemenag;
  return {
    fajrAngle: p.method === "custom" ? p.fajrAngle : m.fajr,
    ishaAngle: p.method === "custom" ? p.ishaAngle : m.isha,
    ishaMinutes: p.method === "custom" ? undefined : m.ishaMinutes,
    asrFactor: p.asr === "hanafi" ? 2 : 1,
    ihtiyat: p.ihtiyat,
  };
}

/** UTC offset in hours of an IANA time zone at a given moment, e.g. "Asia/Jakarta" → 7. */
export function tzOffsetHours(timeZone, date = new Date()) {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" })
      .formatToParts(date)
      .find((p) => p.type === "timeZoneName")?.value; // "GMT+7", "GMT+5:30", "GMT"
    const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(part ?? "");
    if (!m) return 0;
    const h = Number(m[2]) + Number(m[3] ?? 0) / 60;
    return m[1] === "-" ? -h : h;
  } catch {
    return -new Date().getTimezoneOffset() / 60;
  }
}

/** Ignore-list match: comma/newline separated, case-insensitive substring of the app name. */
export function isIgnored(appName, ignore) {
  const name = (appName ?? "").toLowerCase();
  return ignore
    .split(/[,\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((word) => name.includes(word));
}
