const { core: { invoke }, event: { listen } } = window.__TAURI__;
const bar = document.querySelector("nav");
const tip = document.querySelector("#tip");
const clock = document.querySelector("#cornerClock");
const dateFormat = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "short" });
const pad = value => String(value).padStart(2, "0");
let clock24, showSeconds, clockTimer;

function tickClock() {
  clearTimeout(clockTimer);
  if (clock.hidden) return;
  const now = new Date();
  const h = now.getHours(), m = now.getMinutes(), s = now.getSeconds();
  clock.querySelector("#clockTime").textContent = pad(clock24 ? h : h % 12 || 12) + ":" + pad(m);
  clock.querySelector("#clockExtra").textContent = (showSeconds ? ":" + pad(s) : "") +
    (clock24 ? "" : h < 12 ? " AM" : " PM");
  clock.querySelector("#clockDate").textContent = dateFormat.format(now);
  const rotate = (id, angle) => clock.querySelector(id).setAttribute("transform", "rotate(" + angle + " 22 22)");
  rotate("#hourHand", (h % 12) * 30 + m / 2);
  rotate("#minuteHand", m * 6);
  rotate("#secondHand", s * 6);
  clock.querySelector("#secondHand").style.display = showSeconds ? "" : "none";
  clockTimer = setTimeout(tickClock, (showSeconds ? 1000 : (60 - s) * 1000) - now.getMilliseconds());
}

function readOptions(saved) {
  const { dock, appearance, windows } = mergeSettings(saved);
  ({ clock24, showSeconds } = appearance);
  tickClock();
  return { ...dock, hideFullscreen: windows.hideFullscreen };
}
const search = '<svg viewBox="0 0 48 48" fill="none" stroke="white" stroke-width="4"><circle cx="21" cy="21" r="11"/><path d="M29 29L38 38" stroke-linecap="round"/></svg>';
import { dockItems, key } from "./dock-items.js";
import { updateBackdrop } from "./backdrop.js";
import "./windows-theme.js";
import { mergeSettings } from "./settings-defaults.js";
import { clearPreview, leavePreview, preview, resumePreview } from "./preview.js";
import { layoutControls, controlsOpen, closeControls } from "./controls.js";
document.querySelector("#controlsToggle").addEventListener("click", reset);
let items = [], pins = [], running = [], page = 0, options, errorTimer;
let polling = false, menuOpen = false;
let hovered = null;
const icons = new Map();

function reset() {
  clearPreview();
  clearTimeout(errorTimer);
  tip.hidden = true;
}

function label(button, text) {
  const rect = button.getBoundingClientRect();
  tip.textContent = text;
  tip.hidden = false;
  const margin = tip.offsetWidth / 2 + 6;
  tip.style.left = Math.max(margin, Math.min(innerWidth - margin, rect.left + rect.width / 2)) + "px";
}

function highlight(button) {
  if (controlsOpen()) return;
  if (resumePreview(button)) return;
  reset();
  if (options.hover === "off") return;
  if (options.hover === "preview" && button.dataset.target) {
    preview(button, options, message => label(button, message || button.ariaLabel));
  } else label(button, button.ariaLabel);
}

// Both WebView pointer events and the native hit-test watcher can report
// the same entry. Only change the tile and preview timer once per crossing.
function pointAt(button) {
  if (button === hovered) return;
  hovered?.classList.remove("over");
  hovered = button;
  if (button) {
    button.classList.add("over");
    highlight(button);
  }
}

function add(name, action, kind, artwork) {
  const button = document.createElement("button");
  button.ariaLabel = name;
  if (kind === "more") {
    button.className = kind;
    button.textContent = artwork;
  } else {
    const tile = document.createElement("span");
    tile.className = "tile " + kind;
    if (kind === "app" && artwork) {
      const image = new Image();
      image.alt = "";
      image.draggable = false;
      image.src = artwork;
      tile.append(image);
    } else if (kind === "app") {
      tile.classList.add("letter");
      tile.textContent = Array.from(name)[0].toUpperCase();
    } else {
      tile.innerHTML = artwork; // static SVG only
    }
    button.append(tile);
  }
  button.onpointerenter = () => pointAt(button);
  button.onfocus = () => { if (button.matches(":focus-visible")) highlight(button); };
  button.onblur = () => { if (tip.hidden === false) reset(); };
  button.onclick = async event => {
    reset();
    if (options.bounce && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      button.animate({ translate: ["0", "0 -9px", "0"] }, 300);
    }
    try {
      if (await action(event) === false) throw new Error(name);
    } catch {
      label(button, "Gagal membuka " + name);
      errorTimer = setTimeout(reset, 2200);
    }
  };
  bar.append(button);
  return button;
}

function updateMarker(button, item) {
  button.classList.toggle("running", item.count > 0);
  button.classList.toggle("focused", item.focused);
}

function launch(item) {
  return invoke("launch", { path: item.path, args: item.args ?? null });
}

async function activate(button, item, event) {
  if (event.shiftKey || item.args || !/\.exe$/i.test(item.target)) return launch(item);
  const result = await invoke("dock_activate", { target: item.target });
  if (result === "launch") return item.temporary ? poll() : launch(item);
  if (result === "choose" && button.isConnected) {
    reset();
    preview(button, { ...options, previewDelay: 0 }, () => label(button, item.name));
  }
  return result !== "unavailable";
}

function render() {
  if (!options) return;
  pointAt(null);
  reset();
  bar.replaceChildren();
  const { enabled, hideTaskbar, autoHide, offset, size, gap, align, radius, opacity, color } = options;
  const pitch = size + gap;
  clock.hidden = !enabled || !options.clock;
  clock.style.setProperty("--clock-bottom", offset + (size + 24 - 54) / 2 + "px");
  tickClock();
  const bounds = { width: 0, center: 0, clockWidth: clock.offsetWidth, controlsWidth: layoutControls(options), height: size + 24,
    offset, hideTaskbar, autoHide, hideDelay: options.hideDelay, blur: options.blur,
    hideFullscreen: options.hideFullscreen };
  if (!enabled || autoHide || !options.blur) updateBackdrop(null);
  if (!enabled) return invoke("dock_layout", { bounds });
  bar.style.setProperty("--zoom", options.zoom / 100);
  document.body.style.setProperty("--radius", radius + "px");
  for (const [name, value] of Object.entries({ size, pitch, offset })) {
    bar.style.setProperty("--" + name, value + "px");
  }
  bar.style.backgroundColor = color + Math.round(opacity * 2.55).toString(16).padStart(2, "0");
  tip.style.bottom = Math.ceil(offset + size * options.zoom / 100 + 22) + "px";
  const searchVisible = options.search || !items.length;
  const left = clock.hidden ? 12 : 12 + bounds.clockWidth + 16;
  const right = bounds.controlsWidth ? bounds.controlsWidth + 28 : 12;
  const room = innerWidth - left - right - pitch * Number(searchVisible) - 22;
  const paging = items.length * pitch > room;
  const count = Math.max(1, Math.floor((room - (paging ? 48 : 0)) / pitch));
  const pages = Math.max(1, Math.ceil(items.length / count));
  page = Math.min(page, pages - 1);
  function turn(delta) {
    page = (page + delta + pages) % pages;
    return render();
  }
  if (searchVisible) add("Cari aplikasi", () => invoke("dock_search"), "search", search);
  if (paging) add("Sebelumnya", () => turn(-1), "more", "‹");
  const start = page * count;
  for (let i = start; i < Math.min(items.length, start + count); i++) {
    const item = items[i];
    const button = add(item.name || item.path || "App", e => activate(button, item, e), "app", item.icon);
    button.dataset.path = item.path;
    button.dataset.target = item.target;
    button.dataset.index = i;
    button.onauxclick = e => { if (e.button === 1) launch(item); };
    updateMarker(button, item);
  }
  if (paging) add("Berikutnya", () => turn(1), "more", "›");
  bounds.width = bar.offsetWidth;
  const position = align === "left" ? left : align === "right" ? innerWidth - right - bounds.width
    : (innerWidth - bounds.width) / 2;
  bar.style.left = Math.max(left, Math.min(position, innerWidth - right - bounds.width)) + "px";
  bounds.center = bar.getBoundingClientRect().left + bounds.width / 2;
  return invoke("dock_layout", { bounds });
}

async function refresh() {
  pins = await invoke("get_shortcuts").catch(() => []);
  return rebuild();
}

function rebuild() {
  items = dockItems(pins, running, items, options.running);
  for (const item of items) if (item.temporary) item.icon = icons.get(key(item.path));
  return render();
}

async function poll() {
  if (polling || !options?.enabled) return;
  polling = true;
  try {
    const [apps, strip] = await invoke("dock_running");
    running = apps;
    updateBackdrop(options.enabled && options.blur && !options.autoHide ? strip : null);
    const next = dockItems(pins, running, items, options.running);
    const missing = next.filter(s => s.temporary && !icons.has(key(s.path)));
    if (missing.length) {
      const images = await invoke("search_icons", { targets: missing.map(s => s.path) });
      missing.forEach((item, i) => icons.set(key(item.path), images[i]));
    }
    const changed = next.length !== items.length || next.some((s, i) => s.path !== items[i].path)
      || items.some(s => s.temporary && s.icon !== icons.get(key(s.path)));
    // Avoid moving a click target while the pointer is on the Dock or preview.
    if (changed && !menuOpen && !bar.matches(":hover") && document.querySelector("#previews").hidden) {
      return await rebuild();
    }
    const status = new Map(next.map(s => [s.path, s]));
    for (const button of bar.querySelectorAll("[data-path]")) {
      updateMarker(button, status.get(button.dataset.path) || { count: 0, focused: false });
    }
  } catch (error) {
    console.warn("Dock window refresh failed", error);
  } finally {
    polling = false;
  }
}

bar.onpointerleave = event => {
  pointAt(null);
  if (!event.relatedTarget?.closest?.("#previews")) leavePreview(reset);
};
bar.onpointerover = event => {
  if (!event.target.closest("button")) {
    pointAt(null);
    reset();
  }
};
window.onresize = render;
window.oncontextmenu = async event => {
  event.preventDefault();
  if (event.target.closest("#previews, #controlsPanel, #controlsToggle")) return;
  reset();
  const button = event.target.closest("button");
  const path = button?.dataset.path;
  const entries = [];
  if (path) {
    entries.push({ text: "Buka " + button.ariaLabel.replaceAll("&", "&&"), action: () => button.click() });
    const item = items[Number(button.dataset.index)];
    entries.push({ text: "Buka baru", action: () => launch(item) });
    if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) {
      entries.push({ text: "Buka lokasi file", action: () => invoke("search_open", { target: path, reveal: true }) });
    }
    entries.push({ item: "Separator" });
  }
  const hide = options.hideTaskbar;
  entries.push(
    { text: "Cari aplikasi", action: () => invoke("dock_search") },
    { text: "Pengaturan Desk Island…", action: () => invoke("open_settings") },
    { text: "Task Manager", action: () => invoke("launch", { path: "taskmgr.exe", args: null }) },
    { item: "Separator" },
    { text: hide ? "Tampilkan taskbar Windows" : "Sembunyikan taskbar Windows",
      action: () => invoke("hide_taskbar", { hide: !hide }) }
  );
  const menu = await window.__TAURI__.menu.Menu.new({ items: entries });
  menuOpen = true;
  try {
    await menu.popup();
  } finally {
    menuOpen = false;
    await menu.close();
  }
};
await listen("shortcuts-changed", refresh);
await listen("dock-pointer-in", ({ payload: [x, y] }) => {
  const target = document.elementFromPoint(x, y);
  if (target?.closest("#previews")) return;
  pointAt(target?.closest("nav button") ?? null);
});
await listen("dock-pointer-out", () => {
  pointAt(null);
  leavePreview(reset);
});
await listen("dock-visible", ({ payload }) => {
  bar.classList.toggle("away", !payload);
  if (!payload) { closeControls(); pointAt(null); reset(); }
});
await listen("settings-changed", ({ payload }) => {
  const next = readOptions(payload);
  if (JSON.stringify(options) === JSON.stringify(next)) return;
  const load = !options?.enabled && next.enabled;
  options = next;
  if (load) bar.classList.toggle("away", options.autoHide);
  return load ? refresh() : rebuild();
});
options = readOptions(await invoke("get_settings"));
bar.classList.toggle("away", options.autoHide);
if (options.enabled) await refresh();
else await render();
poll();
setInterval(poll, 1000);
