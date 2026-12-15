// The status pill at the bottom right. A click opens the Windows quick
// settings (Win + A); hovering or scrolling over it shows and sets the volume.
import { metrics } from "./dock-items.js";
import { ETHERNET_ICON, OFFLINE_ICON, wifiIcon, volumeIcon, batteryIcon } from "./icons.js";

const { core: { invoke }, event: { listen, emit } } = window.__TAURI__;
const el = id => document.getElementById(id);
const toggle = el("controlsToggle");
const icon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`;
el("ccSwitch").innerHTML = icon("M3 7h3m4 0h11M3 17h11m4 0h3M6 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M14 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0");
el("ccNetwork").innerHTML = OFFLINE_ICON;

export function layoutControls({ enabled, controls, offset, size }) {
  toggle.hidden = !enabled || !controls;
  if (toggle.hidden) {
    hideHud();
    return 0;
  }
  toggle.style.bottom = offset + "px";
  toggle.style.height = metrics(size).bar + "px";
  return toggle.offsetWidth;
}

toggle.onclick = async () => {
  hideHud();
  if (!await invoke("shell_flyout", { which: "quick" }).catch(() => false)) {
    invoke("launch", { path: "ms-settings:", args: null });
  }
};

listen("status", ({ payload: { connection, battery } }) => {
  el("ccNetwork").innerHTML = connection.kind === "wifi" ? wifiIcon(connection.bars)
    : connection.kind === "ethernet" ? ETHERNET_ICON : OFFLINE_ICON;
  el("ccNetwork").title = connection.name || "Tidak terhubung";
  const cell = el("ccBattery");
  cell.hidden = !battery;
  if (battery) {
    cell.classList.toggle("charging", battery.charging);
    cell.innerHTML = batteryIcon(battery.percent, battery.charging);
    cell.append(battery.percent + "%");
  }
});

// ---- Volume: hover the speaker to see the level, scroll to change it ----
const hud = el("volumeHud");
let level = 0, muted = true, ready = false;
let hudTimer, wheelRest = 0, writeTimer, lastChange = -Infinity;

function paint() {
  el("ccSound").innerHTML = volumeIcon(level, muted);
  hud.querySelector("i").innerHTML = volumeIcon(level, muted);
  hud.querySelector(".track span").style.setProperty("--v", (muted ? 0 : level) + "%");
  hud.querySelector("output").textContent = muted ? "Bisu" : level + "%";
}
function showHud(hold) {
  if (!ready || toggle.hidden) return;
  const r = toggle.getBoundingClientRect();
  hud.style.right = innerWidth - r.right + "px";
  hud.style.bottom = innerHeight - r.top + 8 + "px";
  paint();
  hud.hidden = false;
  clearTimeout(hudTimer);
  if (!hold) hudTimer = setTimeout(hideHud, 1300);
}
function hideHud(delay = 0) {
  clearTimeout(hudTimer);
  if (delay) hudTimer = setTimeout(hideHud, delay);
  else hud.hidden = true;
}
// Tell the island the change came from here, so it skips its own HUD.
const claimVolume = () => emit("dock-volume").catch(() => {});

listen("media", ({ payload: m }) => {
  ready = true;
  // Ignore echoes of our own writes for a moment, so the HUD doesn't jump back.
  if (performance.now() - lastChange < 500) return;
  level = m.volume;
  muted = m.muted;
  paint();
});
paint();

async function writeVolume() {
  clearTimeout(writeTimer);
  writeTimer = null;
  await invoke("set_volume", { level });
}

// One mouse-wheel notch = 2 %, the same step as the Windows volume keys.
// Touchpads send small deltas; they add up until they make a whole step.
toggle.addEventListener("wheel", e => {
  e.preventDefault();
  if (!ready) return;
  wheelRest -= (e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY) / 50;
  const steps = Math.trunc(wheelRest);
  wheelRest -= steps;
  const next = Math.max(0, Math.min(100, level + steps));
  if (steps && (next !== level || muted)) {
    claimVolume();
    lastChange = performance.now();
    level = next;
    muted = false; // set_volume unmutes, like scrolling on the macOS menu bar
    writeTimer ??= setTimeout(writeVolume, 55);
  }
  showHud(el("ccSound").matches(":hover"));
}, { passive: false });

el("ccSound").onpointerenter = () => showHud(true);
el("ccSound").onpointerleave = () => hideHud(400);
listen("dock-pointer-out", () => { if (!hud.hidden) hideHud(400); });

// Middle-click the speaker to mute or unmute.
toggle.addEventListener("pointerdown", e => { if (e.button === 1) e.preventDefault(); });
toggle.onauxclick = async e => {
  if (e.button !== 1 || !e.target.closest("#ccSound") || !ready) return;
  claimVolume();
  lastChange = performance.now();
  muted = await invoke("toggle_mute");
  showHud(true);
};
