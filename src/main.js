import { prayerTimes } from "./prayer.js";
import {
  TIME_ICONS, PRAYER_ICON, GEAR_ICON, MEDIA_ICONS, ETHERNET_ICON, OFFLINE_ICON,
  volumeIcon, wifiIcon, batteryIcon, weatherInfo,
} from "./icons.js";
import { BACKGROUNDS, HOLIDAY_ICS, mergeSettings, prayerParams, tzOffsetHours, isIgnored } from "./settings-defaults.js";
import { parseICS, occurrences } from "./ics.js";
import "./windows-theme.js";

const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

// ---------- settings (edited in the settings window, applied live) ----------
let S = mergeSettings({});
let LOC = null; // { name, lat, lon, tz, tzName } derived from S.location
const TRIGGER_H = 4;           // px: height of the top-edge strip that reveals the island
const REMINDER_PEEK_MS = 8000;
const MAX_NOTICES = 10;        // kept in the panel's history (list scrolls)

const $ = (id) => document.getElementById(id);

// Demo mode (DESK_ISLAND_DEMO=1): ignore the user's real notifications, clipboard, media,
// network and personal calendars, and show sample data instead (README screenshots).
const DEMO = await invoke("is_demo").catch(() => false);
const live = (p) => !DEMO || p?.demo === true;
const island = $("island");
const expanded = $("expanded");
const peekEl = $("peek");

// ---------- sizes ----------
const css = getComputedStyle(document.documentElement);
const px = (name) => parseFloat(css.getPropertyValue(name));
const TOP = px("--top-gap");
const PEEK_W = px("--peek-w");
const EXPANDED_W = px("--expanded-w");

let isOpen = false;
let monthMode = false;
let peeking = null; // the peek currently shown, if any

/** Size the island for its state and tell Rust where to watch the mouse. */
function applySize() {
  let s = null;
  if (isOpen) s = { w: EXPANDED_W, h: Math.ceil(expanded.offsetHeight) };
  else if (peeking) s = { w: PEEK_W, h: Math.ceil(peekEl.offsetHeight) };

  if (s) {
    island.style.width = `${s.w}px`;
    island.style.height = `${s.h}px`;
    if (DEMO) invoke("demo_island_size", { w: s.w, h: s.h });
    const pad = 4;
    // Starts at y = 0 so the cursor resting on the screen edge still counts as inside.
    invoke("set_hit_rect", {
      x: (window.innerWidth - s.w) / 2 - pad,
      y: 0,
      w: s.w + pad * 2,
      h: TOP + s.h + pad,
      interactive: true,
    });
  } else {
    island.style.width = "";
    island.style.height = "";
    // Hidden: only watch the thin trigger strip and never block clicks there.
    const w = S.behavior.triggerWidth;
    invoke("set_hit_rect", {
      x: (window.innerWidth - w) / 2,
      y: 0,
      w,
      h: TRIGGER_H,
      interactive: false,
    });
  }
}

// ---------- reveal / hide ----------
let revealTimer = null;
let hideTimer = null;
let hovering = false;
let dailyBusy = false;

function onHover(inside) {
  hovering = inside;
  clearTimeout(revealTimer);
  clearTimeout(hideTimer);
  if (inside) {
    if (isOpen) return;
    if (peeking) setOpen(true); // already visible: open right away
    else revealTimer = setTimeout(() => setOpen(true), S.behavior.revealDelay);
  } else if (isOpen && !dailyBusy) {
    hideTimer = setTimeout(() => setOpen(false), S.behavior.hideDelay);
  }
}

function setOpen(open) {
  isOpen = open;
  island.classList.toggle("open", open);
  if (open) {
    // The full panel replaces the peek (a playing adzan keeps playing).
    const showLive = peeking?.activity;
    if (peeking) stopPeek(false);
    if (showLive) daily.show("live");
    renderNoticeTimes();
    loadShortcuts();
    applySize();
  } else {
    daily.show(null);
    setMonthMode(false); // also re-applies size
    if (peekQueue.length) setTimeout(nextPeek, 450);
    else if (daily.current()) {
      const item = daily.current();
      enqueuePeek({ app: "Live Activities", activity: true, transfer: true,
        title: item.label, body: item.path.split(/[\\/]/).pop(), progress: item.percent, duration: 5000 });
    }
  }
}

function setMonthMode(on) {
  monthMode = on;
  viewMonth = null;
  if (!on) {
    selectedDay = null;
    popDay = null;
    renderDayPop();
  }
  island.classList.toggle("month", on);
  $("toggleMonth").setAttribute("aria-label", on ? "Tampilkan minggu ini saja" : "Tampilkan sebulan penuh");
  renderCalendar();
  applySize();
}

listen("island-hover", (e) => onHover(e.payload));

// ---------- peek queue (notifications & reminders) ----------
const peekQueue = [];
let peekTimer = null;

/**
 * @param {{icon?: string, iconHtml?: string, iconClass?: string, letter?: string,
 *          app: string, title: string, body?: string, duration: number,
 *          onShow?: () => void, onStop?: () => void, stoppable?: boolean}} p
 */
function enqueuePeek(p) {
  peekQueue.push(p);
  if (!peeking && !isOpen) nextPeek();
}

function nextPeek() {
  if (isOpen || peeking) return;
  const p = peekQueue.shift();
  if (!p) return;
  peeking = p;

  const icon = $("peekIcon");
  icon.className = "peek-icon app-ico";
  icon.replaceChildren();
  if (p.iconHtml) {
    if (p.iconClass) icon.classList.add(p.iconClass);
    icon.innerHTML = p.iconHtml; // trusted constant from icons.js
  } else {
    fillAppIcon(icon, p.icon, p.letter ?? p.app);
  }
  $("peekApp").textContent = p.app;
  $("peekTitle").textContent = p.title;
  $("peekBody").textContent = p.progress == null ? p.body ?? "" : "";
  $("peekBar").hidden = p.progress == null;
  if (p.progress != null) $("peekBarFill").style.width = `${p.progress}%`;
  $("peekStop").hidden = !p.stoppable;

  island.classList.add("peek");
  applySize();
  p.onShow?.();
  peekTimer = setTimeout(() => stopPeek(true), p.duration);
}

/** Ends the current peek. `runStop` also stops its sound (used by timeout and ■). */
function stopPeek(runStop) {
  clearTimeout(peekTimer);
  const p = peeking;
  peeking = null;
  if (runStop) p?.onStop?.();
  island.classList.remove("peek");
  applySize();
  if (!isOpen && peekQueue.length) setTimeout(nextPeek, 450);
}

$("peekStop").addEventListener("click", (e) => {
  e.stopPropagation();
  stopAdzan();
  if (peeking) stopPeek(true);
});

// ---------- shared UI helpers ----------
function fillAppIcon(el, src, name) {
  el.replaceChildren();
  el.classList.remove("has-img");
  if (src) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    el.appendChild(img);
    el.classList.add("has-img");
  } else {
    el.textContent = (name || "?").trim().charAt(0).toUpperCase();
  }
}

const pad2 = (n) => String(n).padStart(2, "0");
const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const fmtDate = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

function timeAgo(d) {
  const mins = Math.floor((Date.now() - d) / 60000);
  if (mins < 1) return "baru saja";
  if (mins < 60) return `${mins} mnt lalu`;
  return hhmm(d);
}

// ---------- sound ----------
let audioCtx = null;
let adzanAudio = null;

function ding() {
  audioCtx ??= new AudioContext();
  const t0 = audioCtx.currentTime;
  const peak = 0.3 * (S.prayer.volume / 100);
  for (const [freq, at] of [[880, 0], [1320, 0.18]]) {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + at);
    gain.gain.linearRampToValueAtTime(Math.max(peak, 0.0011), t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + at + 0.9);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 1);
  }
}

/**
 * Plays the prayer sound chosen in settings: adzan.mp3 (falls back to a chime when the
 * file is missing), a chime, or nothing. Returns true only when adzan is playing.
 */
async function playAdzan(quiet = false) {
  stopAdzan();
  if (quiet || S.prayer.sound === "none") return false;
  if (S.prayer.sound === "ding") { ding(); return false; }
  const path = await invoke("adzan_path").catch(() => null);
  if (!path) { ding(); return false; }
  adzanAudio = new Audio(convertFileSrc(path));
  adzanAudio.volume = S.prayer.volume / 100;
  try {
    await adzanAudio.play();
    return true;
  } catch (err) {
    console.warn("adzan failed:", err);
    adzanAudio = null;
    ding();
    return false;
  }
}

function stopAdzan() {
  if (adzanAudio) {
    adzanAudio.pause();
    adzanAudio = null;
  }
}

// ---------- prayer times ----------
const PRAYERS = [
  ["imsak", "Imsak", true],
  ["subuh", "Subuh"],
  ["terbit", "Terbit", true],
  ["dzuhur", "Dzuhur"],
  ["ashar", "Ashar"],
  ["maghrib", "Maghrib"],
  ["isya", "Isya"],
];
let today = null;
let tomorrow = null;

function computePrayers(now) {
  const params = prayerParams(S.prayer);
  today = prayerTimes(now, LOC, params);
  tomorrow = prayerTimes(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), LOC, params);

  const list = $("pList");
  list.replaceChildren();
  for (const [key, label, minor] of PRAYERS) {
    const el = document.createElement("div");
    el.className = "p-item" + (minor ? " minor" : "");
    el.dataset.key = key;
    const n = document.createElement("div");
    n.className = "n";
    n.textContent = label;
    const t = document.createElement("div");
    t.className = "t";
    el.append(n, t);
    list.appendChild(el);
  }
}

function nextPrayer(now) {
  for (const [key, label, minor] of PRAYERS) {
    if (!minor && today[key] > now) return { key, label, at: today[key] };
  }
  return { key: "subuh", label: "Subuh", at: tomorrow.subuh, tomorrow: true };
}

function updatePrayers(now) {
  const next = nextPrayer(now);
  const shown = next.tomorrow ? tomorrow : today; // after Isya show tomorrow's schedule
  for (const el of $("pList").children) {
    const at = shown[el.dataset.key];
    el.querySelector(".t").textContent = hhmm(at);
    el.classList.toggle("past", at <= now);
    el.classList.toggle("next", el.dataset.key === next.key);
  }
  const mins = Math.ceil((next.at - now) / 60000);
  const h = Math.floor(mins / 60), m = mins % 60;
  $("pNextName").textContent = `${next.label}${next.tomorrow ? " besok" : ""} ${hhmm(next.at)}`;
  $("pNextIn").textContent = mins <= 0 ? "sekarang" : `dalam ${h ? `${h} jam ` : ""}${m} mnt`;
}

// Reminders fire only in the minute the moment is crossed, so starting the app late never replays old ones.
const firedAlerts = new Set();
function checkPrayerAlerts(now) {
  if (!S.prayer.enabled) return;
  const day = now.toDateString();
  const remind = S.prayer.remindBefore;
  for (const [key, label, minor] of PRAYERS) {
    if (minor) continue;
    const at = today[key];
    const before = new Date(at.getTime() - remind * 60000);

    const preId = `${day}-${key}-pre`;
    if (remind > 0 && now >= before && now - before < 60000 && !firedAlerts.has(preId)) {
      firedAlerts.add(preId);
      enqueuePeek({
        iconHtml: PRAYER_ICON, iconClass: "prayer",
        app: "Pengingat sholat",
        title: `${label} ${remind} menit lagi`,
        body: `Masuk pukul ${hhmm(at)} · ${LOC.name}`,
        duration: REMINDER_PEEK_MS,
      });
    }

    const atId = `${day}-${key}-at`;
    if (now >= at && now - at < 60000 && !firedAlerts.has(atId)) {
      firedAlerts.add(atId);
      const peek = {
        iconHtml: PRAYER_ICON, iconClass: "prayer",
        app: "Waktu sholat",
        title: `Waktunya ${label}`,
        body: `${hhmm(at)} · ${LOC.name}`,
        duration: 20000,
        stoppable: false,
        onStop: stopAdzan,
      };
      // Start the sound when the alert appears; keep the peek up while adzan plays (max 5 min).
      peek.onShow = async () => {
        if (await playAdzan(key === "subuh" && S.prayer.quietSubuh)) {
          $("peekStop").hidden = false;
          clearTimeout(peekTimer);
          peekTimer = setTimeout(() => stopPeek(true), 5 * 60000);
          adzanAudio?.addEventListener("ended", () => { if (peeking === peek) stopPeek(true); });
        }
      };
      enqueuePeek(peek);
    }
  }
}

// ---------- time-of-day icon ----------
function periodOf(now) {
  const eleven = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 11);
  if (now >= today.subuh && now < eleven) return "pagi";
  if (now >= eleven && now < today.ashar) return "siang";
  if (now >= today.ashar && now < today.maghrib) return "sore";
  return "malam";
}

let lastPeriod = null;
function updatePeriod(now) {
  const p = periodOf(now);
  if (p === lastPeriod) return;
  lastPeriod = p;
  const el = $("eTod");
  el.innerHTML = TIME_ICONS[p];
  el.className = `ico tod big ${p}`;
  el.title = `Selamat ${p}`;
  renderWeather(); // day/night may have flipped
}

// ---------- clock loop ----------
let lastDay = null;
let lastMinute = null;
function tick() {
  const now = new Date();
  const { clock24, showSeconds } = S.appearance;
  const h = now.getHours();
  $("eTime").textContent = clock24 ? hhmm(now) : `${h % 12 || 12}:${pad2(now.getMinutes())}`;
  $("eSec").textContent = (showSeconds ? `:${pad2(now.getSeconds())}` : "") + (clock24 ? "" : h < 12 ? " AM" : " PM");

  const day = now.toDateString();
  if (day !== lastDay) {
    lastDay = day;
    firedAlerts.clear();
    $("eDate").textContent = fmtDate.format(now);
    computePrayers(now);
    renderCalendar();
    if (isOpen) applySize();
  }
  updatePrayers(now);
  updatePeriod(now);
  checkPrayerAlerts(now);

  if (now.getMinutes() !== lastMinute) {
    lastMinute = now.getMinutes();
    if (isOpen) renderNoticeTimes();
  }
  setTimeout(tick, 1000 - now.getMilliseconds());
}

// ---------- weather (Open-Meteo, no API key) ----------
let weather = null;
let weatherTimer = null;
let weatherReq = 0; // ignore responses from before a settings change

async function loadWeather() {
  clearTimeout(weatherTimer);
  $("weatherBox").hidden = !S.weather.enabled;
  if (!S.weather.enabled) return;
  const req = ++weatherReq;
  const url =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${LOC.lat}&longitude=${LOC.lon}` +
    "&current=temperature_2m,weather_code,is_day" +
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    (S.weather.unit === "fahrenheit" ? "&temperature_unit=fahrenheit" : "") +
    `&timezone=${encodeURIComponent(LOC.tzName)}&forecast_days=1`;
  try {
    const res = await fetch(url);
    if (req !== weatherReq) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    weather = {
      temp: Math.round(j.current.temperature_2m),
      code: j.current.weather_code,
      isDay: j.current.is_day === 1,
      max: Math.round(j.daily.temperature_2m_max[0]),
      min: Math.round(j.daily.temperature_2m_min[0]),
      rain: j.daily.precipitation_probability_max[0],
    };
    renderWeather();
    weatherTimer = setTimeout(loadWeather, S.weather.refreshMin * 60 * 1000);
  } catch (err) {
    if (req !== weatherReq) return;
    console.warn("weather failed:", err);
    if (!weather) $("eWxLabel").textContent = "Cuaca tidak tersedia";
    weatherTimer = setTimeout(loadWeather, 2 * 60 * 1000);
  }
}

function renderWeather() {
  if (!weather) return;
  const isDay = lastPeriod ? lastPeriod !== "malam" : weather.isDay;
  const info = weatherInfo(weather.code, isDay);
  const el = $("eWxIcon");
  el.innerHTML = info.icon;
  el.className = `ico wx ${info.kind}`;
  el.title = info.label;
  $("eTemp").textContent = `${weather.temp}°`;
  $("eWxLabel").textContent = info.label;
  const rain = weather.rain != null ? ` · hujan ${weather.rain}%` : "";
  $("eWxSub").textContent = `↑${weather.max}° ↓${weather.min}°${rain} · ${LOC.name}`;
}

// ---------- notifications (mirrored from Windows) ----------
const notices = [];

listen("notification", ({ payload: n }) => {
  if (!live(n)) return;
  if (!S.notifications.enabled || isIgnored(n.app_name, S.notifications.ignore)) return;
  const item = { ...n, at: new Date() };
  notices.unshift(item);
  notices.length = Math.min(notices.length, MAX_NOTICES);
  renderNotices();

  const title = n.title || n.app_name;
  enqueuePeek({
    icon: n.icon,
    app: n.attribution ? `${n.app_name} · ${n.attribution}` : n.app_name,
    letter: n.app_name,
    title,
    body: n.body,
    duration: S.notifications.peekSeconds * 1000,
  });
});

function renderNotices() {
  const list = $("notifList");
  list.replaceChildren();
  $("notifCount").textContent = notices.length || "";
  if (!notices.length) list.appendChild(emptyRow("Belum ada notifikasi."));
  for (const n of notices) {
    const row = document.createElement("button");
    row.className = "n-item";
    row.title = `Buka ${n.app_name}`;

    const ico = document.createElement("span");
    ico.className = "app-ico";
    fillAppIcon(ico, n.icon, n.app_name);

    const main = document.createElement("span");
    main.className = "n-main";
    const b = document.createElement("b");
    b.textContent = n.title || n.app_name;
    const body = document.createElement("span");
    body.textContent = n.body ? ` — ${n.body}` : "";
    main.append(b, body);

    const meta = document.createElement("span");
    meta.className = "n-meta";
    meta.dataset.at = n.at.getTime();
    meta.textContent = `${n.app_name} · ${timeAgo(n.at)}`;

    row.append(ico, main, meta);
    row.addEventListener("click", () => invoke("open_app", { appId: n.app_id }));
    list.appendChild(row);
  }
  updateFeed();
}

function renderNoticeTimes() {
  notices.forEach((n, i) => {
    const meta = $("notifList").children[i]?.querySelector(".n-meta");
    if (meta) meta.textContent = `${n.app_name} · ${timeAgo(n.at)}`;
  });
  clips.forEach((c, i) => {
    const meta = $("clipList").children[i]?.querySelector(".n-meta");
    if (meta) meta.textContent = timeAgo(c.at);
  });
}

function emptyRow(text) {
  const el = document.createElement("div");
  el.className = "feed-empty";
  el.textContent = text;
  return el;
}

// ---------- clipboard history (memory only) ----------
const MAX_CLIPS = 25;
const clips = []; // Newest first, including pinned items.

listen("clipboard", ({ payload: text }) => {
  if (DEMO) return;
  if (!S.panel.clipboard) return;
  const i = clips.findIndex((c) => c.text === text);
  const pinned = clips[i]?.pinned ?? false;
  if (i >= 0) clips.splice(i, 1);
  clips.unshift({ text, at: new Date(), pinned });
  if (clips.length > MAX_CLIPS) clips.splice(clips.findLastIndex(c => !c.pinned), 1);
  renderClips();
});

function renderClips() {
  const list = $("clipList");
  list.replaceChildren();
  $("clipCount").textContent = clips.length || "";
  if (!clips.length) list.appendChild(emptyRow("Teks yang kamu salin akan muncul di sini."));
  const ordered = [...clips.filter(c => c.pinned), ...clips.filter(c => !c.pinned)];
  ordered.forEach(c => {
    const row = document.createElement("div");
    row.className = "n-item clip-item";
    row.title = c.text.length > 400 ? `${c.text.slice(0, 400)}…` : c.text;
    row.tabIndex = 0;

    const ico = document.createElement("button");
    ico.className = "clip-ico";
    ico.title = c.pinned ? "Lepas sematan" : "Sematkan selama aplikasi berjalan";
    ico.setAttribute("aria-label", ico.title);
    ico.setAttribute("aria-pressed", String(!!c.pinned));
    ico.textContent = c.pinned ? "★" : "☆";
    ico.addEventListener("click", e => {
      e.stopPropagation();
      if (!c.pinned && clips.filter(item => item.pinned).length >= MAX_CLIPS - 1) {
        flashFeed("Lepas satu sematan dulu");
        return;
      }
      c.pinned = !c.pinned;
      renderClips();
    });

    const text = document.createElement("span");
    text.className = "clip-text";
    text.textContent = c.text.replace(/\s+/g, " ").trim();

    const meta = document.createElement("span");
    meta.className = "n-meta";
    meta.textContent = timeAgo(c.at);

    const del = document.createElement("button");
    del.className = "del";
    del.textContent = "✕";
    del.title = "Hapus dari riwayat";
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      clips.splice(clips.indexOf(c), 1);
      renderClips();
    });

    row.append(ico, text, meta, del);
    row.addEventListener("click", async () => {
      if (await invoke("set_clipboard", { text: c.text })) flashFeed("Disalin ✓");
    });
    list.appendChild(row);
  });
  updateFeed();
}

let feedTab = "notif";
let feedMsgTimer = null;
function flashFeed(msg) {
  $("feedMsg").textContent = msg;
  clearTimeout(feedMsgTimer);
  feedMsgTimer = setTimeout(() => ($("feedMsg").textContent = ""), 1400);
}

function setFeedTab(tab) {
  feedTab = tab;
  for (const b of document.querySelectorAll(".feed-tabs button")) b.classList.toggle("on", b.dataset.feed === tab);
  $("notifList").hidden = tab !== "notif";
  $("clipList").hidden = tab !== "clip";
  if (isOpen) applySize();
}

/** Shows the section when it has something, and picks a sensible tab. */
function updateFeed() {
  const clipOn = S.panel.clipboard;
  $("clipTab").hidden = !clipOn;
  if (!clipOn && feedTab === "clip") feedTab = "notif";
  $("feedBox").hidden = notices.length === 0 && (!clipOn || clips.length === 0);
  if (feedTab === "notif" && !notices.length && clipOn && clips.length) feedTab = "clip";
  setFeedTab(feedTab);
}

for (const b of document.querySelectorAll(".feed-tabs button")) {
  b.addEventListener("click", () => setFeedTab(b.dataset.feed));
}

$("feedClear").addEventListener("click", () => {
  if (feedTab === "clip") { clips.length = 0; renderClips(); }
  else { notices.length = 0; renderNotices(); }
});

// ---------- shortcuts ----------
$("scSettings").innerHTML = GEAR_ICON;
$("scSettings").addEventListener("click", () => invoke("open_settings"));

let shortcutsKey = "";
async function loadShortcuts() {
  let list;
  try {
    list = await invoke("get_shortcuts");
  } catch (err) {
    console.warn("shortcuts failed:", err);
    return;
  }
  const key = JSON.stringify(list.map((s) => [s.name, s.path, s.args]));
  if (key === shortcutsKey) return; // unchanged, avoid re-layout
  shortcutsKey = key;

  const box = $("scList");
  box.replaceChildren();
  for (const s of list) {
    const btn = document.createElement("button");
    btn.className = "sc-item";
    btn.title = s.name;
    const ico = document.createElement("span");
    ico.className = "app-ico";
    fillAppIcon(ico, s.icon, s.name);
    const lbl = document.createElement("span");
    lbl.className = "lbl";
    lbl.textContent = s.name;
    btn.append(ico, lbl);
    btn.addEventListener("click", () => invoke("launch", { path: s.path, args: s.args ?? null }));
    box.appendChild(btn);
  }
  if (isOpen) applySize();
}

// ---------- media & volume ----------
const TRACK_PEEK_MS = 4500;
const VOLUME_HUD_MS = 1600;
let mediaThumb = null;
let lastVol = null;      // { v, m } from the previous report
let draggingVol = false;
let volSetAt = 0;        // when we changed the volume ourselves (don't show the HUD for that)
let mediaIdle = null;

const fmtDur = (s) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${pad2(m)}:${pad2(sec)}` : `${m}:${pad2(sec)}`;
};

function setArt(el, thumb) {
  if (thumb) fillAppIcon(el, thumb, "");
  else {
    el.classList.remove("has-img");
    el.innerHTML = MEDIA_ICONS.music; // trusted constant
  }
}

function showVolume(v, muted) {
  $("stSound").innerHTML = volumeIcon(v, muted);
  $("mVol").value = v;
  $("mVol").style.setProperty("--v", `${v}%`);
  $("mVolVal").textContent = muted ? "–" : v;
  $("mMute").innerHTML = volumeIcon(v, muted);
  $("mMute").title = muted ? "Bunyikan" : "Bisukan";
}

function volumeHud(v, muted) {
  if (!S.media.volumeHud || isOpen) return;
  const title = muted ? "Dibisukan" : `Volume ${v}%`;
  if (peeking?.kind === "volume") {
    // Update the HUD in place while keys are held.
    $("peekTitle").textContent = title;
    $("peekBarFill").style.width = `${muted ? 0 : v}%`;
    $("peekIcon").innerHTML = volumeIcon(v, muted);
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => stopPeek(true), VOLUME_HUD_MS);
    return;
  }
  if (peeking) return; // don't interrupt a notification
  enqueuePeek({
    kind: "volume",
    iconHtml: volumeIcon(v, muted), iconClass: "vol",
    app: "Suara", title, progress: muted ? 0 : v,
    duration: VOLUME_HUD_MS,
  });
}

// The Dock shows its own volume HUD by the cursor when it changes the volume.
listen("dock-volume", () => { volSetAt = Date.now(); });

listen("media", ({ payload: m }) => {
  if (!live(m)) return;
  if (m.track_changed) mediaThumb = m.thumb ?? null;
  else if (m.thumb) mediaThumb = m.thumb;

  // Volume changed outside the island (keyboard keys, Windows mixer) → HUD
  if (lastVol && (lastVol.v !== m.volume || lastVol.m !== m.muted) && !draggingVol && Date.now() - volSetAt > 1200) {
    volumeHud(m.volume, m.muted);
  }
  lastVol = { v: m.volume, m: m.muted };
  if (!draggingVol) showVolume(m.volume, m.muted);

  // New track → short peek with the artwork
  if (m.track_changed && m.has_session && m.title && m.playing && S.media.enabled && S.media.peekOnTrack) {
    enqueuePeek({
      kind: "track",
      ...(mediaThumb ? { icon: mediaThumb } : { iconHtml: MEDIA_ICONS.music }),
      app: `Sedang diputar · ${m.app_name}`,
      title: m.title,
      body: m.artist,
      duration: TRACK_PEEK_MS,
    });
  } else if (m.thumb && peeking?.kind === "track") {
    fillAppIcon($("peekIcon"), m.thumb, ""); // artwork arrived after the peek opened
  }

  renderMedia(m);
});

function renderMedia(m) {
  const idle = !m.has_session;
  $("mediaBox").classList.toggle("idle", idle);
  $("mTitle").textContent = idle ? "Tidak ada yang diputar" : m.title || m.app_name;
  $("mSub").textContent = idle ? "" : [m.artist, m.app_name].filter(Boolean).join(" · ");
  setArt($("mArt"), idle ? null : mediaThumb);

  $("mPlay").innerHTML = m.playing ? MEDIA_ICONS.pause : MEDIA_ICONS.play;
  $("mPlay").title = m.playing ? "Jeda" : "Putar";
  $("mPrev").disabled = !m.can_prev;
  $("mNext").disabled = !m.can_next;

  const hasTime = m.duration > 0;
  $("mTimeRow").style.visibility = hasTime ? "visible" : "hidden";
  if (hasTime) {
    $("mPos").textContent = fmtDur(m.position);
    $("mDur").textContent = fmtDur(m.duration);
    $("mProg").style.width = `${Math.min(100, (m.position / m.duration) * 100)}%`;
  }

  if (idle !== mediaIdle) {
    mediaIdle = idle;
    if (isOpen) applySize();
  }
}

$("mPrev").innerHTML = MEDIA_ICONS.prev;
$("mNext").innerHTML = MEDIA_ICONS.next;
$("mPlay").innerHTML = MEDIA_ICONS.play;
setArt($("mArt"), null);
$("mPlay").addEventListener("click", () => {
  // Flip the icon right away; the next report confirms it.
  $("mPlay").innerHTML = $("mPlay").title === "Jeda" ? MEDIA_ICONS.play : MEDIA_ICONS.pause;
  invoke("media_control", { action: "toggle" });
});
$("mPrev").addEventListener("click", () => invoke("media_control", { action: "prev" }));
$("mNext").addEventListener("click", () => invoke("media_control", { action: "next" }));

const volSlider = $("mVol");
let volSendTimer = null;
function sendVolume(v) {
  volSetAt = Date.now();
  clearTimeout(volSendTimer);
  volSendTimer = setTimeout(() => invoke("set_volume", { level: v }), 40); // throttle while dragging
}
volSlider.addEventListener("pointerdown", () => { draggingVol = true; });
volSlider.addEventListener("input", () => {
  const v = Number(volSlider.value);
  showVolume(v, false);
  sendVolume(v);
});
volSlider.addEventListener("change", () => { draggingVol = false; });
window.addEventListener("pointerup", () => { draggingVol = false; });
$("mediaBox").addEventListener("wheel", (e) => {
  // Scroll over the media row to change the volume.
  if (!e.target.closest(".m-vol")) return;
  e.preventDefault();
  const v = Math.max(0, Math.min(100, Number(volSlider.value) + (e.deltaY < 0 ? 2 : -2)));
  showVolume(v, false);
  sendVolume(v);
}, { passive: false });
$("mMute").addEventListener("click", () => {
  volSetAt = Date.now();
  invoke("toggle_mute");
});

// ---------- calendar ----------
const DOW_SUN_FIRST = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const fmtMonth = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" });
let viewMonth = null;

const weekStartDay = () => (S.appearance.weekStart === "sun" ? 0 : 1);
const startOfWeek = (d) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() - weekStartDay() + 7) % 7));

let selectedDay = null; // Date selected in month mode (agenda shows its events)

// --- calendar feeds (.ics): national holidays + the user's own calendars ---
const DAY_MS = 86400000;
const CAL_REFRESH_MS = 6 * 3600 * 1000;
let calEvents = [];
let calTimer = null;
let calKey = "";

function calSources() {
  const list = [];
  if (S.calendar.holidays) list.push({ url: HOLIDAY_ICS, kind: "holiday" });
  const userUrls = DEMO ? "" : S.calendar.icalUrls; // never show personal calendars in demo mode
  for (const url of userUrls.split(/\s*\n\s*/).map((u) => u.trim()).filter(Boolean)) {
    list.push({ url, kind: "user" });
  }
  return list;
}

/** Downloads every feed (via Rust), falling back to the last good copy when offline. */
async function loadCalendars(force = false) {
  clearTimeout(calTimer);
  const sources = calSources();
  const key = JSON.stringify(sources);
  if (!force && key === calKey && calEvents.length) return;
  calKey = key;

  const all = [];
  for (const src of sources) {
    const cacheKey = `ics:${src.url}`;
    let text = null;
    try {
      text = await invoke("fetch_text", { url: src.url });
      localStorage.setItem(cacheKey, text);
    } catch (err) {
      console.warn("calendar fetch failed:", src.url, err);
      text = localStorage.getItem(cacheKey);
    }
    if (text) {
      try { all.push(...parseICS(text, { kind: src.kind })); }
      catch (err) { console.warn("calendar parse failed:", err); }
    }
  }
  if (key !== calKey) return; // settings changed while loading
  calEvents = all;
  renderCalendar();
  renderDayPop();
  if (isOpen) applySize();
  calTimer = setTimeout(() => loadCalendars(true), CAL_REFRESH_MS);
}

const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Map dayKey → events for the days in [from, to). Multi-day events appear on each day. */
function eventsByDay(from, to) {
  const map = new Map();
  for (const e of occurrences(calEvents, from, to)) {
    const last = e.allDay ? new Date(e.end - 1) : e.start; // timed events: start day only
    for (let d = startOfDay(e.start); d <= last && d < to; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      if (d < from) continue;
      const k = dayKey(d);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(e);
    }
  }
  return map;
}

const fmtShort = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short" });

function whenLabel(e, now) {
  const today = startOfDay(now);
  const d = startOfDay(e.start);
  const diff = Math.round((d - today) / DAY_MS);
  const day = diff <= 0 ? "Hari ini" : diff === 1 ? "Besok" : diff < 7 ? new Intl.DateTimeFormat("id-ID", { weekday: "long" }).format(d) : fmtShort.format(d);
  return e.allDay ? day : `${day} ${hhmm(e.start)}`;
}

function agendaRow(e, label) {
  const row = document.createElement("div");
  row.className = "ag" + (e.holiday ? " holiday" : e.source === "holiday" ? " observance" : "");
  const dot = document.createElement("span");
  dot.className = "dot";
  const when = document.createElement("span");
  when.className = "when";
  when.textContent = label;
  const what = document.createElement("span");
  what.className = "what";
  what.textContent = e.summary;
  row.title = `${label} · ${e.summary}`;
  row.append(dot, when, what);
  return row;
}

function renderAgenda(byDay, now) {
  const box = $("agenda");
  box.replaceChildren();
  if (!S.calendar.agenda || !calEvents.length) return;

  if (monthMode) {
    const first = viewMonth ?? new Date(now.getFullYear(), now.getMonth(), 1);
    const inView = (d) => d && d.getFullYear() === first.getFullYear() && d.getMonth() === first.getMonth();
    const isThisMonth = inView(now);

    // Browsing another month with no day picked there: list that month's events.
    if (!inView(selectedDay) && !isThisMonth) {
      const monthEnd = new Date(first.getFullYear(), first.getMonth() + 1, 1);
      const list = occurrences(calEvents, first, monthEnd);
      if (!list.length) {
        const empty = document.createElement("div");
        empty.className = "ag empty";
        empty.textContent = `Tidak ada agenda di ${fmtMonth.format(first)}`;
        box.appendChild(empty);
      }
      for (const e of list.slice(0, 3)) box.appendChild(agendaRow(e, fmtShort.format(e.start)));
      if (list.length > 3) {
        const more = document.createElement("div");
        more.className = "ag empty";
        more.textContent = `+${list.length - 3} lainnya`;
        box.appendChild(more);
      }
      return;
    }

    // Events of the selected day (today by default)
    const day = inView(selectedDay) ? selectedDay : startOfDay(now);
    const list = byDay.get(dayKey(day)) ?? [];
    const label = new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short" }).format(day);
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "ag empty";
      empty.textContent = `${label} · tidak ada agenda`;
      box.appendChild(empty);
    }
    for (const e of list.slice(0, 3)) box.appendChild(agendaRow(e, e.allDay ? label : hhmm(e.start)));
    return;
  }

  // Week mode: the next two things coming up (within 3 weeks)
  const upcoming = occurrences(calEvents, startOfDay(now), new Date(now.getTime() + 21 * DAY_MS))
    .filter((e) => (e.allDay ? e.end > now : e.end > now));
  for (const e of upcoming.slice(0, 2)) box.appendChild(agendaRow(e, whenLabel(e, now)));
}

function renderCalendar() {
  const now = new Date();
  let start, days, refMonth;
  if (monthMode) {
    const first = viewMonth ?? new Date(now.getFullYear(), now.getMonth(), 1);
    start = startOfWeek(first);
    days = 42;
    refMonth = first.getMonth();
    $("calTitle").textContent = fmtMonth.format(first);
  } else {
    start = startOfWeek(now);
    days = 7;
    refMonth = now.getMonth();
    $("calTitle").textContent = fmtMonth.format(now);
  }
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + days);
  const byDay = eventsByDay(start, end);

  const grid = $("calGrid");
  grid.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const d = DOW_SUN_FIRST[(i + weekStartDay()) % 7];
    const el = document.createElement("div");
    el.className = "dow";
    el.textContent = d;
    grid.appendChild(el);
  }
  const selKey = selectedDay ? dayKey(selectedDay) : null;
  for (let i = 0; i < days; i++) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = dayKey(date);
    const evs = byDay.get(key) ?? [];
    const el = document.createElement("div");
    el.className = "d";
    el.dataset.day = date.getTime();
    el.style.setProperty("--row", Math.floor(i / 7));
    if (date.getMonth() !== refMonth) el.classList.add("other");
    if (date.getDay() === 0) el.classList.add("sun");
    if (date.toDateString() === now.toDateString()) el.classList.add("today");
    if (evs.some((e) => e.holiday)) el.classList.add("holiday");
    if (evs.some((e) => !e.holiday)) el.classList.add("has-ev");
    if (monthMode && key === selKey) el.classList.add("selected");
    if (evs.length) el.title = evs.map((e) => (e.allDay ? "" : `${hhmm(e.start)} `) + e.summary).join("\n");
    el.textContent = date.getDate();
    grid.appendChild(el);
  }
  renderAgenda(byDay, now);
}

function shiftMonth(delta) {
  const now = new Date();
  const base = viewMonth ?? new Date(now.getFullYear(), now.getMonth(), 1);
  viewMonth = new Date(base.getFullYear(), base.getMonth() + delta, 1);
  renderCalendar();
}

$("prev").addEventListener("click", () => shiftMonth(-1));
$("next").addEventListener("click", () => shiftMonth(1));
$("toggleMonth").addEventListener("click", () => setMonthMode(!monthMode));
$("calTitle").addEventListener("click", () => {
  if (monthMode) { viewMonth = null; renderCalendar(); }
  else setMonthMode(true);
});
// ---------- day detail card ----------
const PIN_ICON =
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>`;
const fmtLongDate = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
let popDay = null;

/** Plain text from an event description (Google sends HTML in some of them). */
function descText(s) {
  if (!s) return "";
  if (!/[<&]/.test(s)) return s.trim();
  const html = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n");
  const doc = new DOMParser().parseFromString(html, "text/html"); // inert: scripts never run
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

function relDay(day) {
  const diff = Math.round((startOfDay(day) - startOfDay(new Date())) / DAY_MS);
  if (diff === 0) return "Hari ini";
  if (diff === 1) return "Besok";
  if (diff === -1) return "Kemarin";
  return diff > 0 ? `${diff} hari lagi` : `${-diff} hari lalu`;
}

function eventTimeLabel(e, day) {
  if (e.allDay) {
    const days = Math.round((e.end - e.start) / DAY_MS);
    if (days <= 1) return "Seharian";
    const last = new Date(e.end - 1);
    return `${fmtShort.format(e.start)} – ${fmtShort.format(last)} · seharian`;
  }
  const sameDay = e.end - e.start < DAY_MS && e.end.getDate() === e.start.getDate();
  const startStr = startOfDay(e.start).getTime() === startOfDay(day).getTime() ? hhmm(e.start) : `${fmtShort.format(e.start)} ${hhmm(e.start)}`;
  if (e.end <= e.start) return startStr;
  return `${startStr} – ${sameDay ? hhmm(e.end) : `${fmtShort.format(e.end)} ${hhmm(e.end)}`}`;
}

function renderDayPop() {
  const box = $("dayPop");
  box.hidden = !popDay;
  if (!popDay) return;
  const day = popDay;
  $("dpDate").textContent = fmtLongDate.format(day);
  $("dpRel").textContent = relDay(day);

  const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const list = eventsByDay(day, next).get(dayKey(day)) ?? [];
  if (list.length > 1) $("dpRel").textContent += ` · ${list.length} acara`;
  const wrap = $("dpList");
  wrap.replaceChildren();
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "dp-empty";
    empty.textContent = calEvents.length ? "Tidak ada acara di tanggal ini." : "Belum ada kalender yang dimuat.";
    wrap.appendChild(empty);
  }
  for (const e of list) {
    const item = document.createElement("div");
    item.className = "pe" + (e.holiday ? " holiday" : e.source === "holiday" ? " observance" : "");
    const bar = document.createElement("span");
    bar.className = "bar";
    const body = document.createElement("div");
    body.className = "pe-body";

    const title = document.createElement("div");
    title.className = "pe-title";
    title.textContent = e.summary;
    const meta = document.createElement("div");
    meta.className = "pe-meta";
    const kind = e.holiday ? "Libur nasional" : e.source === "holiday" ? "Perayaan" : "Kalenderku";
    meta.textContent = `${eventTimeLabel(e, day)} · ${kind}`;
    body.append(title, meta);

    if (e.location) {
      const loc = document.createElement("div");
      loc.className = "pe-loc";
      loc.innerHTML = PIN_ICON; // trusted constant
      const t = document.createElement("span");
      t.textContent = e.location;
      loc.appendChild(t);
      body.appendChild(loc);
    }
    // The holiday feed's descriptions are just "Hari libur nasional"/"Perayaan…": already shown as the kind.
    const desc = e.source === "holiday" ? "" : descText(e.description);
    if (desc) {
      const d = document.createElement("div");
      d.className = "pe-desc";
      d.textContent = desc;
      d.title = desc.length > 600 ? `${desc.slice(0, 600)}…` : desc;
      body.appendChild(d);
    }
    item.append(bar, body);
    wrap.appendChild(item);
  }

  // That day's prayer times
  const pr = $("dpPrayer");
  pr.replaceChildren();
  if (S.prayer.enabled) {
    const t = prayerTimes(day, LOC, prayerParams(S.prayer));
    for (const [key, label] of [["subuh", "Subuh"], ["dzuhur", "Dzuhur"], ["ashar", "Ashar"], ["maghrib", "Maghrib"], ["isya", "Isya"]]) {
      const s = document.createElement("span");
      const b = document.createElement("b");
      b.textContent = hhmm(t[key]);
      s.append(label, b);
      pr.appendChild(s);
    }
  }
}

function openDayPop(day) { popDay = day; renderDayPop(); }
function closeDayPop() { popDay = null; renderDayPop(); }
$("dpClose").addEventListener("click", () => { closeDayPop(); selectedDay = null; renderCalendar(); });

$("calGrid").addEventListener("click", (e) => {
  const cell = e.target.closest(".d");
  if (!cell) return;
  const day = new Date(Number(cell.dataset.day));
  if (!monthMode) setMonthMode(true); // resets the view to this month
  if (popDay && dayKey(popDay) === dayKey(day)) {
    // Same date clicked again: close the card.
    closeDayPop();
    selectedDay = null;
  } else {
    selectedDay = day;
    openDayPop(day);
  }
  renderCalendar();
  applySize();
});

// ---------- connection & battery ----------
$("stSound").innerHTML = volumeIcon(60, false);
listen("status", ({ payload: st }) => {
  if (!live(st)) return;
  const net = $("stNet");
  const c = st.connection;
  net.className = "st" + (c.kind === "none" || !c.internet ? " off" : "");
  const icon = c.kind === "wifi" ? wifiIcon(c.bars ?? 5) : c.kind === "ethernet" ? ETHERNET_ICON : OFFLINE_ICON;
  const label =
    c.kind === "none" ? "Tidak terhubung" : `${c.name || (c.kind === "wifi" ? "Wi-Fi" : "Ethernet")}${c.internet ? "" : " · tanpa internet"}`;
  net.innerHTML = icon; // trusted constant SVG
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = label;
  net.appendChild(name);
  net.title = c.kind === "wifi" && c.bars != null ? `${label} · sinyal ${c.bars}/5` : label;

  const bat = $("stBat");
  bat.hidden = !st.battery;
  if (st.battery) {
    const b = st.battery;
    bat.className = "st" + (b.charging ? " charging" : b.percent <= 15 ? " low" : "");
    bat.innerHTML = batteryIcon(b.percent, b.charging);
    const pct = document.createElement("span");
    pct.textContent = `${b.percent}%`;
    bat.appendChild(pct);
    bat.title = b.charging ? "Mengisi daya" : b.plugged ? "Tersambung ke listrik" : "Memakai baterai";
  }
});

// ---------- CPU / RAM / DISK / GPU / NW ----------
const cpuHistory = [];
const HISTORY_LEN = 40;
const GB = 1024 ** 3;

function fmtRate(bps) {
  if (bps < 1024) return `${bps} B/s`;
  if (bps < 1024 ** 2) return `${(bps / 1024).toFixed(bps < 10240 ? 1 : 0)} KB/s`;
  return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
}

function setMeter(bar, label, value) {
  if (value == null) {
    $(label).textContent = "–";
    $(bar).style.width = "0%";
    return;
  }
  const v = Math.round(value);
  $(label).textContent = `${v}%`;
  $(bar).style.width = `${v}%`;
}

listen("stats", ({ payload: s }) => {
  const cpu = Math.round(s.cpu);
  const ramPct = Math.round((s.ram_used / s.ram_total) * 100);
  const hot = cpu >= 80;

  $("eCpu").textContent = `${cpu}%`;
  $("bCpu").style.width = `${cpu}%`;
  $("bCpu").classList.toggle("hot", hot);
  $("eRam").textContent = `${ramPct}%`;
  $("bRam").style.width = `${ramPct}%`;
  $("rowRam").title = `RAM ${(s.ram_used / GB).toFixed(1)} / ${(s.ram_total / GB).toFixed(1)} GB`;
  setMeter("bDisk", "eDisk", s.disk);
  setMeter("bGpu", "eGpu", s.gpu);
  $("rowGpu").title = s.gpu == null ? "GPU: penghitung tidak tersedia di driver ini" : "Pemakaian GPU (3D)";
  $("eDown").textContent = fmtRate(s.net_down);
  $("eUp").textContent = fmtRate(s.net_up);

  cpuHistory.push(cpu);
  if (cpuHistory.length > HISTORY_LEN) cpuHistory.shift();
  const step = 100 / (HISTORY_LEN - 1);
  const offset = HISTORY_LEN - cpuHistory.length;
  $("sparkLine").setAttribute(
    "points",
    cpuHistory.map((v, i) => `${((i + offset) * step).toFixed(1)},${(20 - (v / 100) * 19 - 0.5).toFixed(1)}`).join(" "),
  );
});

// ---------- settings: apply live ----------
function applySettings(raw) {
  S = mergeSettings(raw);
  const loc = S.location;
  LOC = { name: loc.name, lat: loc.lat, lon: loc.lon, tz: tzOffsetHours(loc.timezone), tzName: loc.timezone };

  // Theme
  const root = document.documentElement.style;
  const bg = BACKGROUNDS[S.appearance.background] ?? BACKGROUNDS.black;
  root.setProperty("--accent", S.appearance.accent);
  root.setProperty("--bg", bg.bg);
  root.setProperty("--hover", bg.hover);
  root.setProperty("--track", bg.track);
  root.setProperty("--line", bg.line);

  // Sections that can be switched off
  $("prayerBox").hidden = !S.prayer.enabled;
  $("mediaBox").hidden = !S.media.enabled;
  $("rowDisk").hidden = !S.panel.disk;
  $("rowGpu").hidden = !S.panel.gpu;
  $("rowNet").hidden = !S.panel.net;
  $("statusRow").hidden = !S.panel.status;
  if (!S.panel.clipboard) clips.length = 0;
  renderNotices();
  renderClips();

  // Recompute everything that depends on settings
  const now = new Date();
  computePrayers(now);
  lastPeriod = null; // re-pick the time-of-day icon
  renderCalendar();
  weather = null;
  $("eWxLabel").textContent = "Memuat cuaca…";
  loadWeather();
  loadCalendars(); // only re-downloads when the feed list changed
  applySize();
}

listen("calendar-reload", () => loadCalendars(true));

listen("settings-changed", (e) => applySettings(e.payload));
listen("shortcuts-changed", () => { shortcutsKey = ""; loadShortcuts(); });
listen("test-peek", () =>
  DEMO
    ? window.__TAURI__.event.emit("notification", {
        demo: true, id: Date.now(), app_id: "", icon: null, attribution: null,
        app_name: "WhatsApp", title: "Rina", body: "Jadi ketemu jam 7 ya? Aku udah di kafe ☕",
      })
    : enqueuePeek({
    app: "Desk Island",
    title: "Notifikasi uji",
    body: "Beginilah notifikasi akan tampil di island.",
    duration: S.notifications.peekSeconds * 1000,
  }),
);

// ---------- demo data (DESK_ISLAND_DEMO=1 only) ----------
function demoArtwork() {
  const c = document.createElement("canvas");
  c.width = c.height = 96;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 96, 96);
  grad.addColorStop(0, "#ff7a59");
  grad.addColorStop(0.55, "#c2357a");
  grad.addColorStop(1, "#3b2a8f");
  g.fillStyle = grad;
  g.fillRect(0, 0, 96, 96);
  g.fillStyle = "rgba(255,255,255,0.9)";
  g.beginPath();
  g.arc(64, 34, 14, 0, Math.PI * 2); // sun
  g.fill();
  g.fillStyle = "rgba(20,10,40,0.55)";
  g.beginPath();
  g.moveTo(0, 96); g.lineTo(0, 66); g.lineTo(30, 50); g.lineTo(56, 68); g.lineTo(78, 56); g.lineTo(96, 66); g.lineTo(96, 96);
  g.fill();
  return c.toDataURL("image/png");
}

function startDemo() {
  const { emit } = window.__TAURI__.event;
  const thumb = demoArtwork();
  const media = {
    demo: true, has_session: true, app_id: "Spotify.exe", app_name: "Spotify",
    title: "Senja di Ujung Kota", artist: "Nada Fiktif", playing: true,
    position: 84, duration: 213, can_prev: true, can_next: true, volume: 45, muted: false,
    track_key: "demo", track_changed: false, thumb,
  };
  emit("media", media);
  setInterval(() => { media.position = Math.min(media.duration, media.position + 1); media.thumb = null; emit("media", media); }, 1000);
  emit("status", { demo: true, battery: { percent: 76, charging: false, plugged: false }, connection: { kind: "wifi", name: "Rumah", bars: 4, internet: true } });

  const now = Date.now();
  const sampleClips = [
    "Rapat tim dipindah ke Kamis 10.00 — ruang Merapi",
    "https://github.com/idlanyor/desk-island-windows",
    "npm run build",
  ];
  sampleClips.forEach((text, i) => clips.push({ text, at: new Date(now - (i + 1) * 7 * 60000) }));
  renderClips();

  const notifs = [
    { app_name: "Gmail", title: "Tagihan internet Desember", body: "Pembayaran berhasil. Terima kasih telah menggunakan layanan kami." },
    { app_name: "Kalender", title: "Standup harian", body: "Mulai 5 menit lagi · Google Meet" },
    { app_name: "WhatsApp", title: "Rina", body: "Jadi ketemu jam 7 ya? Aku udah di kafe ☕" },
  ];
  notifs.forEach((n, i) =>
    setTimeout(() => emit("notification", { demo: true, id: i, app_id: "", icon: null, attribution: null, ...n }), 800 + i * 9000),
  );
}

// ---------- start ----------
import { initDaily } from "./daily.js";
const daily = initDaily({
  resize: applySize,
  reveal() { if (!isOpen) setOpen(true); },
  hold(busy) {
    dailyBusy = busy;
    clearTimeout(hideTimer);
    if (!busy && !hovering) onHover(false);
  },
  notify(activity) {
    if (!isOpen) enqueuePeek({ ...activity, activity: true, duration: 3200 });
  },
  updatePeek(item) {
    if (!peeking?.transfer) return;
    if (!item) return stopPeek(false);
    $("peekTitle").textContent = item.label;
    $("peekBar").hidden = item.percent == null;
    $("peekBody").textContent = item.percent == null ? item.path.split(/[\\/]/).pop() : "";
    $("peekBarFill").style.width = (item.percent || 0) + "%";
    applySize();
  },
});
applySettings(await invoke("get_settings").catch(() => ({})));
tick();
loadShortcuts();
if (DEMO) startDemo();
