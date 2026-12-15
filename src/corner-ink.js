// Picks white or black text for the container-less clock and Control Center
// toggle, from the wallpaper pixels right behind each of them.
const { invoke } = window.__TAURI__.core;
const DARK_TEXT_ABOVE = 0.4; // mean relative luminance; white text keeps a shadow below it
let stamp, wallpaper = null, ctx = null, mode = "auto", timer;

async function load() {
  const next = await invoke("dock_wallpaper_stamp").catch(() => null);
  if (next === stamp) return false;
  stamp = next;
  wallpaper = ctx = null;
  if (next == null) return true; // no wallpaper cache: solid colour, keep white
  try {
    const bitmap = await createImageBitmap(new Blob([await invoke("dock_wallpaper")]));
    // A small copy is plenty for an average and cheap to keep around.
    const width = 480, height = Math.max(1, Math.round(bitmap.height * width / bitmap.width));
    wallpaper = new OffscreenCanvas(width, height);
    ctx = wallpaper.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
  } catch (err) {
    console.warn("Wallpaper unavailable for text colour", err);
  }
  return true;
}

const linear = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

// Map a window rect onto the wallpaper, assuming the Windows "Fill" placement
// (the same assumption the Dock blur makes).
function luminance(rect) {
  const sw = screen.width, sh = screen.height;
  const cover = Math.max(sw / wallpaper.width, sh / wallpaper.height);
  const ox = (sw - wallpaper.width * cover) / 2, oy = (sh - wallpaper.height * cover) / 2;
  const clampX = v => Math.max(0, Math.min(wallpaper.width - 1, Math.floor(v)));
  const clampY = v => Math.max(0, Math.min(wallpaper.height - 1, Math.floor(v)));
  const x0 = clampX((screenX + rect.left - ox) / cover), x1 = clampX((screenX + rect.right - ox) / cover);
  const y0 = clampY((screenY + rect.top - oy) / cover), y1 = clampY((screenY + rect.bottom - oy) / cover);
  const { data } = ctx.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.2126 * linear(data[i]) + 0.7152 * linear(data[i + 1]) + 0.0722 * linear(data[i + 2]);
  }
  return sum / (data.length / 4);
}

function apply() {
  for (const el of document.querySelectorAll("#cornerClock, #controlsToggle")) {
    if (el.hidden) continue;
    const dark = mode === "dark" || (mode === "auto" && !!ctx && luminance(el.getBoundingClientRect()) > DARK_TEXT_ABOVE);
    el.classList.toggle("ink-dark", dark);
  }
}

export async function updateInk(next) {
  mode = next;
  if (mode === "auto") await load();
  apply();
  // Wallpaper changes are rare; a metadata check every 15 s is enough.
  timer ??= setInterval(async () => {
    if (mode === "auto" && await load()) apply();
  }, 15000);
}
