# Notification Icons & Activation Support Matrix (ORBIT v3.3.0)

## 1. Icon Resolution Pipelines
| Source Kind | Pipeline Order | Transport |
| :--- | :--- | :--- |
| **Native Apps & Installed PWAs (`_crx_`)** | 1. `AppDisplayInfo::GetLogo` (validated non-blank PNG) -> 2. `shell:AppsFolder\<AUMID>` (`IShellItemImageFactory::GetImage`) -> 3. Running process `.exe` icon -> 4. Exact service mark / monogram avatar | Short `iconKey` (`native:<hash>`) fetched lazily via `get_notification_icon` (no base64 in 1s snapshots) |
| **Browser Web Apps** | 1. Curated inline SVG brand table (`claude`, `gemini`, `chatgpt`, `perplexity`, `whatsapp`, `discord`, `telegram`, `gmail`, `outlook`, `slack`, `teams`, `notion`, `linear`, ...) -> 2. WinRT `HttpClient` favicon cached at `%LOCALAPPDATA%\orbit\web-icons\<host>.png` (skipped in Privacy Mode) -> 3. Monogram avatar + corner browser badge (`Chrome`, `Brave`, `Edge`, `Firefox`) | Inline SVG or `iconKey` (`web:<host>`) |

## 2. Click-to-Open Tiers & Windows Listener Limits
Windows `UserNotificationListener` is a read/dismiss API—it does **not** expose toast activation payloads (`launch` arguments) to unpackaged Win32 listeners. Chat-level targeting is therefore best-effort across three bounded tiers (`<= 1200 ms` total UIA budget):

| Tier | Mechanism | When It Works |
| :--- | :--- | :--- |
| **T1 (`TitleMatch`)** | Window or browser tab title contains normalized sender/channel | Discord channels (`#general - Discord`), single-chat windows, web tabs showing sender |
| **T2 (`UiAutomation`)** | `IUIAutomation` searches `ListItem` / `TreeItem` / `Button` elements in the focused app/tab and invokes `SelectionItemPattern` / `InvokePattern` | WhatsApp Desktop/Web, Discord, Telegram when the chat row is rendered in the UIA tree |
| **T3 (`DeepLink`)** | `whatsapp://send?phone=<digits>` only when the toast title is a valid 7–15 digit phone number | Closed WhatsApp Desktop with numeric sender title (never invents fake IDs for named contacts) |

Web notifications (`sourceKind == "web"`) **never** launch native apps (`shell:AppsFolder` or `whatsapp:` / `discord:` URIs); if no matching tab exists, they open `https://<originHost>` directly in the originating browser executable from Windows `App Paths`.

## 3. QA Verification Matrix (Manual Smoke Checklist)
| Source | Icon Path | Opens Right App/Browser | Right Tab | Right Chat (Best-Effort) | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| WhatsApp Desktop (Store/MSIX) | Windows `GetLogo` / `AppsFolder` | Native WhatsApp window | n/a | T1 / T2 UIA row / T3 phone | Ready for live QA |
| WhatsApp Web (Chrome / Brave / Edge) | Web SVG + browser badge | Originating browser only | UIA tab match (`whatsapp`) | T2 UIA row | Ready for live QA |
| Discord Desktop | Windows `AppsFolder` / `.exe` | Native Discord window | n/a | T1 channel title / T2 UIA | Ready for live QA |
| Discord Web | Web SVG + browser badge | Originating browser only | UIA tab match (`discord`) | T1 / T2 UIA row | Ready for live QA |
| Claude Web (`claude.ai`) | Web SVG + browser badge | Originating browser only | UIA tab match (`claude`) | n/a | Ready for live QA |
| Gemini Web (`gemini.google.com`) | Web SVG + browser badge | Originating browser only | UIA tab match (`gemini`) | n/a | Ready for live QA |
| Telegram Desktop | Windows `AppsFolder` / `.exe` | Native Telegram window | n/a | T2 UIA row | Ready for live QA |
| Gmail Web (`mail.google.com`) | Web SVG + browser badge | Originating browser only | UIA tab match (`gmail`) | n/a | Ready for live QA |
| Unknown Win32 / Web Site | `.exe` icon or site favicon | Native exe or `https://<host>` | UIA host match | n/a | Ready for live QA |
