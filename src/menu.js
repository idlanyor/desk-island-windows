// macOS-style menus for the Dock window: a rounded panel above the icon,
// accent highlight, check marks, submenus, a blink on choosing, keyboard
// control. Items: { text, action, checked, enabled, items } or
// { item: "Separator" }, the same shape Tauri's native menus take.
const levels = []; // open panels, main menu first
let hooks = null, submenuTimer;

export const menuShown = () => levels.length > 0;

export function closeMenu() {
  if (!levels.length) return;
  clearTimeout(submenuTimer);
  for (const level of levels.splice(0)) level.el.remove();
  document.removeEventListener("keydown", onKey, true);
  const { onregion, onclose } = hooks;
  hooks = null;
  onregion(null);
  onclose?.();
}

/**
 * anchor: { x, bottom } — `bottom` px above the window's bottom edge;
 * `center`: centre the menu on x (above an icon) instead of starting at x.
 * onregion(rect|null): the area the menus cover, so the window takes clicks.
 */
export function showMenu(items, anchor, { onregion, onclose }) {
  closeMenu();
  hooks = { onregion, onclose };
  document.addEventListener("keydown", onKey, true);
  const el = panel(items, 0);
  document.body.append(el);
  const w = el.offsetWidth;
  const left = anchor.center ? anchor.x - w / 2 : anchor.x;
  el.style.left = Math.round(Math.max(6, Math.min(innerWidth - w - 6, left))) + "px";
  el.style.bottom = Math.round(anchor.bottom) + "px";
  el.style.maxHeight = Math.max(120, innerHeight - anchor.bottom - 6) + "px";
  el.focus({ preventScroll: true });
  report();
}

function panel(items, depth) {
  const el = document.createElement("div");
  el.className = "mac-menu";
  el.setAttribute("role", "menu");
  el.tabIndex = -1;
  const level = { el, depth, rows: [], active: -1 };
  levels[depth] = level;
  for (const item of items) {
    if (item.item === "Separator") {
      if (el.lastElementChild && !el.lastElementChild.matches("hr")) el.append(document.createElement("hr"));
      continue;
    }
    const row = document.createElement("div");
    const enabled = item.enabled !== false;
    row.setAttribute("role", "checked" in item ? "menuitemcheckbox" : "menuitem");
    if ("checked" in item) row.ariaChecked = String(!!item.checked);
    if (!enabled) row.ariaDisabled = "true";
    if (item.items) row.ariaHasPopup = "menu";
    const check = document.createElement("span");
    check.className = "check";
    check.textContent = item.checked ? "✓" : "";
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = item.text;
    row.append(check, label);
    if (item.items) {
      const more = document.createElement("span");
      more.className = "more";
      more.textContent = "›";
      row.append(more);
    }
    const index = level.rows.length;
    level.rows.push({ row, item, enabled });
    row.onpointerenter = () => activate(level, index, true);
    row.onclick = e => {
      e.stopPropagation();
      choose(level, index);
    };
    el.append(row);
  }
  if (el.lastElementChild?.matches("hr")) el.lastElementChild.remove();
  return el;
}

function activate(level, index, byPointer) {
  // Hovering a row closes deeper menus that belong to another row.
  if (level.active !== index) {
    for (const deeper of levels.splice(level.depth + 1)) deeper.el.remove();
    report();
  }
  level.rows[level.active]?.row.classList.remove("active");
  level.active = index;
  const entry = level.rows[index];
  if (!entry) return;
  if (entry.enabled) entry.row.classList.add("active");
  if (!byPointer) entry.row.scrollIntoView({ block: "nearest" });
  clearTimeout(submenuTimer);
  if (entry.item.items && entry.enabled) {
    submenuTimer = setTimeout(() => openSubmenu(level, index), byPointer ? 120 : 0);
  }
}

function openSubmenu(level, index) {
  if (levels[level.depth] !== level || levels[level.depth + 1]) return;
  const { row, item } = level.rows[index];
  const el = panel(item.items, level.depth + 1);
  document.body.append(el);
  const r = row.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
  // To the right of the row, or the left if there is no room.
  const left = r.right + w + 6 <= innerWidth ? r.right - 2 : r.left - w + 2;
  el.style.left = Math.round(Math.max(6, left)) + "px";
  el.style.top = Math.round(Math.max(6, Math.min(innerHeight - h - 6, r.top - 5))) + "px";
  report();
  return levels[level.depth + 1];
}

function choose(level, index) {
  const entry = level.rows[index];
  if (!entry?.enabled) return;
  if (entry.item.items) {
    clearTimeout(submenuTimer);
    const sub = levels[level.depth + 1] ?? openSubmenu(level, index);
    if (sub) activate(sub, sub.rows.findIndex(r => r.enabled), false);
    return;
  }
  // The macOS blink: the chosen row flashes once before the menu goes.
  const { row } = entry;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.classList.remove("active");
  setTimeout(() => row.classList.add("active"), reduce ? 0 : 70);
  setTimeout(() => {
    closeMenu();
    entry.item.action?.();
  }, reduce ? 0 : 150);
}

function onKey(e) {
  const level = levels.at(-1);
  if (!level) return;
  const step = delta => {
    const n = level.rows.length;
    // With nothing highlighted, Down starts at the top and Up at the bottom.
    const from = level.active >= 0 ? level.active : delta > 0 ? -1 : 0;
    for (let i = 1; i <= n; i++) {
      const next = (from + delta * i + n * 2) % n;
      if (level.rows[next].enabled) return activate(level, next, false);
    }
  };
  switch (e.key) {
    case "ArrowDown": step(1); break;
    case "ArrowUp": step(-1); break;
    case "ArrowRight": if (level.rows[level.active]?.item.items) choose(level, level.active); break;
    case "ArrowLeft":
      if (level.depth > 0) {
        levels.pop().el.remove();
        report();
      }
      break;
    case "Enter": case " ": choose(level, level.active); break;
    case "Escape": closeMenu(); break;
    case "Tab": break;
    default: return;
  }
  e.preventDefault();
  e.stopPropagation();
}

// The union of all open panels, in window pixels.
function report() {
  if (!hooks) return;
  const rects = levels.map(l => l.el.getBoundingClientRect());
  if (!rects.length) return hooks.onregion(null);
  const x = Math.min(...rects.map(r => r.left)), y = Math.min(...rects.map(r => r.top));
  const right = Math.max(...rects.map(r => r.right)), bottom = Math.max(...rects.map(r => r.bottom));
  hooks.onregion([x, y, right - x, bottom - y]);
}

window.addEventListener("pointerdown", e => {
  if (levels.length && !e.target.closest(".mac-menu")) closeMenu();
}, true);
window.addEventListener("blur", closeMenu);
