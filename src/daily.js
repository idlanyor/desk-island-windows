const { invoke, Channel } = window.__TAURI__.core;
const byId = id => document.getElementById(id);
const basename = path => path.split(/[\\/]/).pop();

function node(tag, text, className = "") {
  const item = document.createElement(tag);
  item.textContent = text;
  item.className = className;
  return item;
}

function button(text, action) {
  const item = node("button", text);
  item.onclick = action;
  return item;
}

function initNotes() {
  const key = "quick-notes-v1";
  const input = byId("noteText");
  const status = byId("noteStatus");
  const list = byId("noteList");
  let notes = JSON.parse(localStorage.getItem(key) || "[]");
  if (!notes.length) notes = [""];
  let current = 0;

  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(notes));
      status.textContent = "Tersimpan di perangkat";
    } catch {
      status.textContent = "Gagal menyimpan. Salin catatan sebelum menutup.";
    }
  }

  function select(index) {
    current = index;
    input.value = notes[index];
    list.replaceChildren();
    notes.forEach((text, i) => {
      const tab = button(title(text), () => select(i));
      tab.setAttribute("aria-pressed", String(i === current));
      list.append(tab);
    });
    list.children[index].scrollIntoView({ block: "nearest" });
    input.focus();
  }

  function title(text) {
    return text.trim().split(/\r?\n/, 1)[0].slice(0, 80) || "Tanpa judul";
  }

  input.oninput = () => {
    notes[current] = input.value;
    list.children[current].textContent = title(input.value);
    save();
  };
  byId("addNote").onclick = () => {
    const empty = notes.indexOf("");
    if (empty < 0) notes.unshift("");
    select(Math.max(0, empty));
  };
  byId("copyNote").onclick = async () => {
    if (input.value && await invoke("set_clipboard", { text: input.value })) status.textContent = "Disalin ✓";
  };
  byId("deleteNote").onclick = () => {
    if (notes[current] && !confirm("Hapus catatan ini?")) return;
    notes.splice(current, 1);
    if (!notes.length) notes.push("");
    select(Math.min(current, notes.length - 1));
    save();
  };
  return () => select(current);
}

function size(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  return (bytes / 1024 ** index).toFixed(index ? 1 : 0) + " " + units[index];
}

function initTransfers(resize, notify, updatePeek) {
  const copies = new Set();
  let downloads = [];
  const history = [];

  function finish(item) {
    history.unshift(item);
    if (history.length > 12) history.pop();
    notify({ app: "Live Activities", title: item.label, body: basename(item.path) });
  }

  function draw() {
    const active = [...copies, ...downloads];
    updatePeek(active[0]);
    byId("liveCount").textContent = active.length || "";
    if (byId("dailyLive").hidden) return;
    const list = byId("transfers");
    list.replaceChildren();
    byId("clearLive").hidden = !history.length;
    for (const item of [...active, ...history]) {
      const row = node("div", "", "daily-row");
      const info = node("div", "", "transfer-info");
      info.append(node("strong", basename(item.path)), node("span", item.label));
      if (item.percent != null) {
        const progress = document.createElement("progress");
        progress.max = 100;
        progress.value = item.percent;
        progress.setAttribute("aria-label", basename(item.path));
        info.append(progress);
      }
      row.append(info);
      if (item.finished) row.append(button("Lihat folder", () => revealFile(item.path)));
      list.append(row);
    }
    if (!list.children.length) list.append(node("p", "Salinan dari File Shelf dan unduhan browser di folder Downloads akan muncul di sini.", "daily-help"));
    resize();
  }

  async function copy(path, folder) {
    const item = { path, label: "Menyalin…", percent: 0 };
    copies.add(item);
    draw();
    const progress = new Channel();
    progress.onmessage = ([done, total]) => {
      item.percent = total ? Math.min(100, Math.floor(done / total * 100)) : 100;
      item.label = "Menyalin · " + size(done) + " / " + size(total) + " · " + item.percent + "%";
      draw();
    };
    try {
      const target = await invoke("copy_item", { source: path, folder, progress });
      finish({ path: target, label: "Selesai disalin", finished: true });
    } catch (error) {
      finish({ path, label: "Gagal menyalin · " + error });
    } finally {
      copies.delete(item);
      draw();
    }
  }

  async function poll() {
    try {
      const previous = downloads.map(item => item.path);
      const result = await invoke("download_status", { previous });
      downloads = [];
      for (const item of result) {
        if (item.finished) {
          finish({ ...item, label: "Unduhan selesai · " + size(item.bytes) });
        } else {
          if (!previous.includes(item.path)) notify({ app: "Live Activities", title: "Unduhan terdeteksi", body: basename(item.path) });
          downloads.push({ ...item, label: "Mengunduh · " + size(item.bytes) });
        }
      }
      if (previous.length || result.length) draw();
    } catch {
      downloads = [];
      draw();
    } finally {
      setTimeout(poll, 2500);
    }
  }
  byId("clearLive").onclick = () => {
    history.length = 0;
    draw();
  };
  poll();
  return { copy, draw, current: () => copies.values().next().value || downloads[0] };
}

async function revealFile(path) {
  const ok = await invoke("launch", { path: "explorer.exe", args: '/select,"' + path + '"' });
  if (!ok) byId("dailyError").textContent = "Gagal membuka lokasi file.";
}

export function initDaily({ resize, reveal, hold, notify, updatePeek }) {
  const notes = initNotes();
  const transfers = initTransfers(resize, notify, updatePeek);
  const views = { shelf: byId("dailyShelf"), notes: byId("dailyNotes"), live: byId("dailyLive") };
  const shelf = new Set();
  const error = byId("dailyError");
  let view = null;
  let busy = false;
  let dragging = false;

  function show(next) {
    view = next;
    error.textContent = "";
    byId("expanded").classList.toggle("daily-open", !!view);
    byId("dailyClose").hidden = !view;
    for (const [name, panel] of Object.entries(views)) panel.hidden = name !== view;
    for (const tab of document.querySelectorAll("#daily [data-view]")) {
      tab.setAttribute("aria-pressed", String(tab.dataset.view === view));
    }
    if (view === "notes") notes();
    if (view === "live") transfers.draw();
    if (view === "shelf") drawShelf();
    hold(busy || (view === "notes" && document.hasFocus()));
    resize();
  }

  async function choose(path) {
    busy = true;
    hold(true);
    try {
      const picked = await invoke("plugin:dialog|open", {
        options: { directory: !!path, multiple: !path, title: path ? "Salin ke folder" : "Tambah ke File Shelf" },
      });
      if (!picked) return;
      if (path) {
        show("live");
        transfers.copy(path, picked);
      } else {
        addFiles(picked);
      }
    } catch (err) {
      error.textContent = String(err);
    } finally {
      busy = false;
      hold(false);
      resize();
    }
  }

  function drawShelf() {
    const list = byId("shelfFiles");
    list.replaceChildren();
    byId("shelfCount").textContent = shelf.size || "";
    if (!shelf.size) list.append(button("Lepas file di sini atau klik untuk memilih", () => choose()));
    for (const path of shelf) {
      const row = node("div", "", "daily-row");
      const file = button(basename(path), () => revealFile(path));
      file.title = path;
      file.className = "shelf-file";
      file.onpointerdown = event => {
        if (event.button !== 0) return;
        file.setPointerCapture(event.pointerId);
        file.onpointermove = async move => {
          if (!(move.buttons & 1) || Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 6) return;
          file.onpointermove = null;
          file.releasePointerCapture(event.pointerId);
          dragging = true;
          hold(true);
          try {
            await invoke("drag_item", { path });
          } catch (err) {
            error.textContent = String(err);
            resize();
          } finally {
            dragging = false;
            hold(false);
          }
        };
      };
      file.onlostpointercapture = () => { file.onpointermove = null; };
      const remove = button("×", () => {
        shelf.delete(path);
        drawShelf();
      });
      remove.title = "Keluarkan dari Shelf";
      row.append(file, button("Salin ke…", () => choose(path)), remove);
      list.append(row);
    }
    resize();
  }

  function addFiles(paths) {
    for (const path of paths) shelf.add(path);
    show("shelf");
  }

  window.__TAURI__.webview.getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (dragging) return;
    const inside = payload.type === "enter" || payload.type === "over";
    byId("daily").classList.toggle("drop-ready", inside);
    if (payload.type === "enter" || payload.type === "drop") {
      reveal();
      if (payload.type === "drop") addFiles(payload.paths);
      else show("shelf");
    }
  });
  for (const tab of document.querySelectorAll("#daily [data-view]")) {
    tab.onclick = () => show(view === tab.dataset.view ? null : tab.dataset.view);
  }
  byId("dailyClose").onclick = () => show(null);
  byId("pickFiles").onclick = () => choose();
  window.addEventListener("blur", () => hold(busy || dragging));
  window.addEventListener("focus", () => hold(busy || dragging || view === "notes"));
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && view) show(null);
  });
  return { show, current: transfers.current };
}
