# ORBIT Performance Baseline (WebView2 / Tauri)

- **Date:** 2026-12-06
- **Scenario:** Idle, compact island state (Windows desktop, Tauri v2 + React + WebView2)
- **App identifier:** `com.orbit.island`

## Measured Idle Memory Baseline

| Process Group | ProcessCount | WorkingSetMB | PrivateMB |
|---|---:|---:|---:|
| `orbit.exe` | 1 | 25.3 | 23.2 |
| `msedgewebview2` (`com.orbit.island`) | 7 | 240.1 | 384.5 |
| **Total (`orbit`)** | **8** | **265.4** | **407.7** |

> [!NOTE]
> The 7 `msedgewebview2.exe` processes owned by ORBIT are isolated by matching `CommandLine` against `com.orbit.island` so WebView2 processes belonging to other desktop applications are excluded.

## How to Run `scripts/measure-memory.ps1`

Measure the running ORBIT (Tauri + WebView2) process tree:

```powershell
.\scripts\measure-memory.ps1
# or explicitly:
.\scripts\measure-memory.ps1 -Target orbit
```

Measure the native spike (`orbit-native-spike.exe`):

```powershell
.\scripts\measure-memory.ps1 -Target spike
# or explicitly by process name:
.\scripts\measure-memory.ps1 -ProcessName orbit-native-spike
```

Measure any custom process name:

```powershell
.\scripts\measure-memory.ps1 -ProcessName <process-name>
```
