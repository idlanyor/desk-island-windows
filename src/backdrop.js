// Cache the blurred strip only. The rest of the WebView stays transparent.
const layer = document.getElementById("backdrop");
let cached, pending;

function crop(image, strip) {
  const canvas = document.createElement("canvas");
  const scale = 1 / (3 * devicePixelRatio);
  const w = canvas.width = Math.ceil(innerWidth / 3);
  const h = canvas.height = Math.ceil(strip.height * scale);
  const screenHeight = strip.screen_height * scale;
  const cover = Math.max(w / image.width, screenHeight / image.height);
  const width = image.width * cover, height = image.height * cover;
  const pad = 16;
  const source = document.createElement("canvas");
  source.width = w + 2 * pad;
  source.height = h + 2 * pad;
  const ctx = source.getContext("2d");
  // Match Windows Fill placement. Extend the edge pixels so the blur
  // does not fade into transparent pixels at the sides and bottom.
  ctx.drawImage(image, pad + (w - width) / 2,
    pad + (screenHeight - height) / 2 - (strip.bottom - strip.height) * scale, width, height);
  ctx.drawImage(source, pad, 0, 1, pad + h, 0, 0, pad, pad + h);
  ctx.drawImage(source, pad + w - 1, 0, 1, pad + h, pad + w, 0, pad, pad + h);
  ctx.drawImage(source, 0, pad + h - 1, source.width, 1, 0, pad + h, source.width, pad);
  const output = canvas.getContext("2d");
  output.filter = "blur(5px)";
  output.drawImage(source, -pad, -pad);
  return canvas;
}

export async function updateBackdrop(strip) {
  if (!strip) {
    pending = null;
    layer.classList.remove("visible");
    return;
  }
  layer.style.height = strip.height / devicePixelRatio + "px";
  layer.classList.add("visible");
  const key = JSON.stringify([strip, innerWidth, devicePixelRatio]);
  if (key === pending) return;
  pending = key;
  if (key === cached) return;
  layer.replaceChildren();
  cached = null;
  if (strip.stamp == null) return;
  try {
    const bytes = await window.__TAURI__.core.invoke("dock_wallpaper");
    const image = await createImageBitmap(new Blob([bytes]));
    try {
      if (pending !== key) return;
      layer.replaceChildren(crop(image, strip));
      cached = key;
    } finally {
      image.close();
    }
  } catch (err) {
    // Solid desktop colors and unavailable wallpaper caches use the tint.
    console.warn("Dock wallpaper unavailable", err);
  }
}
