# ORBIT Island

**A glanceable desktop companion for Windows 11.**

[![Latest release](https://img.shields.io/badge/Latest%20release-v3.3.6-2ea44f)](https://github.com/Dineswarkumar/Orbit-Island/releases/latest)
[![Windows 11](https://img.shields.io/badge/Platform-Windows%2011-0078D4?logo=windows&logoColor=white)](https://www.microsoft.com/windows/windows-11)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8D8?logo=tauri)](https://tauri.app/)
[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

ORBIT is a compact desktop overlay built with Rust, Tauri, React, and TypeScript. It brings notifications, media controls, timers, calendar events, file staging, and system status into one expandable island at the top of the screen.

**Download:** [Get the latest published release from GitHub Releases](https://github.com/Dineswarkumar/Orbit-Island/releases/latest).

> **Release status:** v3.3.6 is the latest published release. This repository includes follow-up source changes that have not been published as a newer installer. Use the Releases page for the supported download.

## Features

- **Notifications:** View grouped Windows notifications, control previews, and choose notification privacy behavior.
- **Media:** Control the active Windows media session and view a live audio spectrum.
- **Focus and calendar:** Use a focus timer, reminders, and a local calendar with event import.
- **File Shelf:** Stage files, links, and text snippets. Keep a path reference or make a managed copy.
- **Windows integration:** Use the Windows Share panel, media controls, tray controls, and camera and microphone activity indicators.
- **System status:** View CPU, GPU, memory, storage, network, and battery information when available.
- **Appearance and shortcuts:** Choose themes, adjust the island, and use global keyboard shortcuts.
- **Optional weather:** Weather lookup is optional and can be enabled in Settings.

## Latest release: v3.3.6

This release focuses on reliability, privacy, and a cleaner daily workflow.

- Added notification privacy scopes, with a migration that preserves existing privacy settings.
- Simplified notification and Shelf controls; Shelf storage mode is now in the add menu.
- Made live backdrop sampling sequential and less frequent while idle to avoid overlapping captures.
- Reused the in-memory configuration for notification polling instead of reopening the settings file every second.
- Kept panic recovery available to supervised background workers in release builds.

For the installer and full release history, see [GitHub Releases](https://github.com/Dineswarkumar/Orbit-Island/releases).

## Screenshots

These screenshots show an earlier interface version; current controls may differ.

| Home | Notifications |
| :---: | :---: |
| <img src="docs/screenshots/liquid-glass-home-light.png" width="420" alt="ORBIT home island in light theme" /> | <img src="docs/screenshots/liquid-glass-notification-expanded.png" width="420" alt="Expanded ORBIT notification view" /> |

| Calendar | Dark theme |
| :---: | :---: |
| <img src="docs/screenshots/liquid-glass-calendar.png" width="420" alt="ORBIT calendar view" /> | <img src="docs/screenshots/liquid-glass-home-dark.png" width="420" alt="ORBIT home island in dark theme" /> |

## Requirements

- Windows 11
- WebView2 Runtime
- For development: Node.js 18 or later, Rust 1.90 or later, and the Microsoft C++ Build Tools

## Run from source

From the repository root:

    npm ci
    npm run tauri -- dev

Build the frontend:

    npm run build

Run the Rust test suite:

    cargo test --locked --manifest-path src-tauri/Cargo.toml

Build a Windows release installer:

    npm run tauri -- build

The installer is written under:

    src-tauri/target/release/bundle/nsis/

## Privacy notes

- Notification access and activity indicators use Windows APIs on the local device.
- Weather requests are made only when weather is enabled.
- ORBIT does not monitor the clipboard in the background.
- Files sent to a pinned website are staged in the Shelf and opened for manual upload; ORBIT does not attach them to a website automatically.

## Project layout

- .github/workflows — CI checks
- src — React interface
- src-tauri/src — Rust and Windows integrations
- docs/screenshots — Interface screenshots
- site — Project website
- native-spike — Standalone native UI experiment

## License

ORBIT is distributed under the [MIT License](LICENSE).
