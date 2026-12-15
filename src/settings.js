import { prayerTimes } from "./prayer.js";
import { GEAR_ICON, PRAYER_ICON } from "./icons.js";
import "./windows-theme.js";
import "./windows-tweaks.js";
import { DEFAULTS, METHODS, BACKGROUNDS, ACCENTS, mergeSettings, prayerParams, tzOffsetHours } from "./settings-defaults.js";

const { invoke, convertFileSrc } = window.__TAURI__.core;
const { emit } = window.__TAURI__.event;

const $ = (id) => document.getElementById(id);
const $$ = (sel) => [...document.querySelectorAll(sel)];

let S = mergeSettings(await invoke("get_settings").catch(() => ({})));

// ---------- path helpers ----------
const getPath = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);
function setPath(obj, path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = value;
}

// ---------- saving (debounced, auto) ----------
let saveTimer = null;
let savedTimer = null;
let saving = false; // own changes not written yet: don't adopt older outside ones
function save() {
  clearTimeout(saveTimer);
  saving = true;
  saveTimer = setTimeout(async () => {
    try {
      await invoke("save_settings", { settings: S });
      const el = $("saved");
      el.textContent = "Tersimpan ✓";
      el.classList.add("show");
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => el.classList.remove("show"), 1500);
    } catch (err) {
      $("saved").textContent = "Gagal menyimpan";
      $("saved").classList.add("show");
      console.error(err);
    } finally {
      saving = false;
    }
  }, 250);
}

function change(path, value) {
  if (path === "appearance.accent" || path === "appearance.background") {
    const option = path === "appearance.accent" ? "syncAccent" : "syncTheme";
    S.windows[option] = false;
    document.querySelector('[data-key="windows.' + option + '"]').checked = false;
  }
  setPath(S, path, value);
  refreshDerived();
  save();
}

// The Dock changes its own settings too (right-click menu, hiding the
// taskbar). Adopt those, so a later save here doesn't write old values back.
await window.__TAURI__.event.listen("settings-changed", ({ payload }) => {
  if (saving) return;
  const dock = mergeSettings(payload).dock;
  if (JSON.stringify(dock) === JSON.stringify(S.dock)) return;
  S.dock = dock;
  fillControls();
  refreshDerived();
});
$("dockReset").onclick = () => {
  change("dock", { ...DEFAULTS.dock });
  fillControls();
};

// ---------- navigation ----------
const lineIcon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${paths}"/></svg>`;
const tiles = {
  windows: ["#167cde", lineIcon("M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z")],
  search: ["#148aff", lineIcon("M10 3a7 7 0 1 0 0 14a7 7 0 1 0 0-14M15 15l6 6")],
  umum: ["#8390a4", GEAR_ICON],
  tampilan: ["#8554ef", lineIcon("M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 3v18M15 6v12M18 8v8")],
  dock: ["#148aff", lineIcon("M3 5h18v14H3zM7 15h1m3 0h2m3 0h1")],
  shortcut: ["#ec536f", lineIcon("M12 3l10 6-10 6L2 9zM3 14l9 6 9-6")],
  panel: ["#13b5a0", lineIcon("M3 4h18v16H3zM10 4v16M11 12h9")],
  notif: ["#f24a43", lineIcon("M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20q2 2 4 0")],
  lokasi: ["#249edf", lineIcon("M7 18h10a4 4 0 0 0 0-8A6 6 0 0 0 5.5 10 4 4 0 0 0 7 18z")],
  sholat: ["#24b764", PRAYER_ICON],
  kalender: ["#f0892a", lineIcon("M3 6h18v15H3zM3 10h18M8 3v5m8-5v5M8 14h1m5 0h1m-7 3h1")],
  tentang: ["#6075ce", lineIcon("M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 11v6m0-10v.5")],
};
function tile(key) {
  const el = document.createElement("span");
  el.className = "tile";
  el.style.setProperty("--tile", tiles[key][0]);
  el.innerHTML = tiles[key][1];
  return el;
}
const tabs = $$(".tab");
const panelFor = tab => document.querySelector(`[data-panel="${tab.dataset.tab}"]`);
const query = $("filter");
function filterTabs() {
  const term = query.value.trim().toLowerCase();
  for (const tab of tabs) tab.hidden = !panelFor(tab).textContent.toLowerCase().includes(term);
  $("noMatch").hidden = tabs.some(tab => !tab.hidden);
}
query.oninput = filterTabs;
query.onkeydown = e => {
  if (e.key === "Enter") tabs.find(tab => !tab.hidden)?.click();
};
document.addEventListener("keydown", e => {
  if (e.ctrlKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    query.select();
    query.focus();
  }
});
$("editApps").onclick = () => document.querySelector('[data-tab="shortcut"]').click();
for (const tab of $$(".tab")) {
  tab.prepend(tile(tab.dataset.tab));
  tab.setAttribute("aria-pressed", tab.classList.contains("active"));
  tab.addEventListener("click", () => {
    const term = query.value.trim().toLowerCase();
    query.value = "";
    filterTabs();
    tabs.forEach(t => {
      t.classList.toggle("active", t === tab);
      t.setAttribute("aria-pressed", t === tab);
    });
    $$("section").forEach((s) => s.classList.toggle("active", s.dataset.panel === tab.dataset.tab));
    document.querySelector("main").scrollTop = 0;
    if (tab.dataset.tab === "dock") previewDock();
    if (term) {
      const row = [...panelFor(tab).querySelectorAll(".row")].find(r => r.textContent.toLowerCase().includes(term));
      row?.scrollIntoView({ block: "center" });
      row?.animate({ backgroundColor: ["#419aff45", "transparent"] }, 1400);
    }
  });
}

// ---------- generic bindings (data-key) ----------
const methodSelect = $("methodSelect");
for (const [key, m] of Object.entries(METHODS)) {
  const o = document.createElement("option");
  o.value = key;
  o.textContent = m.label;
  methodSelect.appendChild(o);
}

function showRangeValue(input) {
  input.style.setProperty("--progress", 100 * (input.value - input.min) / (input.max - input.min) + "%");
  const out = input.parentElement.querySelector("output");
  if (out) out.textContent = `${input.value}${out.dataset.unit ?? ""}`;
}

function fillControls() {
  for (const el of $$("[data-key]")) {
    const v = getPath(S, el.dataset.key);
    if (el.classList.contains("seg")) {
      for (const b of el.querySelectorAll("button")) b.classList.toggle("on", b.value === String(v));
    } else if (el.type === "checkbox") {
      el.checked = !!v;
    } else {
      el.value = v;
      if (el.type === "range") showRangeValue(el);
    }
  }
}

for (const el of $$("[data-key]")) {
  const key = el.dataset.key;
  if (el.classList.contains("seg")) {
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      el.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      change(key, b.value);
    });
  } else if (el.type === "checkbox") {
    el.addEventListener("change", () => change(key, el.checked));
  } else {
    const numeric = el.type === "range" || el.type === "number" || el.dataset.type === "number";
    const evt = el.tagName === "SELECT" || el.type === "color" ? "change" : "input";
    el.addEventListener(evt, () => {
      if (el.type === "range") showRangeValue(el);
      const val = numeric ? Number(el.value) : el.value;
      if (numeric && !Number.isFinite(val)) return;
      change(key, val);
    });
  }
}

// ---------- derived UI (depends on several settings) ----------
function previewClock() {
  const { clock24, showSeconds } = S.appearance;
  const now = new Date();
  document.querySelector("#miniIsland time").textContent = now.toLocaleTimeString("en-US", {
    hour12: !clock24, hour: "2-digit", minute: "2-digit", second: showSeconds ? "2-digit" : undefined,
  });
}
setInterval(previewClock, 1000);

// A small copy of the Dock with the current settings: running dots on the
// first apps, separator, Downloads stack and Recycle Bin when enabled, an
// example badge, and the same fisheye magnification under the pointer.
const MINI_STACK = '<svg viewBox="0 0 48 48"><path d="M5 14a4 4 0 0 1 4-4h10l4 4h16a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z" fill="#4aa8ff"/><path d="M5 19h38v17a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z" fill="#6cbcff"/><path d="M24 22v11m-5-5 5 5 5-5" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const MINI_TRASH = '<svg viewBox="0 0 48 48"><path d="M10.5 13h27l-2.5 28.6a3 3 0 0 1-3 2.7H16a3 3 0 0 1-3-2.7z" fill="#e9ecf1" stroke="#8f97a4" stroke-width=".8"/><path d="M18 17.5l.9 22.5M24 17.5V40M30 17.5l-.9 22.5" stroke="#9ea5b1" stroke-width="1.7" stroke-linecap="round"/><rect x="8.5" y="8.8" width="31" height="4.6" rx="2.3" fill="#eceef2" stroke="#8f97a4" stroke-width=".8"/></svg>';

function previewDock() {
  const d = S.dock;
  const box = $("miniDock");
  box.replaceChildren();
  box.hidden = !d.enabled;
  box.parentElement.dataset.align = d.align;
  const k = .63; // the preview is drawn at 63 %
  box.style.cssText = `--icon:${d.size * k}px; --gap:${d.gap * k}px; border-radius:${d.radius * k}px;
    margin-bottom:${d.offset * k}px; background-color:${d.color}${Math.round(d.opacity * 2.55).toString(16).padStart(2, "0")}`;
  const slot = (child, { running = false, badge = 0 } = {}) => {
    const el = document.createElement("span");
    el.className = "slot" + (running ? " running" : "");
    el.append(child);
    if (badge) {
      const b = document.createElement("i");
      b.textContent = badge;
      el.append(b);
    }
    box.append(el);
  };
  const art = svg => {
    const el = document.createElement("span");
    el.className = "art";
    el.innerHTML = svg;
    return el;
  };
  const apps = shortcuts.filter(a => a.path).slice(0, 5);
  if (d.search || !apps.length) slot(tile("search"));
  apps.forEach((app, i) => {
    let icon;
    if (app.icon) {
      icon = new Image();
      icon.src = app.icon;
      icon.alt = "";
    } else {
      icon = document.createElement("span");
      icon.className = "tile initial";
      icon.textContent = Array.from(app.name || app.path)[0].toUpperCase();
    }
    slot(icon, { running: i < 2, badge: d.badges && i === 1 ? 2 : 0 });
  });
  if (d.downloads || d.trash) box.append(document.createElement("hr"));
  if (d.downloads) slot(art(MINI_STACK));
  if (d.trash) slot(art(MINI_TRASH));
}

// Fisheye in the preview, same falloff as the Dock (3 slots each side).
$("miniDock").addEventListener("pointermove", e => {
  const zoom = S.dock.zoom / 100 - 1;
  for (const el of $("miniDock").querySelectorAll(".slot")) {
    const r = el.getBoundingClientRect();
    const d = Math.abs(e.clientX - (r.left + r.width / 2)) / (r.width * 3);
    const scale = 1 + zoom * (d < 1 ? (1 + Math.cos(Math.PI * d)) / 2 : 0);
    el.style.setProperty("--s", scale);
  }
});
$("miniDock").addEventListener("pointerleave", () => {
  for (const el of $("miniDock").querySelectorAll(".slot")) el.style.removeProperty("--s");
});

function refreshDerived() {
  $("dockHideDelay").hidden = !S.dock.autoHide;
  $("dockBlur").hidden = S.dock.autoHide;
  $("previewOptions").hidden = S.dock.hover !== "preview";
  previewClock();
  $("miniIsland").style.background = BACKGROUNDS[S.appearance.background]?.bg ?? "#000";
  if (document.querySelector('[data-panel="dock"]').classList.contains("active")) previewDock();
  document.documentElement.style.setProperty("--accent", S.appearance.accent);
  $("customAngles").hidden = S.prayer.method !== "custom";
  $("adzanRow").hidden = S.prayer.sound !== "adzan";

  // Location
  $("locName").textContent = S.location.name;
  $("locDetail").textContent = `${S.location.region ? S.location.region + " · " : ""}${S.location.lat.toFixed(4)}, ${S.location.lon.toFixed(4)}`;
  const tz = tzOffsetHours(S.location.timezone);
  $("locTz").textContent = `${S.location.timezone} (UTC${tz >= 0 ? "+" : ""}${tz})`;
  $("prevLoc").textContent = S.location.name;

  // Prayer preview
  const t = prayerTimes(new Date(), { lat: S.location.lat, lon: S.location.lon, tz }, prayerParams(S.prayer));
  const names = [["imsak", "Imsak", 1], ["subuh", "Subuh"], ["terbit", "Terbit", 1], ["dzuhur", "Dzuhur"], ["ashar", "Ashar"], ["maghrib", "Maghrib"], ["isya", "Isya"]];
  const box = $("prayerPreview");
  box.replaceChildren();
  for (const [k, label, minor] of names) {
    const cell = document.createElement("div");
    if (minor) cell.className = "minor";
    const n = document.createElement("div");
    n.className = "n";
    n.textContent = label;
    const v = document.createElement("div");
    v.className = "t";
    v.textContent = t[k].toTimeString().slice(0, 5);
    cell.append(n, v);
    box.appendChild(cell);
  }

  // Appearance pickers
  for (const sw of $$(".swatch")) sw.classList.toggle("on", sw.dataset.color.toLowerCase() === S.appearance.accent.toLowerCase());
  for (const c of $$(".bg-card")) c.classList.toggle("on", c.dataset.bg === S.appearance.background);
}

// ---------- appearance pickers ----------
for (const color of ACCENTS) {
  const b = document.createElement("button");
  b.className = "swatch";
  b.style.background = color;
  b.dataset.color = color;
  b.title = color;
  b.addEventListener("click", () => {
    change("appearance.accent", color);
    fillControls();
  });
  $("accentSwatches").appendChild(b);
}

for (const [key, bg] of Object.entries(BACKGROUNDS)) {
  const card = document.createElement("button");
  card.className = "bg-card";
  card.dataset.bg = key;
  const mini = document.createElement("div");
  mini.className = "mini";
  mini.style.background = bg.bg;
  mini.append(document.createElement("i"), document.createElement("i"));
  card.append(mini, bg.label);
  card.addEventListener("click", () => change("appearance.background", key));
  $("bgGrid").appendChild(card);
}

$("previewTheme").addEventListener("click", () => emit("test-peek"));
$("calReload").addEventListener("click", async () => {
  await save(); // make sure new URLs are stored first
  setTimeout(() => emit("calendar-reload"), 400);
  $("calReload").textContent = "Dimuat ulang ✓";
  setTimeout(() => ($("calReload").textContent = "Muat ulang"), 1500);
});
$("testPeek").addEventListener("click", () => emit("test-peek"));

// ---------- autostart ----------
const autostart = $("autostart");
autostart.checked = await invoke("plugin:autostart|is_enabled").catch(() => false);
autostart.addEventListener("change", async () => {
  try {
    await invoke(autostart.checked ? "plugin:autostart|enable" : "plugin:autostart|disable");
  } catch (err) {
    console.error(err);
    autostart.checked = !autostart.checked;
  }
});

// ---------- city search (Open-Meteo geocoding) ----------
let searchTimer = null;
let searchReq = 0;
$("citySearch").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (q.length < 2) { $("cityResults").replaceChildren(); return; }
  searchTimer = setTimeout(() => searchCity(q), 350);
});

async function searchCity(q) {
  const req = ++searchReq;
  const box = $("cityResults");
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=id&format=json`;
    const res = await fetch(url);
    const j = await res.json();
    if (req !== searchReq) return;
    box.replaceChildren();
    if (!j.results?.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "Kota tidak ditemukan.";
      box.appendChild(empty);
      return;
    }
    for (const r of j.results) {
      const region = [r.admin1, r.country].filter(Boolean).join(", ");
      const b = document.createElement("button");
      const name = document.createElement("span");
      name.textContent = r.name;
      const sub = document.createElement("small");
      sub.textContent = region;
      b.append(name, sub);
      b.addEventListener("click", () => {
        S.location = { name: r.name, region, lat: r.latitude, lon: r.longitude, timezone: r.timezone || "Asia/Jakarta" };
        $("citySearch").value = "";
        box.replaceChildren();
        refreshDerived();
        save();
      });
      box.appendChild(b);
    }
  } catch (err) {
    if (req !== searchReq) return;
    box.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Tidak bisa mencari kota (cek koneksi internet).";
    box.appendChild(empty);
  }
}

// ---------- adzan & sound test ----------
async function checkAdzan() {
  const path = await invoke("adzan_path").catch(() => null);
  $("adzanStatus").textContent = path
    ? "adzan.mp3 ditemukan ✓"
    : "Belum ada. Taruh file bernama adzan.mp3 di folder pengaturan (sementara memakai bunyi singkat).";
  return path;
}
window.addEventListener("focus", checkAdzan);
$("openFolder").addEventListener("click", () => invoke("open_config_dir"));
$("openFolder2").addEventListener("click", () => invoke("open_config_dir"));

let testAudio = null;
let audioCtx = null;
function ding() {
  audioCtx ??= new AudioContext();
  const t0 = audioCtx.currentTime;
  const peak = Math.max(0.3 * (S.prayer.volume / 100), 0.0011);
  for (const [freq, at] of [[880, 0], [1320, 0.18]]) {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + at);
    gain.gain.linearRampToValueAtTime(peak, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + at + 0.9);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 1);
  }
}
function stopTest() {
  testAudio?.pause();
  testAudio = null;
}
$("testSound").addEventListener("click", async () => {
  stopTest();
  if (S.prayer.sound === "none") return;
  const path = S.prayer.sound === "adzan" ? await checkAdzan() : null;
  if (!path) return ding();
  testAudio = new Audio(convertFileSrc(path));
  testAudio.volume = S.prayer.volume / 100;
  testAudio.play().catch(ding);
});
$("stopSound").addEventListener("click", stopTest);

// ---------- reset ----------
let resetArmed = false;
$("resetAll").addEventListener("click", (e) => {
  if (!resetArmed) {
    resetArmed = true;
    e.target.textContent = "Yakin? Klik lagi";
    setTimeout(() => { resetArmed = false; e.target.textContent = "Reset"; }, 3000);
    return;
  }
  resetArmed = false;
  e.target.textContent = "Reset";
  S = structuredClone(DEFAULTS);
  fillControls();
  refreshDerived();
  save();
});

// ---------- shortcut editor ----------
let shortcuts = (await invoke("get_shortcuts").catch(() => [])).map((s) => ({ ...s }));
let scTimer = null;

function saveShortcuts({ refreshIcons = false } = {}) {
  clearTimeout(scTimer);
  scTimer = setTimeout(async () => {
    const list = shortcuts
      .filter((s) => s.path.trim())
      .map(({ name, path, args }) => ({ name: name.trim() || path, path: path.trim(), ...(args ? { args } : {}) }));
    await invoke("save_shortcuts", { list });
    $("saved").textContent = "Tersimpan ✓";
    $("saved").classList.add("show");
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => $("saved").classList.remove("show"), 1500);
    if (refreshIcons) {
      const fresh = await invoke("get_shortcuts");
      const icons = new Map(fresh.map((s) => [s.path, s.icon]));
      shortcuts.forEach((s, i) => {
        s.icon = icons.get(s.path.trim()) ?? null;
        setRowIcon(i);
      });
    }
  }, 300);
}

function setRowIcon(i) {
  const row = $("scEditor").children[i];
  const ico = row?.querySelector(".ico");
  if (!ico) return;
  const s = shortcuts[i];
  ico.replaceChildren();
  ico.classList.toggle("img", !!s.icon);
  if (s.icon) {
    const img = document.createElement("img");
    img.src = s.icon;
    ico.appendChild(img);
  } else {
    ico.textContent = (s.name || "?").trim().charAt(0).toUpperCase();
  }
}

function renderShortcuts() {
  const box = $("scEditor");
  box.replaceChildren();
  if (!shortcuts.length) {
    const e = document.createElement("div");
    e.className = "sc-empty";
    e.textContent = "Belum ada shortcut.";
    box.appendChild(e);
    return;
  }
  shortcuts.forEach((s, i) => {
    const row = document.createElement("div");
    row.className = "sc-row";

    const ico = document.createElement("div");
    ico.className = "ico";

    const name = document.createElement("input");
    name.value = s.name;
    name.placeholder = "Nama";
    name.addEventListener("input", () => { s.name = name.value; if (!s.icon) setRowIcon(i); saveShortcuts(); });

    const pathBox = document.createElement("div");
    pathBox.className = "path";
    const path = document.createElement("input");
    path.value = s.path;
    path.placeholder = "C:\\...\\app.exe, shortcut .lnk, folder, atau URL";
    path.addEventListener("input", () => { s.path = path.value; saveShortcuts(); });
    path.addEventListener("change", () => saveShortcuts({ refreshIcons: true }));
    const browse = iconBtn("📁", "Pilih file", async () => {
      const picked = await invoke("plugin:dialog|open", {
        options: {
          title: "Pilih aplikasi",
          multiple: false,
          directory: false,
          filters: [
            { name: "Aplikasi & shortcut", extensions: ["exe", "lnk", "url", "bat", "cmd"] },
            { name: "Semua file", extensions: ["*"] },
          ],
        },
      }).catch(() => null);
      if (!picked) return;
      s.path = picked;
      path.value = picked;
      if (!s.name.trim() || s.name === "App baru") {
        s.name = picked.split(/[\\/]/).pop().replace(/\.(exe|lnk|url|bat|cmd)$/i, "");
        name.value = s.name;
      }
      saveShortcuts({ refreshIcons: true });
    });
    pathBox.append(path, browse);

    const actions = document.createElement("div");
    actions.className = "sc-actions";
    const up = iconBtn("↑", "Naikkan", () => move(i, -1));
    const down = iconBtn("↓", "Turunkan", () => move(i, 1));
    up.disabled = i === 0;
    down.disabled = i === shortcuts.length - 1;
    const del = iconBtn("✕", "Hapus", () => {
      shortcuts.splice(i, 1);
      renderShortcuts();
      saveShortcuts();
    });
    del.classList.add("del");
    actions.append(up, down, del);

    row.append(ico, name, pathBox, actions);
    box.appendChild(row);
    setRowIcon(i);
  });
}

function iconBtn(text, title, onClick) {
  const b = document.createElement("button");
  b.className = "icon-btn";
  b.textContent = text;
  b.title = title;
  b.addEventListener("click", onClick);
  return b;
}

function move(i, delta) {
  const j = i + delta;
  [shortcuts[i], shortcuts[j]] = [shortcuts[j], shortcuts[i]];
  renderShortcuts();
  saveShortcuts();
}

$("scAdd").addEventListener("click", () => {
  shortcuts.push({ name: "App baru", path: "", icon: null });
  renderShortcuts();
  const rows = $("scEditor").children;
  rows[rows.length - 1].querySelector("input").select();
});

// ---------- start ----------
fillControls();
refreshDerived();
renderShortcuts();
checkAdzan();
