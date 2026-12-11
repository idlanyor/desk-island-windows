import { prayerTimes } from "./prayer.js";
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
function save() {
  clearTimeout(saveTimer);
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
    }
  }, 250);
}

function change(path, value) {
  setPath(S, path, value);
  refreshDerived();
  save();
}

// ---------- tabs ----------
for (const tab of $$(".tab")) {
  tab.addEventListener("click", () => {
    $$(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    $$("section").forEach((s) => s.classList.toggle("active", s.dataset.panel === tab.dataset.tab));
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
function refreshDerived() {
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
