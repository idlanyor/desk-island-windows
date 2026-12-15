# Desk Island

A Dynamic Island–style status panel and Spotlight-style launcher for Windows, built with [Tauri 2](https://tauri.app) (Rust + plain HTML/CSS/JS).

The island hides above the top edge of the screen and drops down when you rest the mouse at the top centre. It peeks briefly on its own for notifications, prayer reminders, new songs and volume changes.

<p align="center">
  <img src="docs/screenshots/panel.png" width="700" alt="Desk Island panel: clock, weather, system meters, calendar with holidays, now playing, prayer times, clipboard history and shortcuts">
</p>

<p align="center">
  <img src="docs/screenshots/peek.png" width="380" alt="A notification peeking from the top of the screen">
</p>

## Windows Dock

[Download the latest Windows installer](https://github.com/idlanyor/desk-island-windows/releases/latest).
The Dock is modelled on the macOS Dock and hides the primary Windows taskbar by default while Desk Island runs. Icons magnify around the pointer, running apps get a dot, and an app's icon bounces while it launches. Hover over a running application to preview its windows.

- **Edit by dragging.** Drag apps, files or folders from Explorer onto the Dock to pin them (shortcuts are copied, as the Windows taskbar does). Drag icons sideways to reorder them, or up and out of the Dock to remove them. Drop a document on an app to open it with that app.
- **Stacks.** The Downloads stack and any pinned folder open as a grid of their newest files.
- **Recycle Bin.** Drop files on it to recycle them; it shows whether it is full and can be emptied from its menu.
- **Badges.** Apps with notifications waiting in the Windows notification center show a count.
- **Menus.** Right-click an app for its windows and Quit, or the bar for magnification, auto-hide, position and icon size.
- **Hot corners.** Optional actions for each corner of the main display, such as Task View or showing the desktop.

The clock sits at the bottom left and the status icons at the bottom right, straight on the wallpaper; their text turns dark over a bright wallpaper. Click the status icons for Windows quick settings (Win + A), scroll over them to change the volume, or right-click them for notifications and the hidden taskbar's tray.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/calendar.png" alt="Month view with the day-detail card for 25 December"></td>
    <td width="50%"><img src="docs/screenshots/launcher-calc.png" alt="Launcher calculating 15% of 250000"><br><br><img src="docs/screenshots/launcher.png" alt="Launcher finding the Wi-Fi settings command"></td>
  </tr>
  <tr>
    <td align="center">Calendar: national holidays and a day-detail card</td>
    <td align="center"><code>Alt + Space</code> launcher: calculator, commands, apps, files, web</td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/settings.png" alt="Settings window, appearance tab with accent colours and island backgrounds"></td>
  </tr>
  <tr>
    <td colspan="2" align="center">Settings: location, prayer method, calendars, panel modules, theme</td>
  </tr>
</table>

## Features

**Panel**
- Clock with time-of-day icon (pagi / siang / sore / malam), date, and weather ([Open-Meteo](https://open-meteo.com), no API key)
- System meters: CPU (with history), RAM, disk activity, GPU, network up/down
- Connection status (Wi-Fi name + signal / Ethernet / offline) and battery on laptops
- Calendar: week strip that expands to a month view, Indonesian national holidays, your own calendars via iCal (.ics) links such as Google Calendar's secret address, agenda, and a day-detail card with events and that day's prayer times
- Prayer times calculated locally (Kemenag, MWL, Egypt, ISNA, Umm al-Qura or custom angles) with reminders and optional adzan sound
- Now playing (any app in the Windows media controls) with artwork, progress, prev / play-pause / next, and a volume slider
- Windows notifications mirrored as peeks, with history
- Clipboard history (memory only; password-manager copies are ignored)
- App shortcuts

**Launcher — `Alt + Space`**
- Installed apps (including Microsoft Store apps), files and folders in your user folders
- Calculator (`15% dari 250000`, `(2+3)^2`, `1.250.000 * 2`) and unit conversion (`5 km ke mil`, `30 c to f`, `2 gb ke mb`)
- Quick commands (lock screen, Wi-Fi / Bluetooth / sound / display settings, Recycle Bin, Task Manager …)
- Web search (Google, YouTube) and opening URLs
- Frequently opened results rank higher

Everything is configurable in the Settings window (tray icon → *Pengaturan…*, or the gear in the panel). The UI is in Indonesian.

## Requirements

- Windows 10 1809+ or Windows 11 (uses WebView2, Windows media/notification/performance APIs)
- To build: [Rust](https://rustup.rs), Node.js, and the MSVC build tools (C++ workload + Windows SDK). See Tauri's [prerequisites](https://tauri.app/start/prerequisites/).

## Develop & build

```sh
npm install
npm run dev     # run with hot reload of the frontend
npm run build   # release build + NSIS installer in src-tauri/target/release/bundle/nsis/
```

Note: the debug executable in `src-tauri/target/debug/` only works while `npm run dev` is running (it loads the UI from the dev server). Use the installer for everyday use.

**Demo mode** — for screenshots, start with the environment variable `DESK_ISLAND_DEMO=1` (PowerShell: `$env:DESK_ISLAND_DEMO = "1"; npm run dev`). The island then shows sample music, notifications, clipboard entries and network status instead of your own, skips your personal calendars, and the settings window's "Tampilkan island" button pops a sample notification.

## Where things are stored

`%APPDATA%\app.deskisland.desktop\`
- `settings.json` — all settings (including any iCal links you add)
- `shortcuts.json` — panel and Dock shortcuts
- `pinned\` — copies of shortcuts dragged onto the Dock
- `search-usage.json` — how often launcher results were opened (for ranking)
- `adzan.mp3` — optional; put your own file here to play it at prayer times

Notifications are read from the local Windows notification database (read-only). Clipboard history is never written to disk.

## License

[MIT](LICENSE)

## Project layout

```
src/                 frontend (no bundler)
  main.js            island panel
  search.*           launcher window
  settings.*         settings window
  calc.js ics.js prayer.js icons.js settings-defaults.js
src-tauri/src/       Rust backend
  main.rs            windows, tray, hover tracking
  stats.rs           CPU/RAM/disk/GPU/network, battery, connection
  media.rs           now playing + volume
  notif.rs           Windows notification mirroring
  clip.rs            clipboard watcher
  search.rs          launcher index & ranking
  config.rs shell.rs web.rs
```
