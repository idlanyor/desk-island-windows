// These inputs are intentionally separate from Desk Island's autosave controls.
const { invoke } = window.__TAURI__.core;
const fields = [...document.querySelectorAll("[data-tweak]")];
const apply = document.getElementById("winApply");
const restore = document.getElementById("winRestore");
const reload = document.getElementById("winReload");
const info = document.getElementById("winStatus");
let original, backup, busy = false;
function changes() {
  return fields.map((field, i) => field.checked === (original[i] ?? true) ? null : field.checked);
}
function update() {
  fields.forEach(field => field.disabled = busy || !original);
  apply.disabled = busy || !original || changes().every(value => value === null);
  restore.disabled = busy || !backup;
  reload.disabled = busy;
}
async function load(message) {
  [original, backup] = await invoke("windows_tweaks");
  fields.forEach((field, i) => field.checked = original[i] ?? true);
  info.textContent = message || (backup ? "Cadangan tersedia." : "Belum ada perubahan dari Desk Island.");
}
async function run(action) {
  if (busy) return;
  busy = true;
  update();
  try {
    if (action === "load") await load();
    else {
      const reset = action === "restore";
      await invoke("apply_windows_tweaks", { expected: original, changes: changes(), restore: reset });
      await load(reset ? "Preferensi awal dipulihkan." : "Diterapkan. Cadangan tersimpan.");
    }
  } catch (err) { info.textContent = "Gagal. " + err; }
  finally { busy = false; update(); }
}
fields.forEach(field => field.onchange = () => {
  update();
  info.textContent = apply.disabled ? "" : "Belum diterapkan ke Windows.";
});
apply.onclick = () => run("apply");
restore.onclick = () => run("restore");
reload.onclick = () => run("load");
document.querySelector('[data-tab="windows"]').addEventListener("click", () => {
  if (apply.disabled) run("load");
});
update();
