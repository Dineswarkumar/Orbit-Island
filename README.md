# ORBIT Island

**A Liquid Glass Dynamic Island companion for Windows 11.**

[![Version](https://img.shields.io/badge/Version-v3.3.10-00d4ff)](https://github.com/Dineswarkumar/Orbit-Island/releases)
[![Windows 11](https://img.shields.io/badge/Platform-Windows%2011-0078D4?logo=windows&logoColor=white)](https://www.microsoft.com/windows/windows-11)
[![Rust](https://img.shields.io/badge/Rust-1.90%2B-orange?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8D8?logo=tauri)](https://tauri.app/)
[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

ORBIT is a compact desktop overlay built with **Rust, Tauri 2, React, and TypeScript**. It brings Windows notifications, live media controls, a focus timer, calendar tasks, a persistent file & text shelf with local LAN drop sharing, and real-time hardware telemetry into a floating Liquid Glass island at the top of your screen.

<p align="center">
  <img src="docs/screenshots/compact-pill.png" width="300" alt="ORBIT Island v3.3.10 compact pill showing time and weather" />
</p>

**Download:** [Get releases from GitHub Releases](https://github.com/Dineswarkumar/Orbit-Island/releases)

> **Source status:** The repository is at **v3.3.10** (release installers can also be built locally from source with `npm run tauri -- build`).

---

## What's New in v3.3.10

- **Memory & Performance Optimization:** Added WebView2 GPU tile/raster memory limits, background working-set trimming, idle live-backdrop pausing, and lazy loading for heavy Liquid Glass shader layers.
- **Refined Liquid Glass UI & Smooth Transitions:** Upgraded glass refraction, specular borders, and fluid view transitions with crisp text legibility across light, bright, and dark wallpapers.
- **App-Grouped Notification Center & Hover Previews:**
  - Notifications group cleanly by originating app with **normalized, consistent app icons** and **app-colored headings**.
  - Responsive hover preview cards adapt cleanly to longer message bodies with **View** and non-destructive **Dismiss** controls.
  - Automatic detection and one-click copy for **OTP codes** and **clickable links**, plus **Open**, **Clear all**, and **Dismiss** footer actions.
- **Custom Circular Clock Focus Timer:** Replaced static `25m` / `45m` buttons with a custom interactive **hours → minutes circular dial picker** alongside quick `5m` and `15m` focus presets.
- **Upgraded Persistent Shelf & LAN Drop Share:**
  - Filter staged items across **All**, **Files**, **Links**, and **Text** with per-item **Copy**, **Open**, and **Remove** buttons plus drag-out support.
  - Added **LAN Drop Share** in the drag-and-drop tray to host dropped files locally over Wi-Fi/LAN with an instant **QR code** and URL.
- **Enhanced Media & Hardware Telemetry:**
  - Added **Favorite** and **Shuffle** controls in the media view, improved cover art fallback, and click-to-focus redirection to the playing app or browser.
  - Enlarged, color-differentiated quick utility indicators (**Wi-Fi**, **Bluetooth**, **Location**, **Hotspot**, **Airplane Mode**) and **Battery** charging/level states alongside one-click **RAM Boost**.

---

## Interface Showcase (v3.3.10)

| Compact Pill | Home & Focus Timer |
| :---: | :---: |
| <img src="docs/screenshots/compact-pill.png" width="420" alt="ORBIT v3.3.10 compact pill with time and weather" /> | <img src="docs/screenshots/home-focus.jpg" width="420" alt="ORBIT v3.3.10 expanded home view with Shelf, Notifications, Settings, and Focus presets" /> |

| Notification Hover Preview | Grouped Notification Center |
| :---: | :---: |
| <img src="docs/screenshots/notification-preview.jpg" width="420" alt="ORBIT v3.3.10 notification hover preview with app icon, colored title, View and Dismiss buttons" /> | <img src="docs/screenshots/notifications-expanded.jpg" width="420" alt="ORBIT v3.3.10 grouped notification center with app tabs and action footer" /> |

| Persistent File & Text Shelf | Calendar & Tasks |
| :---: | :---: |
| <img src="docs/screenshots/file-shelf.jpg" width="420" alt="ORBIT v3.3.10 Shelf view with All, Files, Links, and Text tabs and per-item actions" /> | <img src="docs/screenshots/calendar-schedule.jpg" width="420" alt="ORBIT v3.3.10 monthly calendar with event highlights and Task view" /> |

| Hardware Monitor & Quick Status | ORBIT Control Center (Settings) |
| :---: | :---: |
| <img src="docs/screenshots/hardware-monitor.jpg" width="420" alt="ORBIT v3.3.10 hardware telemetry, RAM Boost, network speeds, battery, and radio status icons" /> | <img src="docs/screenshots/settings-control-center.jpg" width="420" alt="ORBIT v3.3.10 Settings window showing placement, time format, edge gap, and compact slot options" /> |

---

## Core Features

- **Notification Hub:** Real-time Windows notification listener with app grouping, hover previews, OTP/link extraction, app switching on Open, privacy scopes, and non-destructive local dismiss.
- **Media Island:** Windows Media Session (SMTC) integration with album art, live audio spectrum visualizer, playback/shuffle/favorite controls, and click-to-focus source app.
- **Focus & Calendar:** Quick focus presets, custom circular dial timer, monthly calendar view, task reminders, and `.ics` / `.csv` schedule import.
- **File Shelf & Drop Tray:** Drag files, links, or text snippets onto the island to copy, launch via **Windows Share**, send to **OneDrive** / custom web apps, share over **LAN via QR code**, or keep in a persistent Shelf across restarts.
- **Hardware & Quick Status:** Live **CPU**, **GPU**, **RAM** (with one-click **RAM Boost** working-set trim), **Disk**, **Network**, and **Battery** status plus **Wi-Fi**, **Bluetooth**, **Location**, **Hotspot**, and **Airplane Mode** indicators.
- **Control Center & Customization:** Dedicated `ORBIT Settings` window for **System / Light / Dark / Sync** themes, island screen alignment, top edge gap (`1px–15px`), expand-on-click vs. hover, fullscreen auto-hide, tray toggle, right-slot modes (**Weather**, **3D ORBIT**, **Windows**, **Apple**), and global hotkeys.

---

## Architecture & Tech Stack (Rust + Tauri 2)

- **Rust Core (`src-tauri/src`):** Native Windows 11 APIs (WinRT notifications, SMTC media sessions, real-time audio spectrum DSP, hardware/battery/radio telemetry, SQLite File Shelf, local LAN HTTP/QR share server, icon normalization, and working-set RAM trimming) with supervised panic recovery and zero Electron overhead.
- **Tauri 2 + React/TypeScript UI (`src`):** Lightweight WebView2 shell rendering the Liquid Glass interface, animations, circular focus timer, and Settings Control Center over typed IPC commands.

---

## Requirements

- **OS:** Windows 11
- **Runtime:** Microsoft Edge WebView2 Runtime
- **For building from source:** Node.js 18+, Rust 1.90+, and Microsoft C++ Build Tools

---

## Run from Source

From the repository root:

```powershell
npm ci
npm run tauri -- dev
```

Build the frontend bundle:

```powershell
npm run build
```

Run the Rust unit and security test suite:

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Build the Windows NSIS release installer:

```powershell
npm run tauri -- build
```

Generated release artifacts are written under:
- `src-tauri/target/release/orbit.exe`
- `src-tauri/target/release/bundle/nsis/`

---

## Privacy & Security Notes

- Notification reading, media controls, and hardware/activity telemetry run locally using Windows APIs.
- Weather requests only run when a weather right-slot / weather integration is enabled.
- Dangerous executable extensions are blocked from direct launch in the File Shelf, and path validation rejects traversal/UNC/device-namespace inputs.
- Pinned web destinations open manually in your browser; ORBIT never uploads Shelf items automatically.

---

## Project Layout

- `.github/workflows` — CI build and test workflows
- `src` — React, TypeScript, and Liquid Glass UI components
- `src-tauri/src` — Rust backend, Windows API integrations, and Tauri IPC commands
- `docs/screenshots` — Current ORBIT v3.3.10 interface screenshots
- `scripts` — Memory measurement and release checksum scripts
- `site` — Project landing page

---

## License

ORBIT is distributed under the [MIT License](LICENSE).
