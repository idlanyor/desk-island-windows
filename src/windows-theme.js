import { mergeSettings } from "./settings-defaults.js";

const { core: { invoke }, event: { listen } } = window.__TAURI__;
const root = document.documentElement;
let prefs, style;

function sync() {
  if (!prefs || !style) return;
  const isDock = !!document.querySelector("#cornerClock");
  root.toggleAttribute("data-win-light", prefs.syncTheme && (isDock ? style.system_light : style.light));
  root.toggleAttribute("data-win-accent", prefs.syncAccent);
  root.style.setProperty("--win-accent", style.accent);
}
listen("windows-style", ({ payload }) => { style = payload; sync(); });
listen("settings-changed", ({ payload }) => { prefs = mergeSettings(payload).windows; sync(); });
Promise.all([invoke("get_settings"), invoke("windows_style")]).then(([saved, system]) => {
  prefs ??= mergeSettings(saved).windows;
  style ??= system;
  sync();
}).catch(console.warn);

for (const button of document.querySelectorAll("[data-windows]")) {
  button.addEventListener("click", () => invoke("launch", { path: "ms-settings:" + button.dataset.windows, args: null }));
  if (button.tagName !== "BUTTON") button.onkeydown = e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); button.click(); }
  };
}
