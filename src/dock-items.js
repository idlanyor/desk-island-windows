// Keep pinned shortcuts in user order. Group other windows by executable
// and retain their order when switching focus changes the Windows Z order.
export const key = path => path.replaceAll("/", "\\").toLowerCase();

export function dockItems(pins, running, previous, showRunning) {
  const byPath = new Map(running.map(app => [key(app.path), app]));
  const pinned = new Set();
  const items = pins.map(pin => {
    const target = pin.target || pin.path;
    const match = byPath.get(key(target)) || (!/[\\/:]/.test(target) &&
      running.find(app => key(app.path).endsWith("\\" + key(target))));
    if (match) pinned.add(key(match.path));
    return { ...pin, target, count: match?.count || 0, focused: !!match?.focused };
  });
  if (!showRunning) return items;
  const order = new Set([...previous.filter(s => s.temporary).map(s => key(s.path)), ...byPath.keys()]);
  for (const id of order) {
    const app = byPath.get(id);
    if (!app || pinned.has(id)) continue;
    const name = app.path.split("\\").pop().replace(/\.exe$/i, "");
    items.push({ ...app, name, target: app.path, temporary: true });
  }
  return items;
}

// Vertical rhythm of the macOS-style bar: a little air above the icon and
// room below it for the running dot. Shared by the Dock, previews and controls.
export function metrics(size) {
  const top = Math.round(size * 0.08) + 2;
  const lift = top + 3;
  return { top, lift, bar: size + top + lift };
}
