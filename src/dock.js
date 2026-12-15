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
const trash = '<svg viewBox="0 0 48 48"><defs><linearGradient id="binGlass" x1="0" x2="1"><stop offset="0" stop-color="#cfd4dc"/><stop offset=".45" stop-color="#f6f7f9"/><stop offset="1" stop-color="#bcc2cc"/></linearGradient></defs><path d="M10.5 13h27l-2.5 28.6a3 3 0 0 1-3 2.7H16a3 3 0 0 1-3-2.7z" fill="url(#binGlass)" fill-opacity=".93" stroke="#8f97a4" stroke-width=".8"/><path d="M18 17.5l.9 22.5M24 17.5V40M30 17.5l-.9 22.5" stroke="#9ea5b1" stroke-width="1.7" stroke-linecap="round"/><rect x="8.5" y="8.8" width="31" height="4.6" rx="2.3" fill="#eceef2" stroke="#8f97a4" stroke-width=".8"/></svg>';
const trashFull = trash.replace('<path d="M18 17.5',
  '<path d="M15.5 25c2.5-4.5 7-3.5 8.5-1.5 2-2.5 6.5-2.5 8.5.5 2 3.5 1 8-1.5 10.5-3.5 3-10 3-13.5 0-2.5-2.5-3.5-6.5-2-9.5z" fill="#fbfbfd" stroke="#b3bac6" stroke-width=".8"/><path d="M18 17.5');
import { dockItems, key, metrics } from "./dock-items.js";
import { updateBackdrop } from "./backdrop.js";
import { updateInk } from "./corner-ink.js";
import "./windows-theme.js";
import { mergeSettings } from "./settings-defaults.js";
import { clearPreview, leavePreview, preview, resumePreview } from "./preview.js";
import { layoutControls } from "./controls.js";
import { showMenu, closeMenu, menuShown } from "./menu.js";
document.querySelector("#controlsToggle").addEventListener("click", reset);
let items = [], pins = [], running = [], page = 0, options, errorTimer;
let polling = false, menuOpen = false;
let hovered = null, tipOwner = null;
let fresh = new Set();        // paths just added by a drop: they pop in
let badges = new Map();       // dock path -> pending notification count
let stack = { folder: null, files: [] };
let dragging = null, suppressClick = false;
let binFull = false;
const icons = new Map();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

// ---- macOS-style magnification -------------------------------------------
// Each icon scales with a cosine falloff of its distance to the pointer,
// measured from where it is drawn now. Slots widen with their icons and the
// bar grows from its alignment point (both sides when centred), so icons
// flow under a moving pointer instead of the whole bar sliding sideways.
const RANGE = 3;  // falloff radius, in icon slots
const geom = { size: 48, pitch: 54, pad: 3, left: 0, width: 0, slots: [], gapAt: null, tail: 0, lifted: null };
let pointerX = null, frame = 0, lastTime = 0, engagedAt = 0;
const falloff = d => d < 1 ? (1 + Math.cos(Math.PI * d)) / 2 : 0;
const view = () => ({ ...options, size: geom.size });

function measure() {
  let x = geom.left + geom.pad;
  geom.slots = [...bar.children].map(el => {
    const mag = el.tagName === "BUTTON" && !el.classList.contains("more");
    const w = el.tagName === "HR" ? geom.sep : mag ? geom.pitch : el.offsetWidth;
    // x/cw: drawn centre and width. g: gap opened before the slot.
    // lift: how far the slot of an icon being dragged has collapsed.
    const slot = { el, tile: el.querySelector(".tile"), mag, w, x: x + w / 2, cw: w, k: 1, g: 0, lift: 0 };
    x += w;
    return slot;
  });
  Object.assign(geom, { gapAt: null, tail: 0, lifted: null });
}

function kick() {
  if (!frame) {
    lastTime = 0;
    frame = requestAnimationFrame(step);
  }
}

function step(now) {
  frame = 0;
  const dt = lastTime ? Math.min(64, now - lastTime) : 16;
  lastTime = now;
  const engaged = pointerX != null;
  // Snappy while following the pointer, softer when it enters or leaves.
  const tau = engaged && now - engagedAt > 140 ? 26 : 85;
  const ease = reduceMotion.matches ? 1 : 1 - Math.exp(-dt / tau);
  const zoom = (options?.zoom ?? 100) / 100 - 1;
  const reach = RANGE * geom.pitch;
  let moving = false, open = false, total = 2 * geom.pad;
  const approach = (value, target) => {
    const next = value + (target - value) * ease;
    if (Math.abs(target - next) < 0.002 * Math.max(1, Math.abs(target))) return target;
    moving = true;
    return next;
  };
  geom.slots.forEach((s, i) => {
    const target = !engaged || !s.mag ? 1 : 1 + zoom * falloff(Math.abs(pointerX - s.x) / reach);
    s.k = approach(s.k, target);
    s.g = approach(s.g, i === geom.gapAt ? geom.pitch : 0);
    s.lift = approach(s.lift, s === geom.lifted ? 1 : 0);
    s.cw = (s.mag ? s.w * s.k : s.w) * (1 - s.lift);
    total += s.cw + s.g;
    if (s.g || s.lift) open = true;
    s.el.style.marginLeft = s.g ? s.g + "px" : "";
    if (s.mag || s.lift) {
      s.el.style.width = s.cw + "px";
      if (s.tile) s.tile.style.transform = s.k === 1 ? "" : "scale(" + s.k + ")";
    }
  });
  const last = geom.slots.at(-1);
  geom.tail = approach(geom.tail, geom.gapAt === geom.slots.length ? geom.pitch : 0);
  if (last) last.el.style.marginRight = geom.tail ? geom.tail + "px" : "";
  total += geom.tail;
  if (geom.tail) open = true;
  const align = options?.align;
  let left = align === "left" ? geom.left
    : align === "right" ? geom.left + geom.width - total
    : geom.left + (geom.width - total) / 2;
  left = Math.max(4, Math.min(left, innerWidth - total - 4));
  bar.style.left = left + "px";
  // Where each slot is drawn now: the next frame measures distances from here.
  let x = left + geom.pad;
  for (const s of geom.slots) {
    x += s.g;
    s.x = x + s.cw / 2;
    x += s.cw;
  }
  if (!moving && !engaged && !open) {
    for (const s of geom.slots) if (s.el.style.width) s.el.style.width = "";
  }
  placeTip();
  clipBackdrop();
  if (moving) frame = requestAnimationFrame(step);
}

function aim(x) {
  if (x != null && pointerX == null) engagedAt = performance.now();
  pointerX = x;
  kick();
}

// The slot drawn under x (a button), or null over a separator or the edge.
const buttonAt = x => geom.slots.find(s => s.el.tagName === "BUTTON"
  && Math.abs(x - s.x) <= (s.cw + s.g) / 2)?.el ?? null;

// The magnified icons rise above the bar. Track the pointer over the whole
// area they cover, not just the bar, or the top of a big icon would count as
// "outside" and the Dock would flicker between big and small.
function zoneHas(x, y) {
  const r = bar.getBoundingClientRect();
  const peak = geom.size * Math.max(1, (options?.zoom ?? 100) / 100) + (r.height - geom.size) / 2;
  return x >= r.left && x <= r.right && y <= r.bottom && y >= r.bottom - Math.max(r.height, peak) - 6;
}

let inZone = false;
function track(x, y, target) {
  if (dragging || !options?.enabled) return;
  if (zoneHas(x, y) && !menuShown()
    && !target?.closest?.("#previews, #stackPopup, #cornerClock, #controlsToggle, .mac-menu")) {
    inZone = true;
    aim(x);
    const button = buttonAt(x);
    if (!button && hovered) reset();
    pointAt(button);
    return;
  }
  if (!inZone) return;
  inZone = false;
  aim(null);
  pointAt(null);
  if (!target?.closest?.("#previews")) leavePreview(reset);
}

// The wallpaper blur is a full-width strip; show it only through the bar.
// The clock and Control Center have no container and sit on the wallpaper.
function clipBackdrop() {
  const layer = document.querySelector("#backdrop");
  const top = innerHeight - layer.offsetHeight;
  const radius = options?.radius ?? 18;
  const shapes = [bar]
    .map(el => {
      const { left: x, top: t, width: w, height: h } = el.getBoundingClientRect();
      const y = t - top, r = Math.min(radius, w / 2, h / 2);
      return `M${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h - r}` +
        `A${r},${r} 0 0 1 ${x + w - r},${y + h}H${x + r}A${r},${r} 0 0 1 ${x},${y + h - r}` +
        `V${y + r}A${r},${r} 0 0 1 ${x + r},${y}Z`;
    });
  layer.style.clipPath = shapes.length ? `path("${shapes.join("")}")` : "";
}

function reset() {
  clearPreview();
  clearTimeout(errorTimer);
  tip.hidden = true;
  tipOwner = null;
}

function placeTip() {
  if (!tipOwner || tip.hidden) return;
  const rect = (tipOwner.querySelector(".tile") || tipOwner).getBoundingClientRect();
  const margin = tip.offsetWidth / 2 + 6;
  tip.style.left = Math.max(margin, Math.min(innerWidth - margin, rect.left + rect.width / 2)) + "px";
  tip.style.bottom = Math.ceil(innerHeight - rect.top + 8) + "px";
}

function label(button, text) {
  tip.textContent = text;
  tip.hidden = false;
  tipOwner = button;
  placeTip();
}

function bounce(button) {
  if (!options.bounce || reduceMotion.matches || !button?.isConnected) return;
  const height = Math.round(geom.size * 0.45);
  button.animate([
    { translate: "0 0", easing: "cubic-bezier(.25,.6,.45,1)" },
    { translate: "0 -" + height + "px", easing: "cubic-bezier(.55,0,.75,.4)" },
    { translate: "0 0" },
  ], { duration: 560, iterations: 3 });
}

function highlight(button) {
  if (resumePreview(button)) return;
  reset();
  if (options.hover === "off") return;
  if (options.hover === "preview" && button.dataset.target) {
    preview(button, view(), message => label(button, message || button.ariaLabel));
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
  button.onfocus = () => { if (button.matches(":focus-visible")) highlight(button); };
  button.onblur = () => { if (tip.hidden === false) reset(); };
  button.onclick = async event => {
    if (suppressClick) return (suppressClick = false);
    reset();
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

// Like macOS, only a launch bounces; switching to an open window does not.
function launch(item, button) {
  bounce(button);
  return invoke("launch", { path: item.path, args: item.args ?? null });
}

async function activate(button, item, event) {
  if (event.shiftKey || item.args || !/\.exe$/i.test(item.target)) return launch(item, button);
  const result = await invoke("dock_activate", { target: item.target });
  if (result === "launch") return item.temporary ? poll() : launch(item, button);
  if (result === "choose" && button.isConnected) {
    reset();
    preview(button, { ...view(), previewDelay: 0 }, () => label(button, item.name));
  }
  return result !== "unavailable";
}

function render() {
  if (!options) return;
  pointAt(null);
  reset();
  bar.replaceChildren();
  const { enabled, hideTaskbar, autoHide, offset, gap, align, radius, opacity, color } = options;
  clock.hidden = !enabled || !options.clock;
  tickClock();
  const controlsWidth = layoutControls(options);
  const bounds = { width: 0, center: 0, clockWidth: clock.offsetWidth, controlsWidth, height: 0,
    offset, hideTaskbar, autoHide, hideDelay: options.hideDelay, blur: options.blur,
    hideFullscreen: options.hideFullscreen, spread: 0 };
  const { tl, tr, bl, br } = options.corners;
  invoke("hot_corners", { actions: [tl, tr, bl, br] });
  if (!enabled || autoHide || !options.blur) updateBackdrop(null);
  if (!enabled) return invoke("dock_layout", { bounds });

  // macOS shrinks the icons to fit before anything else; page only past 32 px.
  const searchVisible = options.search || !items.length;
  const trashVisible = options.trash, stackVisible = options.downloads;
  const mixed = items.some(s => s.temporary) && items.some(s => !s.temporary);
  const sep = gap + 7, pad = 3;
  const left = clock.hidden ? 12 : 12 + bounds.clockWidth + 16;
  const right = controlsWidth ? controlsWidth + 28 : 12;
  const room = innerWidth - left - right - 2 * pad - sep * (Number(mixed) + Number(trashVisible || stackVisible));
  const extras = Number(searchVisible) + Number(trashVisible) + Number(stackVisible);
  const slots = items.length + extras;
  let size = options.size;
  if (slots * (size + gap) > room) size = Math.max(32, Math.floor(room / slots) - gap);
  const pitch = size + gap;
  const { lift, bar: height } = metrics(size);
  Object.assign(geom, { size, pitch, pad, sep });
  if (size !== options.size) layoutControls({ ...options, size });
  bounds.height = height;
  clock.style.setProperty("--clock-bottom", offset + "px");
  clock.style.setProperty("--clock-height", height + "px");

  const paging = slots * pitch > room;
  const count = Math.max(1, Math.floor((room - extras * pitch - (paging ? 48 : 0)) / pitch));
  const pages = Math.max(1, Math.ceil(items.length / count));
  page = Math.min(page, pages - 1);
  function turn(delta) {
    page = (page + delta + pages) % pages;
    return render();
  }
  document.body.style.setProperty("--radius", radius + "px");
  for (const [name, value] of Object.entries({ size, pitch, offset, gap, lift, pad, bar: height })) {
    bar.style.setProperty("--" + name, value + "px");
  }
  bar.style.backgroundColor = color + Math.round(opacity * 2.55).toString(16).padStart(2, "0");

  if (searchVisible) add("Cari aplikasi", () => invoke("dock_search"), "search", search);
  if (paging) add("Sebelumnya", () => turn(-1), "more", "‹");
  const start = page * count;
  for (let i = start; i < Math.min(items.length, start + count); i++) {
    const item = items[i];
    if (item.temporary && i > start && !items[i - 1].temporary) bar.append(document.createElement("hr"));
    const name = item.name || item.path || "App";
    const button = item.folder && !item.temporary
      ? add(name, () => toggleStack(button, item.path, name), "app", item.icon)
      : add(name, e => activate(button, item, e), "app", item.icon);
    if (item.folder) button.dataset.stack = "";
    button.dataset.path = item.path;
    button.dataset.target = item.target;
    button.dataset.index = i;
    if (item.temporary) button.dataset.temporary = "";
    button.onauxclick = e => { if (e.button === 1) launch(item, button); };
    button.onpointerdown = e => grab(e, button, item);
    updateMarker(button, item);
    paintBadge(button);
    if (fresh.has(key(item.path)) && !reduceMotion.matches) {
      button.querySelector(".tile").animate(
        [{ opacity: 0, scale: ".3" }, { opacity: 1, scale: "1.08" }, { scale: "1" }], 320);
    }
  }
  fresh.clear();
  if (paging) add("Berikutnya", () => turn(1), "more", "›");
  if ((trashVisible || stackVisible) && bar.children.length) bar.append(document.createElement("hr"));
  if (stackVisible) {
    const button = add("Downloads", () => toggleStack(button), "stack", "");
    button.dataset.stack = "";
    paintStack(button);
  }
  if (trashVisible) {
    add("Recycle Bin", () => invoke("launch", { path: "shell:RecycleBinFolder", args: null }), "trash",
      binFull ? trashFull : trash);
  }

  bounds.width = geom.width = bar.offsetWidth;
  const position = align === "left" ? left : align === "right" ? innerWidth - right - bounds.width
    : (innerWidth - bounds.width) / 2;
  geom.left = Math.max(left, Math.min(position, innerWidth - right - bounds.width));
  bar.style.left = geom.left + "px";
  measure();
  clipBackdrop();
  updateInk(options.cornerText);
  if (pointerX != null) kick();
  bounds.center = geom.left + bounds.width / 2;
  bounds.spread = Math.ceil((options.zoom / 100 - 1) * RANGE * pitch) + 4;
  bounds.magnified = Math.ceil(lift + size * Math.max(1, options.zoom / 100));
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
    if (changed && !menuOpen && !dragging && !shown && !bar.matches(":hover")
      && document.querySelector("#previews").hidden) {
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

// ---- Editing the Dock by dragging ------------------------------------------
const entry = ({ name, path, args }) => ({ name, path, ...(args ? { args } : {}) });
const isApp = path => /\.(exe|lnk|url|appref-ms)$/i.test(path);
function nameOf(path) {
  const base = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
  return isApp(path) ? base.replace(/\.[^.]+$/, "") : base;
}

// Where a drop at screen x lands among the pinned icons: before the first
// pinned icon whose centre is right of x (stable while a gap is open), as
// the DOM slot that gets the gap and the index in the shortcut list.
function insertion(x) {
  const pinned = geom.slots.map((s, i) => ({ s, i }))
    .filter(({ s }) => s.el.dataset.index != null && !("temporary" in s.el.dataset));
  if (!pinned.length) {
    const after = geom.slots.findIndex(s => !s.el.querySelector(".tile.search") && !s.el.classList.contains("more"));
    return { slot: after < 0 ? geom.slots.length : after, index: page ? pins.length : 0 };
  }
  const next = pinned.find(({ s }) => x < s.x);
  if (next) return { slot: next.i, index: Number(next.s.el.dataset.index) };
  const last = pinned.at(-1);
  return { slot: last.i + 1, index: Number(last.s.el.dataset.index) + 1 };
}

// The Recycle Bin, if it is drawn under x.
const binAt = x => geom.slots.find(s => s.tile?.classList.contains("trash")
  && Math.abs(x - s.x) <= s.cw / 2)?.el ?? null;

async function loadBin() {
  if (!options?.enabled || !options.trash) return;
  const full = await invoke("recycle_bin_count").catch(() => 0) > 0;
  if (full === binFull) return;
  binFull = full;
  const tile = bar.querySelector(".tile.trash");
  if (tile) tile.innerHTML = full ? trashFull : trash;
}

// The app icon right under x, for dropping documents onto it.
const iconAt = x => geom.slots.find(s => s.el.dataset.path && Math.abs(x - s.x) < s.cw * 0.3);

async function savePins(list) {
  try {
    await invoke("save_shortcuts", { list }); // emits shortcuts-changed, which re-renders
  } catch (error) {
    console.warn("Saving the Dock failed", error);
    await refresh();
  }
}

// Insert at `index`. Like the Windows taskbar, a dropped shortcut is copied
// (`copy`), so the Dock keeps working if the original is deleted; an app that
// is already pinned moves to `index` instead of appearing twice.
async function pin(entries, index, { copy = false } = {}) {
  const list = pins.map(entry);
  const ids = pins.map(p => key(p.target || p.path));
  const moving = new Set(), added = [];
  for (const e of entries) {
    let path = e.path, target = e.path;
    if (copy && /\.(lnk|url)$/i.test(path)) {
      const made = await invoke("dock_pin_link", { path }).catch(() => null);
      if (made) {
        path = made.path;
        target = made.target || made.path;
      }
    }
    const existing = ids.findIndex((id, i) => id === key(target) || key(list[i].path) === key(e.path));
    if (existing >= 0) {
      if (path !== e.path) invoke("dock_unpin_link", { path }); // the copy isn't needed
      moving.add(existing);
      fresh.add(key(list[existing].path));
    } else {
      added.push({ name: e.name, path });
      fresh.add(key(path));
    }
  }
  let at = index;
  const moved = [...moving].sort((a, b) => b - a).map(i => {
    if (i < at) at--;
    return list.splice(i, 1)[0];
  }).reverse();
  list.splice(at, 0, ...moved, ...added);
  return savePins(list);
}

// Remove from the Dock; a pinned copy of a shortcut goes with it.
async function unpin(index) {
  const list = pins.map(entry);
  const [gone] = list.splice(index, 1);
  await savePins(list);
  if (gone) invoke("dock_unpin_link", { path: gone.path });
}

// Files dragged in from Explorer or the desktop. Apps open a gap and are
// pinned where they drop; documents dropped onto an app open with it.
let dropPaths = [], dropOn = null;
function markDrop(button) {
  if (dropOn === button) return;
  dropOn?.classList.remove("drop-target");
  dropOn = button;
  button?.classList.add("drop-target");
}
function endDrop() {
  dropPaths = [];
  markDrop(null);
  geom.gapAt = null;
  aim(null);
  reset();
}
window.__TAURI__.webview.getCurrentWebview().onDragDropEvent(({ payload }) => {
  if (!options?.enabled || dragging) return;
  if (payload.type === "leave") return endDrop();
  if (payload.type === "enter") dropPaths = payload.paths ?? [];
  const x = payload.position.x / devicePixelRatio;
  const bin = binAt(x);
  const documents = dropPaths.length > 0 && !dropPaths.some(isApp);
  const target = documents && !bin ? iconAt(x) : null;
  if (payload.type === "drop") {
    const paths = payload.paths?.length ? payload.paths : dropPaths;
    const at = insertion(x);
    endDrop();
    if (bin) return invoke("recycle", { paths }).then(loadBin);
    if (target) {
      const item = items[Number(target.el.dataset.index)];
      bounce(target.el);
      return invoke("launch", { path: item.path, args: paths.map(p => '"' + p + '"').join(" ") });
    }
    if (paths.length) pin(paths.map(path => ({ name: nameOf(path), path })), at.index, { copy: true });
    return;
  }
  markDrop(bin ?? target?.el ?? null);
  if (bin) label(bin, "Pindahkan ke Recycle Bin");
  else if (target) label(target.el, "Buka dengan " + target.el.ariaLabel);
  else if (tipOwner) reset();
  geom.gapAt = bin || target ? null : insertion(x).slot;
  aim(x);
});

// Icons already in the Dock: drag sideways to reorder, drag a pinned icon up
// out of the Dock to remove it, drag a running app in among the pins to keep it.
function grab(e, button, item) {
  if (e.button !== 0 || !e.isPrimary) return;
  const start = { x: e.clientX, y: e.clientY };
  const move = ev => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6) return;
      begin(ev, button, item);
    }
    drag(ev);
  };
  const up = ev => {
    button.removeEventListener("pointermove", move);
    button.removeEventListener("pointerup", up);
    button.removeEventListener("pointercancel", up);
    if (dragging) release(ev.type === "pointercancel");
  };
  button.setPointerCapture(e.pointerId);
  button.addEventListener("pointermove", move);
  button.addEventListener("pointerup", up);
  button.addEventListener("pointercancel", up);
}

function begin(ev, button, item) {
  pointAt(null);
  reset();
  closeStack();
  invoke("dock_hold", { hold: true });
  const tile = button.querySelector(".tile");
  const r = tile.getBoundingClientRect();
  const ghost = document.createElement("div");
  ghost.id = "ghost";
  const copy = tile.cloneNode(true);
  copy.style.transform = "";
  ghost.append(copy);
  ghost.style.setProperty("--size", r.width + "px");
  document.body.append(ghost);
  dragging = { button, item, ghost, dx: ev.clientX - r.left, dy: ev.clientY - r.top,
    pinned: !item.temporary, removing: false, at: null };
  geom.lifted = geom.slots.find(s => s.el === button) ?? null;
  button.classList.add("lifted");
}

function drag(ev) {
  const d = dragging;
  d.ghost.style.left = ev.clientX - d.dx + "px";
  d.ghost.style.top = ev.clientY - d.dy + "px";
  const near = ev.clientY >= bar.getBoundingClientRect().top - geom.size * 0.9;
  const bin = near ? binAt(ev.clientX) : null;
  markDrop(d.pinned ? bin : null);
  d.removing = d.pinned && (!near || !!bin);
  d.ghost.classList.toggle("removing", d.removing);
  if (d.removing) label(d.ghost, "Hapus dari Dock");
  else if (tipOwner) reset();
  d.at = near && !bin ? insertion(ev.clientX) : null;
  geom.gapAt = d.at?.slot ?? null;
  aim(near ? ev.clientX : null);
}

async function release(cancel) {
  const d = dragging;
  dragging = null;
  invoke("dock_hold", { hold: false });
  markDrop(null);
  suppressClick = true;
  setTimeout(() => (suppressClick = false));
  tip.hidden = true;
  tipOwner = null;
  const from = Number(d.button.dataset.index);
  if (!cancel && d.removing) {
    if (!reduceMotion.matches) {
      d.ghost.animate([{ opacity: 1, scale: "1" }, { opacity: 0, scale: "1.6" }], 220).finished
        .then(() => d.ghost.remove());
    } else d.ghost.remove();
    return unpin(from);
  }
  if (!cancel && d.at) {
    if (!d.pinned) {
      d.ghost.remove();
      return pin([{ name: d.item.name, path: d.item.path }], d.at.index);
    }
    const to = d.at.index > from ? d.at.index - 1 : d.at.index;
    if (to !== from) {
      d.ghost.remove();
      const list = pins.map(entry);
      list.splice(to, 0, ...list.splice(from, 1));
      return savePins(list);
    }
  }
  // Nothing changed: the icon drops back into its slot.
  d.ghost.remove();
  d.button.classList.remove("lifted");
  geom.gapAt = null;
  geom.lifted = null;
  kick();
}
window.addEventListener("keydown", e => {
  if (e.key === "Escape" && dragging) release(true);
});

// ---- Stacks: Downloads, and any pinned folder ----------------------------
const stackPopup = document.querySelector("#stackPopup");
const folderArt = '<svg viewBox="0 0 48 48"><path d="M5 14a4 4 0 0 1 4-4h10l4 4h16a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z" fill="#4aa8ff"/><path d="M5 19h38v17a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z" fill="#6cbcff"/><path d="M24 22v11m-5-5 5 5 5-5" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
let shown = null; // { button, folder (null = Downloads), title, data }

function paintStack(button) {
  const tile = button.querySelector(".tile");
  // Newest file on top, like a macOS stack.
  const files = stack.files.filter(f => f.icon).slice(0, 3).reverse();
  if (!files.length) return (tile.innerHTML = folderArt);
  tile.replaceChildren(...files.map(f => {
    const image = new Image();
    image.alt = "";
    image.draggable = false;
    image.src = f.icon;
    return image;
  }));
}

async function loadStack() {
  if (!options?.enabled || !options.downloads) return;
  const next = await invoke("dock_stack", { folder: null, limit: 16 }).catch(() => null);
  if (!next) return;
  const same = next.files.map(f => f.path).join("\n") === stack.files.map(f => f.path).join("\n");
  stack = next;
  if (same) return;
  const button = bar.querySelector(".tile.stack")?.parentElement;
  if (button) paintStack(button);
  if (shown && !shown.folder) {
    shown.data = stack;
    fillStack();
  }
}

function fillStack() {
  const { title: name, data } = shown;
  const header = document.createElement("header");
  const title = document.createElement("b");
  title.textContent = name;
  const open = document.createElement("button");
  open.textContent = "Buka di Explorer";
  open.onclick = () => { closeStack(); invoke("launch", { path: data.folder, args: null }); };
  header.append(title, open);
  const grid = document.createElement("div");
  grid.className = "grid";
  for (const file of data.files) {
    const button = document.createElement("button");
    button.title = file.name;
    button.dataset.file = file.path;
    const image = new Image();
    image.alt = "";
    image.draggable = false;
    if (file.icon) image.src = file.icon;
    const label = document.createElement("span");
    label.textContent = file.name;
    button.append(image, label);
    button.onclick = () => { closeStack(); invoke("launch", { path: file.path, args: null }); };
    grid.append(button);
  }
  if (!data.files.length) grid.textContent = shown.folder ? "Folder ini kosong" : "Belum ada unduhan";
  stackPopup.replaceChildren(header, grid);
  placeStack();
}

function placeStack() {
  if (!shown) return;
  const r = shown.button.getBoundingClientRect(), w = stackPopup.offsetWidth;
  stackPopup.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
  stackPopup.style.bottom = Math.ceil(innerHeight - bar.getBoundingClientRect().top + 10) + "px";
  syncPopup();
}

// The window takes clicks over the stack popup and any open menu (one
// rectangle around both); everywhere else above the bar clicks go through.
let menuRect = null;
function syncPopup() {
  const rects = [];
  if (shown) {
    const r = stackPopup.getBoundingClientRect();
    rects.push([r.left, r.top, r.right, r.bottom]);
  }
  if (menuRect) {
    const [x, y, w, h] = menuRect;
    rects.push([x, y, x + w, y + h]);
  }
  if (!rects.length) return invoke("dock_popup", { rect: null });
  const x = Math.min(...rects.map(r => r[0])), y = Math.min(...rects.map(r => r[1]));
  const right = Math.max(...rects.map(r => r[2])), bottom = Math.max(...rects.map(r => r[3]));
  invoke("dock_popup", { rect: [x, y, right - x, bottom - y] });
}

// `folder` null: the Downloads stack.
async function toggleStack(button, folder = null, title = "Downloads") {
  if (shown?.button === button) return closeStack();
  closeStack();
  reset();
  const data = folder
    ? await invoke("dock_stack", { folder, limit: 24 }).catch(() => null)
    : stack;
  if (!data) return false;
  shown = { button, folder, title, data };
  stackPopup.hidden = false;
  fillStack();
  if (!folder) loadStack();
}

function closeStack() {
  if (!shown) return;
  shown = null;
  stackPopup.hidden = true;
  syncPopup();
}
window.addEventListener("pointerdown", e => {
  if (!e.target.closest("#stackPopup, [data-stack]")) closeStack();
});
window.addEventListener("blur", closeStack);
window.addEventListener("keydown", e => { if (e.key === "Escape") closeStack(); });

// ---- Notification badges -------------------------------------------------
// Windows names notifying apps by AppUserModelID; match them to Dock icons by
// display name or executable name.
const norm = text => (text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
function badgeCount(item, list) {
  const names = [item.name, (item.target || item.path || "").split(/[\\/]/).pop().replace(/\.\w+$/, "")]
    .map(norm).filter(n => n.length >= 3);
  let count = 0;
  for (const b of list) {
    const name = norm(b.name), id = norm(b.app_id);
    if (names.some(n => n === name || id.includes(n) || (name.length >= 4 && n.includes(name))
      || (n.length >= 4 && name.includes(n)))) count += b.count;
  }
  return count;
}

async function loadBadges() {
  const list = options?.enabled && options.badges
    ? await invoke("notification_badges").catch(() => []) : [];
  const next = new Map();
  for (const item of items) {
    const count = list.length ? badgeCount(item, list) : 0;
    if (count) next.set(item.path, count);
  }
  if (JSON.stringify([...next]) === JSON.stringify([...badges])) return;
  badges = next;
  for (const button of bar.querySelectorAll("[data-path]")) paintBadge(button);
}

function paintBadge(button) {
  const tile = button.querySelector(".tile");
  if (!tile) return;
  const count = badges.get(button.dataset.path) ?? 0;
  let badge = tile.querySelector(".badge");
  if (!count) return badge?.remove();
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "badge";
    tile.append(badge);
  }
  badge.textContent = count > 99 ? "99+" : String(count);
}

window.addEventListener("pointermove", e => track(e.clientX, e.clientY, e.target));
document.documentElement.addEventListener("pointerleave", () => track(-1, -1, null));
window.onresize = render;
// ---- Context menus (menu.js draws them the macOS way) -------------------
// Above an element, centred, like a Dock icon's menu; or where the pointer is.
const above = el => {
  const r = (el.querySelector(".tile") ?? el).getBoundingClientRect();
  return { x: r.left + r.width / 2, bottom: innerHeight - r.top + 8, center: true };
};
const atPointer = e => ({ x: e.clientX, bottom: innerHeight - e.clientY + 2 });

let menuOwner = null;
function popupMenu(items, anchor, owner = null) {
  reset();
  pointAt(null);
  menuOpen = true;
  menuOwner = owner;
  owner?.classList.add("menu-open");
  showMenu(items, anchor, {
    onregion: rect => { menuRect = rect; syncPopup(); },
    onclose: () => {
      menuOpen = false;
      menuOwner?.classList.remove("menu-open");
      menuOwner = null;
    },
  });
}

window.oncontextmenu = async event => {
  event.preventDefault();
  if (event.target.closest("#previews, .mac-menu")) return;
  const toggle = event.target.closest("#controlsToggle");
  if (toggle) return popupMenu(statusItems(), above(toggle));
  const file = event.target.closest("#stackPopup [data-file]")?.dataset.file;
  if (event.target.closest("#stackPopup")) {
    if (!file) return;
    return popupMenu([
      { text: "Buka", action: () => { closeStack(); invoke("launch", { path: file, args: null }); } },
      { text: "Tampilkan di Explorer", action: () => { closeStack(); invoke("search_open", { target: file, reveal: true }); } },
    ], atPointer(event));
  }
  const button = event.target.closest("nav button");
  if (button?.querySelector(".tile.trash")) {
    return popupMenu([
      { text: "Buka", action: () => button.click() },
      { item: "Separator" },
      { text: "Kosongkan Recycle Bin…", enabled: binFull,
        action: () => { invoke("empty_recycle_bin").then(loadBin); } },
    ], above(button), button);
  }
  if (button?.dataset.path) return popupMenu(await appItems(button), above(button), button);
  if (button) return; // search, stack, paging: nothing to offer
  const hide = options.hideTaskbar;
  popupMenu([
    ...dockPrefs(),
    { item: "Separator" },
    { text: "Cari aplikasi", action: () => invoke("dock_search") },
    { text: "Task Manager", action: () => invoke("launch", { path: "taskmgr.exe", args: null }) },
    { text: hide ? "Tampilkan taskbar Windows" : "Sembunyikan taskbar Windows",
      action: () => invoke("hide_taskbar", { hide: !hide }) },
    { item: "Separator" },
    { text: "Pengaturan Desk Island…", action: () => invoke("open_settings") },
  ], atPointer(event));
};

// An app icon's menu, laid out like macOS: its windows, Options, then
// open or Quit.
async function appItems(button) {
  const item = items[Number(button.dataset.index)];
  const path = item.path, target = item.target;
  const open = /\.exe$/i.test(target ?? "") ? await invoke("dock_windows", { target }).catch(() => []) : [];
  const entries = open.slice(0, 12).map(w => {
    const title = w.title || button.ariaLabel;
    return { text: title.length > 60 ? title.slice(0, 59) + "…" : title,
      action: () => invoke("dock_window", { target, id: w.id }) };
  });
  if (entries.length) entries.push({ item: "Separator" });
  const optionsMenu = [
    item.temporary
      ? { text: "Simpan di Dock", action: () => pin([{ name: item.name, path }], pins.length) }
      : { text: "Hapus dari Dock", action: () => unpin(Number(button.dataset.index)) },
  ];
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) {
    optionsMenu.push({ text: "Tampilkan di Explorer", action: () => invoke("search_open", { target: path, reveal: true }) });
  }
  entries.push({ text: "Opsi", items: optionsMenu }, { item: "Separator" });
  if (open.length) {
    entries.push(
      { text: "Buka jendela baru", action: () => launch(item, button) },
      { text: "Keluar", action: () => invoke("dock_window", { target, id: null }) },
    );
  } else {
    entries.push({ text: "Buka", action: () => button.click() });
  }
  return entries;
}

// Change Dock settings from its menu; Settings, if open, follows along.
async function setDock(patch) {
  const saved = await invoke("get_settings");
  saved.dock = { ...(saved.dock ?? {}), ...patch };
  await invoke("save_settings", { settings: saved });
}

function dockPrefs() {
  const choose = (field, choices) => choices.map(([value, text]) => ({
    text, checked: options[field] === value, action: () => setDock({ [field]: value }) }));
  return [
    { text: "Pembesaran", checked: options.zoom > 100,
      action: () => setDock({ zoom: options.zoom > 100 ? 100 : 160 }) },
    { text: "Sembunyikan Dock otomatis", checked: options.autoHide,
      action: () => setDock({ autoHide: !options.autoHide }) },
    { text: "Posisi", items: choose("align", [["left", "Kiri"], ["center", "Tengah"], ["right", "Kanan"]]) },
    { text: "Ukuran ikon", items: choose("size", [[40, "Kecil"], [48, "Sedang"], [60, "Besar"]]) },
    { text: "Pengaturan Dock…", action: () => invoke("open_settings") },
  ];
}

function statusItems() {
  const entries = [
    { text: "Pengaturan cepat (Win + A)", action: () => invoke("shell_flyout", { which: "quick" }) },
    { text: "Notifikasi & kalender (Win + N)", action: () => invoke("shell_flyout", { which: "notifications" }) },
  ];
  if (options.hideTaskbar) {
    entries.push({ text: "Tampilkan tray Windows · 15 dtk", action: () => invoke("reveal_tray") });
  }
  entries.push(
    { item: "Separator" },
    { text: "Pengaturan suara", action: () => invoke("launch", { path: "ms-settings:sound", args: null }) },
    { text: "Pengaturan jaringan", action: () => invoke("launch", { path: "ms-settings:network", args: null }) },
  );
  return entries;
}
await listen("shortcuts-changed", refresh);
await listen("dock-pointer-in", ({ payload: [x, y] }) => {
  track(x, y, document.elementFromPoint(x, y));
});
await listen("dock-pointer-out", () => {
  track(-1, -1, null);
  leavePreview(reset);
});
await listen("dock-visible", ({ payload }) => {
  bar.classList.toggle("away", !payload);
  if (!payload) { pointAt(null); reset(); closeStack(); closeMenu(); }
});
await listen("settings-changed", ({ payload }) => {
  const next = readOptions(payload);
  if (JSON.stringify(options) === JSON.stringify(next)) return;
  const load = !options?.enabled && next.enabled;
  options = next;
  if (load) bar.classList.toggle("away", options.autoHide);
  if (!options.downloads) closeStack();
  loadStack();
  loadBadges();
  loadBin();
  return load ? refresh() : rebuild();
});
options = readOptions(await invoke("get_settings"));
bar.classList.toggle("away", options.autoHide);
if (options.enabled) await refresh();
else await render();
poll();
setInterval(poll, 1000);
loadStack();
loadBadges();
setInterval(loadStack, 10000);
setInterval(loadBadges, 3000);
loadBin();
setInterval(loadBin, 4000);
