import { calculate } from "./calc.js";
import { mergeSettings, BACKGROUNDS } from "./settings-defaults.js";
import { GEAR_ICON } from "./icons.js";
import "./windows-theme.js";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const win = window.__TAURI__.window.getCurrentWindow();
const LogicalSize = window.__TAURI__.dpi?.LogicalSize ?? window.__TAURI__.window.LogicalSize;

const $ = (id) => document.getElementById(id);
const input = $("q");
const results = $("results");

// ---------- theme (follows the island's settings) ----------
function applyTheme(raw) {
  const S = mergeSettings(raw);
  const root = document.documentElement.style;
  root.setProperty("--accent", S.appearance.accent);
  const bg = BACKGROUNDS[S.appearance.background] ?? BACKGROUNDS.black;
  // A slightly lifted version of the island background, nearly opaque.
  root.setProperty("--panel", `color-mix(in srgb, ${bg.bg} 82%, #2c2c2e)`);
}
applyTheme(await invoke("get_settings").catch(() => ({})));
listen("settings-changed", (e) => applyTheme(e.payload));

// ---------- icons ----------
const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICON = {
  folder: svg(`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`),
  file: svg(`<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>`),
  app: svg(`<rect x="4" y="4" width="16" height="16" rx="4"/>`),
  web: svg(`<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>`),
  globe: svg(`<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>`),
  youtube: svg(`<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="m10 9 5 3-5 3z" fill="currentColor"/>`),
  lock: svg(`<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`),
  cmd: svg(`<path d="m9 18 6-6-6-6"/>`),
  gear: GEAR_ICON,
};

// ---------- quick commands ----------
const COMMANDS = [
  { title: "Pengaturan Desk Island", keys: "pengaturan settings desk island setelan", icon: "gear", run: () => invoke("open_settings") },
  { title: "Kunci layar", keys: "kunci lock layar screen", icon: "lock", path: "rundll32.exe", args: "user32.dll,LockWorkStation" },
  { title: "Pengaturan Wi-Fi", keys: "wifi wi-fi jaringan network internet", icon: "gear", path: "ms-settings:network-wifi" },
  { title: "Pengaturan Bluetooth", keys: "bluetooth perangkat device", icon: "gear", path: "ms-settings:bluetooth" },
  { title: "Pengaturan Suara", keys: "suara sound audio speaker volume mikrofon", icon: "gear", path: "ms-settings:sound" },
  { title: "Pengaturan Layar", keys: "layar display tampilan resolusi kecerahan brightness monitor", icon: "gear", path: "ms-settings:display" },
  { title: "Windows Update", keys: "update pembaruan windows", icon: "gear", path: "ms-settings:windowsupdate" },
  { title: "Aplikasi terpasang", keys: "aplikasi apps uninstall hapus program terpasang", icon: "gear", path: "ms-settings:appsfeatures" },
  { title: "Penyimpanan", keys: "penyimpanan storage disk ruang", icon: "gear", path: "ms-settings:storagesense" },
  { title: "Personalisasi / wallpaper", keys: "wallpaper latar personalisasi tema theme", icon: "gear", path: "ms-settings:personalization" },
  { title: "Recycle Bin", keys: "recycle bin tempat sampah trash", icon: "cmd", path: "shell:RecycleBinFolder" },
  { title: "Task Manager", keys: "task manager tugas proses", icon: "cmd", path: "taskmgr.exe" },
  { title: "Control Panel", keys: "control panel kontrol", icon: "cmd", path: "control.exe" },
  { title: "Folder Downloads", keys: "downloads unduhan", icon: "folder", path: "shell:Downloads" },
];

function matchCommands(words) {
  if (!words.length || words.join("").length < 2) return [];
  return COMMANDS.filter((c) => {
    const hay = `${c.title} ${c.keys}`.toLowerCase().split(/[\s/-]+/);
    return words.every((w) => hay.some((h) => h.startsWith(w)));
  }).slice(0, 3);
}

// ---------- web ----------
const looksLikeUrl = (q) => /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(q) && !/\s/.test(q);

function webItems(q) {
  const items = [];
  if (looksLikeUrl(q)) {
    const url = /^https?:\/\//i.test(q) ? q : `https://${q}`;
    items.push({ kind: "web", icon: "globe", title: `Buka ${q}`, subtitle: url, path: url });
  }
  items.push({ kind: "web", icon: "web", title: `Cari "${q}" di Google`, subtitle: "google.com", path: `https://www.google.com/search?q=${encodeURIComponent(q)}` });
  items.push({ kind: "web", icon: "youtube", title: `Cari "${q}" di YouTube`, subtitle: "youtube.com", path: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` });
  return items;
}

// ---------- state ----------
let items = [];
let sel = 0;
let reqId = 0;
let renderedQuery = null;

/** Builds the result list for a query. Sections: calc, apps, commands, files, web. */
async function run(q) {
  const id = ++reqId;
  const query = q.trim();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const res = await invoke("search_query", { query }).catch(() => ({ apps: [], files: [], files_ready: true }));
  if (id !== reqId) return; // a newer query is already running

  const sections = [];
  const calc = query ? calculate(query) : null;
  if (calc) sections.push(["Kalkulator", [{ kind: "calc", title: `= ${calc.text}`, subtitle: `${calc.expr} · Enter untuk menyalin`, value: calc.text }]]);

  const apps = res.apps.map((h) => ({ ...h }));
  if (apps.length) sections.push([query ? "Aplikasi" : "Sering dibuka", apps]);

  const cmds = matchCommands(words).map((c) => ({ kind: "cmd", icon: c.icon, title: c.title, subtitle: "Perintah cepat", cmd: c }));
  if (cmds.length) sections.push(["Perintah", cmds]);

  const files = res.files.map((h) => ({ ...h }));
  if (files.length) sections.push(["File & folder", files]);
  else if (query && !res.files_ready) sections.push(["File & folder", [{ kind: "info", title: "Sedang mengindeks file…", subtitle: "Coba lagi sebentar lagi" }]]);

  if (query) sections.push(["Web", webItems(query)]);

  render(sections, words);
  renderedQuery = query;
  return true;
}

function highlight(el, text, words) {
  const lc = text.toLowerCase();
  const w = words.find((x) => lc.includes(x));
  if (!w) { el.textContent = text; return; }
  const i = lc.indexOf(w);
  const mark = document.createElement("mark");
  mark.textContent = text.slice(i, i + w.length);
  el.append(text.slice(0, i), mark, text.slice(i + w.length));
}

function render(sections, words) {
  results.replaceChildren();
  items = [];
  sel = 0;

  if (!sections.length) {
    const e = document.createElement("div");
    e.className = "empty";
    e.textContent = "Ketik untuk mencari app, file, hitungan (12*3), konversi (5 km ke mil), atau web.";
    results.appendChild(e);
  }

  const iconTargets = [];
  for (const [label, list] of sections) {
    const h = document.createElement("div");
    h.className = "sec";
    h.textContent = label;
    results.appendChild(h);

    for (const it of list) {
      const idx = items.length;
      items.push(it);
      const row = document.createElement("div");
      row.className = "item" + (it.kind === "calc" ? " calc-big" : "");
      row.dataset.idx = idx;

      const ico = document.createElement("div");
      ico.className = "ico";
      if (it.kind === "calc") { ico.classList.add("calc"); ico.textContent = "="; }
      else if (it.kind === "app" || it.kind === "file" || it.kind === "folder") {
        ico.classList.add("sym");
        ico.innerHTML = ICON[it.kind === "folder" ? "folder" : it.kind === "file" ? "file" : "app"]; // placeholder until the real icon loads
        iconTargets.push([it.target, ico]);
      } else {
        ico.classList.add("sym");
        ico.innerHTML = ICON[it.icon ?? "cmd"];
      }

      const txt = document.createElement("div");
      txt.className = "txt";
      const title = document.createElement("div");
      title.className = "title";
      if (it.kind === "app" || it.kind === "file" || it.kind === "folder") highlight(title, it.title, words);
      else title.textContent = it.title;
      const sub = document.createElement("div");
      sub.className = "sub";
      sub.textContent = it.subtitle ?? "";
      txt.append(title, sub);

      const hint = document.createElement("div");
      hint.className = "hint";
      hint.textContent = it.kind === "calc" ? "Salin ↵" : it.kind === "info" ? "" : "Buka ↵";

      row.append(ico, txt, hint);
      row.addEventListener("mousemove", () => select(idx, false));
      row.addEventListener("click", (e) => activate(idx, e.ctrlKey));
      results.appendChild(row);
    }
  }
  select(0, false);
  fit();
  loadIcons(iconTargets);
}

async function loadIcons(pairs) {
  if (!pairs.length) return;
  const myReq = reqId;
  const icons = await invoke("search_icons", { targets: pairs.map(([t]) => t) }).catch(() => []);
  if (myReq !== reqId) return;
  pairs.forEach(([, el], i) => {
    if (!icons[i]) return;
    const img = document.createElement("img");
    img.src = icons[i];
    img.alt = "";
    el.classList.remove("sym");
    el.replaceChildren(img);
  });
}

function select(i, scroll = true) {
  if (!items.length) return;
  sel = (i + items.length) % items.length;
  for (const row of results.querySelectorAll(".item")) row.classList.toggle("sel", Number(row.dataset.idx) === sel);
  if (scroll) results.querySelector(`.item[data-idx="${sel}"]`)?.scrollIntoView({ block: "nearest" });
}

async function activate(i, ctrl) {
  const it = items[i];
  if (!it) return;
  switch (it.kind) {
    case "app":
    case "file":
    case "folder":
      await invoke("search_open", { target: it.target, reveal: ctrl && it.kind !== "app" });
      return; // Rust hides the window after a successful launch
    case "calc": {
      await invoke("set_clipboard", { text: it.value });
      const row = results.querySelector(`.item[data-idx="${i}"] .sub`);
      if (row) { row.textContent = "Disalin ke clipboard ✓"; row.classList.add("toast"); }
      setTimeout(hide, 600);
      return;
    }
    case "web":
      await invoke("launch", { path: it.path, args: null });
      break;
    case "cmd":
      if (it.cmd.run) await it.cmd.run();
      else await invoke("launch", { path: it.cmd.path, args: it.cmd.args ?? null });
      break;
    default:
      return;
  }
  hide();
}

function hide() {
  invoke("hide_search");
}

/** Resizes the (transparent) window to the card so clicks outside it reach the desktop. */
let lastH = 0;
function fit() {
  requestAnimationFrame(() => {
    const h = Math.ceil(document.body.scrollHeight);
    if (h !== lastH && LogicalSize) {
      lastH = h;
      win.setSize(new LogicalSize(680, h)).catch(() => {});
    }
  });
}

// ---------- input & keys ----------
let typeTimer = null;
input.addEventListener("input", () => {
  reqId++;
  clearTimeout(typeTimer);
  typeTimer = setTimeout(() => run(input.value), 35);
});

document.addEventListener("keydown", async (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); select(sel + 1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); select(sel - 1); }
  else if (e.key === "Enter") {
    e.preventDefault();
    clearTimeout(typeTimer);
    if (renderedQuery !== input.value.trim() && !(await run(input.value))) return;
    activate(sel, e.ctrlKey);
  }
  else if (e.key === "Escape") { e.preventDefault(); if (input.value) { input.value = ""; run(""); } else hide(); }
});

// Every time Alt+Space opens the launcher: fresh, focused input.
listen("search-open", () => {
  input.value = "";
  const card = $("card");
  card.style.animation = "none";
  void card.offsetWidth; // restart the appear animation
  card.style.animation = "";
  input.focus();
  run("");
});

input.focus();
run("");
