import { metrics } from "./dock-items.js";
const { invoke } = window.__TAURI__.core;
const panel = document.querySelector("#previews");
let generation = 0;
let pending, dismiss;
let active = false;
let owner;

export function clearPreview() {
  clearTimeout(pending);
  clearTimeout(dismiss);
  owner = null;
  panel.hidden = true;
  panel.replaceChildren();
  generation++;
  if (active) invoke("preview_clear", { generation });
  active = false;
}

export function resumePreview(button) {
  if (button !== owner || panel.hidden) return false;
  clearTimeout(dismiss);
  return true;
}

export function leavePreview(reset) {
  clearTimeout(pending);
  clearTimeout(dismiss);
  // Allow the pointer to cross from the icon into the preview.
  if (panel.hidden) reset();
  else dismiss = setTimeout(reset, 230);
}

panel.onpointerenter = () => clearTimeout(dismiss);
panel.onpointerleave = () => leavePreview(clearPreview);
window.addEventListener("keydown", e => {
  if (e.key === "Escape") clearPreview();
});

function rect(el) {
  const { x, y, width: w, height: h } = el.getBoundingClientRect();
  return { x, y, w, h };
}

function control(text, description, action) {
  const button = document.createElement("button");
  button.textContent = text;
  button.ariaLabel = description;
  button.onclick = action;
  return button;
}

function draw(entries, start, anchor, options, token, fallback) {
  if (generation !== token) return;
  const width = Math.min(options.previewWidth, innerWidth - 108);
  const count = Math.max(1, Math.floor((innerWidth - 92) / (width + 8)));
  const paged = entries.length > count;
  const page = delta => draw(entries, start + count * delta, anchor, options, token, fallback);
  panel.replaceChildren();
  panel.hidden = false;
  const { bar, lift } = metrics(options.size);
  const bottom = Math.max(bar, options.size * options.zoom / 100 + lift);
  panel.style.bottom = options.offset + bar + "px";
  panel.style.paddingBottom = Math.ceil(bottom - bar + 9) + "px";
  panel.style.setProperty("--card-width", width + "px");
  panel.style.setProperty("--card-radius", options.previewRadius + "px");
  panel.style.setProperty("--card-bg", 'rgb(32 34 43 / ' + options.previewOpacity + '%)');
  if (paged) {
    const prev = control("‹", "Sebelumnya", () => page(-1));
    prev.disabled = !start;
    panel.append(prev);
  }
  const slots = [];
  for (const { id, title } of entries.slice(start, start + count)) {
    const card = document.createElement("div");
    card.className = "window-card";
    async function act(close) {
      if (generation !== token) return;
      const ok = await invoke("preview_action", { generation: token, id, close }).catch(() => false);
      if (generation !== token) return;
      clearPreview();
      if (!ok) fallback("Jendela tidak tersedia");
    }
    const open = control("", title, () => act(false));
    open.className = "window-open";
    const caption = document.createElement("span");
    caption.className = "window-title";
    caption.textContent = title;
    const screen = document.createElement("div");
    screen.className = "thumbnail";
    open.append(caption, screen);
    const close = control("×", "Tutup " + title, () => act(true));
    close.className = "close";
    card.append(open, close);
    panel.append(card);
    slots.push({ id, screen });
  }
  if (paged) {
    const next = control("›", "Berikutnya", () => page(1));
    next.disabled = start + count >= entries.length;
    panel.append(next);
  }
  const left = anchor.left + (anchor.width - panel.offsetWidth) / 2;
  panel.style.left = Math.max(8, Math.min(left, innerWidth - panel.offsetWidth - 8)) + "px";
  invoke("preview_show", {
    generation: token, area: rect(panel),
    slots: slots.map(({ id, screen }) => ({ id, area: rect(screen) })),
  }).then(failed => {
    for (const { id, screen } of slots) {
      if (failed.includes(id)) screen.textContent = "Pratinjau tidak tersedia";
    }
  }).catch(() => {
    if (generation === token) { clearPreview(); fallback(); }
  });
}

export function preview(button, options, fallback) {
  owner = button;
  const token = generation;
  pending = setTimeout(async () => {
    active = true;
    try {
      await invoke("preview_clear", { generation: token });
      if (token !== generation) return;
      const entries = await invoke("preview_list", { generation: token, path: button.dataset.target });
      if (token !== generation) return;
      if (!entries.length) return fallback();
      draw(entries, 0, button.getBoundingClientRect(), options, token, fallback);
    } catch {
      if (token === generation) fallback();
    }
  }, options.previewDelay);
}
