import { ETHERNET_ICON, OFFLINE_ICON, wifiIcon, volumeIcon, batteryIcon, MEDIA_ICONS, TIME_ICONS } from "./icons.js";

const { core: { invoke }, event: { listen } } = window.__TAURI__;
const el = id => document.getElementById(id);
const toggle = el("controlsToggle"), panel = el("controlsPanel");
const brightness = el("brightness"), volume = el("volumeLevel");
const icon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`;
el("ccSwitch").innerHTML = icon("M3 7h3m4 0h11M3 17h11m4 0h3M6 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M14 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0");
el("ccNetwork").innerHTML = OFFLINE_ICON;
el("ccWifi").innerHTML = wifiIcon();
el("ccBluetooth").innerHTML = icon("M5 6l13 12-6 4V2l6 4L5 18");
el("ccPlane").innerHTML = icon("M2 14l8-5V4q2-5 4 0v5l8 5v2l-8-2v4l2 2v1l-4-1-4 1v-1l2-2v-4l-8 2z");
el("ccMoon").innerHTML = TIME_ICONS.malam;
el("ccDisplay").innerHTML = TIME_ICONS.siang;
el("ccPower").querySelector("i").innerHTML = icon("M12 2v10M7 5a9 9 0 1 0 10 0");
el("ccPrev").innerHTML = MEDIA_ICONS.prev;
el("ccNext").innerHTML = MEDIA_ICONS.next;
el("ccPlay").innerHTML = MEDIA_ICONS.play;
el("ccArt").innerHTML = MEDIA_ICONS.music;

let generation = 0, radioTimer, dim = 100, hardware = false;
export const controlsOpen = () => !panel.hidden;
function syncPanel() {
  const { x, y, width, height } = panel.getBoundingClientRect();
  invoke("controls_panel", { rect: panel.hidden ? null : [x, y, width, height] });
}
new ResizeObserver(syncPanel).observe(panel);
function message(text) {
  el("ccMessage").hidden = !text;
  el("ccMessage").textContent = text;
}
export function closeControls() {
  if (panel.hidden) return;
  generation++;
  clearInterval(radioTimer);
  panel.hidden = true;
  toggle.ariaExpanded = "false";
  resetPower();
  message("");
  syncPanel();
}
export function layoutControls({ enabled, controls, offset, size, color, opacity, hideTaskbar }) {
  toggle.hidden = !enabled || !controls;
  if (toggle.hidden) {
    closeControls();
    if (dim !== 100) {
      dim = 100;
      invoke("dim_screen", { level: 100 });
    }
    return 0;
  }
  toggle.style.bottom = offset + (size + 24 - 54) / 2 + "px";
  toggle.style.backgroundColor = color + Math.round(opacity * 2.55).toString(16).padStart(2, "0");
  const bottom = offset + size + 34;
  panel.style.bottom = bottom + "px";
  panel.style.maxHeight = innerHeight - bottom - 10 + "px";
  el("ccTray").hidden = !hideTaskbar;
  if (controlsOpen()) syncPanel();
  return toggle.offsetWidth;
}
toggle.onclick = () => {
  if (controlsOpen()) return closeControls();
  panel.hidden = false;
  panel.scrollTop = 0;
  toggle.ariaExpanded = "true";
  syncPanel();
  readRadios();
  radioTimer = setInterval(readRadios, 5000);
  readScreen();
};
el("ccClose").onclick = closeControls;
window.addEventListener("blur", closeControls);
window.addEventListener("keydown", e => {
  if (e.key === "Escape" && controlsOpen()) {
    closeControls();
    toggle.focus();
  }
});
window.addEventListener("pointerdown", e => {
  if (!e.target.closest("#controlsPanel, #controlsToggle")) closeControls();
});
el("ccTray").onclick = () => {
  invoke("reveal_tray");
  closeControls();
};
async function settings(page) {
  if (await invoke("launch", { path: "ms-settings:" + page, args: null })) closeControls();
  else message("Pengaturan Windows tidak bisa dibuka.");
}
for (const button of panel.querySelectorAll("[data-page]")) {
  button.onclick = () => settings(button.dataset.page);
}

const radios = [el("ccWifi"), el("ccBluetooth")];
let wifiName = "";
function showRadio(index, on) {
  const button = radios[index];
  const label = index ? "Bluetooth" : "Wi-Fi";
  if (on == null) button.removeAttribute("aria-pressed");
  else button.ariaPressed = String(on);
  button.title = (on == null ? "Pengaturan " : on ? "Matikan " : "Nyalakan ") + label;
  el(index ? "btState" : "wifiName").textContent = (!index && wifiName && on !== false)
    ? wifiName : on == null ? "Pengaturan" : on ? "Aktif" : "Nonaktif";
}
async function readRadios() {
  const version = generation;
  const states = await invoke("radio_status").catch(() => [null, null]);
  if (version === generation) states.forEach((on, i) => {
    if (!radios[i].disabled) showRadio(i, on);
  });
}
radios.forEach((button, i) => {
  button.onclick = async () => {
    const page = i ? "bluetooth" : "network-wifi";
    if (!button.hasAttribute("aria-pressed")) return settings(page);
    const enabled = button.ariaPressed !== "true";
    button.disabled = true;
    try {
      await invoke("radio_switch", { bluetooth: !!i, enabled });
      showRadio(i, enabled);
    } catch {
      await settings(page);
    } finally {
      button.disabled = false;
    }
  };
});
listen("status", ({ payload: { connection, battery } }) => {
  const wifi = connection.kind === "wifi";
  wifiName = wifi ? connection.name : "";
  el("ccNetwork").innerHTML = wifi ? wifiIcon(connection.bars)
    : connection.kind === "ethernet" ? ETHERNET_ICON : OFFLINE_ICON;
  el("ccNetwork").title = connection.name || "Tidak terhubung";
  if (wifiName) el("wifiName").textContent = wifiName;
  const cell = el("ccBattery");
  cell.hidden = !battery;
  el("ccPowerStatus").textContent = battery ? battery.percent + "% · " +
    (battery.charging ? "Mengisi" : battery.plugged ? "Terhubung" : "Baterai") : "Listrik AC";
  if (battery) {
    cell.classList.toggle("charging", battery.charging);
    cell.innerHTML = batteryIcon(battery.percent, battery.charging);
    cell.append(battery.percent + "%");
  }
});

function showVolume(level, muted) {
  volume.value = level;
  el("volPercent").textContent = level + "%";
  el("ccSound").innerHTML = el("ccMute").innerHTML = volumeIcon(level, muted);
  el("ccMute").ariaLabel = muted ? "Aktifkan suara" : "Bisukan";
}
showVolume(0, true);
let lastChange = -Infinity, volumeTimer, track;
listen("media", ({ payload: m }) => {
  volume.disabled = false;
  if (performance.now() - lastChange > 500) showVolume(m.volume, m.muted);
  el("ccTitle").textContent = m.has_session ? m.title || m.app_name : "Tidak ada media";
  el("ccArtist").textContent = m.artist || m.app_name || "";
  el("ccPlay").innerHTML = m.playing ? MEDIA_ICONS.pause : MEDIA_ICONS.play;
  el("ccPlay").disabled = !m.has_session;
  el("ccPrev").disabled = !m.can_prev;
  el("ccNext").disabled = !m.can_next;
  if (track !== m.track_key) el("ccArt").innerHTML = MEDIA_ICONS.music;
  track = m.track_key;
  if (m.thumb) {
    const image = new Image();
    image.src = m.thumb;
    image.alt = "";
    el("ccArt").replaceChildren(image);
  }
});
for (const [id, action] of [["ccPlay", "toggle"], ["ccPrev", "prev"], ["ccNext", "next"]]) {
  el(id).onclick = async () => {
    if (!await invoke("media_control", { action })) message("Pemutar tidak merespons.");
  };
}
el("ccMute").onclick = async () => showVolume(volume.valueAsNumber, await invoke("toggle_mute"));
async function writeVolume() {
  clearTimeout(volumeTimer);
  volumeTimer = null;
  if (!await invoke("set_volume", { level: volume.valueAsNumber })) message("Volume tidak bisa diubah.");
}
volume.oninput = () => {
  lastChange = performance.now();
  showVolume(volume.valueAsNumber, false);
  volumeTimer ??= setTimeout(writeVolume, 55);
};
volume.onchange = writeVolume;

async function readScreen() {
  const version = generation;
  brightness.disabled = true;
  const level = dim === 100 ? await invoke("screen_level", { level: null }).catch(() => null) : null;
  if (version !== generation) return;
  hardware = level != null;
  brightness.min = hardware ? 0 : 35;
  brightness.value = level ?? dim;
  brightness.disabled = false;
  brightness.ariaLabel = hardware ? "Kecerahan monitor" : "Redup layar";
  el("brightnessMode").textContent = hardware ? "Kecerahan monitor" : "Redup layar · filter visual";
  brightness.oninput();
}
brightness.oninput = () => { el("brightPercent").textContent = brightness.value + "%"; };
brightness.onchange = async () => {
  const level = brightness.valueAsNumber;
  brightness.disabled = true;
  try {
    if (hardware) {
      if (await invoke("screen_level", { level }) == null) throw Error();
    } else {
      await invoke("dim_screen", { level });
      dim = level;
    }
  } catch {
    message("Kecerahan tidak bisa diubah.");
    await readScreen();
  } finally {
    brightness.disabled = false;
  }
};

let pending, confirmTimer;
function resetPower() {
  clearTimeout(confirmTimer);
  pending = null;
  el("ccActions").hidden = el("ccConfirm").hidden = true;
}
el("ccPower").onclick = () => {
  const open = el("ccActions").hidden && el("ccConfirm").hidden;
  resetPower();
  el("ccActions").hidden = !open;
  if (open) el("ccActions").scrollIntoView({ block: "nearest" });
};
for (const button of panel.querySelectorAll("[data-power]")) {
  button.onclick = () => {
    pending = button.dataset.power;
    el("ccQuestion").textContent = button.textContent + " sekarang?";
    el("ccActions").hidden = true;
    el("ccConfirm").hidden = false;
    el("ccCancel").focus();
    el("ccProceed").disabled = true;
    confirmTimer = setTimeout(() => { el("ccProceed").disabled = false; }, 400);
    el("ccConfirm").scrollIntoView({ block: "nearest" });
  };
}
el("ccCancel").onclick = resetPower;
el("ccProceed").onclick = async () => {
  if (!pending || el("ccProceed").disabled) return;
  const action = pending;
  resetPower();
  try {
    await invoke("power_action", { action });
    closeControls();
  } catch {
    message("Windows tidak bisa menjalankan perintah daya.");
  }
};
