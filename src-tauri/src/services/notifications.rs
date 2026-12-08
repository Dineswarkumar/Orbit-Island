use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationAction {
    pub id: String,
    pub label: String,
    pub is_supported: bool,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum NotificationSourceKind {
    #[default]
    Native,
    Web,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationMessageEntry {
    pub id: u32,
    pub title: String,
    pub body: String,
    pub timestamp_ms: u64,
    pub is_critical: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationItem {
    pub id: u32,
    pub app_name: String,
    pub app_id: String,
    pub title: String,
    pub body: String,
    pub timestamp_ms: u64,
    pub is_critical: bool,
    pub count: u32,
    pub actions: Vec<NotificationAction>,
    pub app_icon: Option<String>,
    #[serde(default)]
    pub underlying_ids: Vec<u32>,
    #[serde(default)]
    pub messages: Vec<NotificationMessageEntry>,
    #[serde(default)]
    pub source_kind: NotificationSourceKind,
    #[serde(default)]
    pub origin_host: Option<String>,
    #[serde(default)]
    pub web_service: Option<String>,
    #[serde(default)]
    pub icon_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSnapshot {
    pub access_status: String, // "allowed", "denied", "unspecified", "unsupported"
    pub active_notification: Option<NotificationItem>,
    pub notifications: Vec<NotificationItem>,
    pub overflow_count: usize,
    pub total_count: usize,
}

impl Default for NotificationSnapshot {
    fn default() -> Self {
        Self {
            access_status: "unspecified".to_string(),
            active_notification: None,
            notifications: Vec::new(),
            overflow_count: 0,
            total_count: 0,
        }
    }
}

pub struct NotificationManager {
    is_running: Arc<AtomicBool>,
    last_snapshot: Arc<Mutex<NotificationSnapshot>>,
    dismissed_ids: Arc<Mutex<HashMap<u32, u64>>>,
}

impl NotificationManager {
    pub fn new() -> Self {
        Self {
            is_running: Arc::new(AtomicBool::new(false)),
            last_snapshot: Arc::new(Mutex::new(NotificationSnapshot::default())),
            dismissed_ids: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn start(&self, app: AppHandle) {
        if self.is_running.swap(true, Ordering::SeqCst) {
            return;
        }

        let is_running = self.is_running.clone();
        let snapshot_store = self.last_snapshot.clone();
        let dismissed_store = self.dismissed_ids.clone();

        crate::spawn_supervised_loop("orbit-notifications", move || {
                #[cfg(target_os = "windows")]
                unsafe {
                    windows_sys::Win32::System::Com::CoInitializeEx(
                        std::ptr::null_mut(),
                        windows_sys::Win32::System::Com::COINIT_MULTITHREADED as u32,
                    );
                }

                while is_running.load(Ordering::Relaxed) {
                    let config = crate::current_config(&app);
                    let raw_snapshot =
                        fetch_notifications_internal(&dismissed_store, config.privacy_mode);
                    let snapshot = apply_filtering_and_privacy(raw_snapshot, &config);

                    let changed = {
                        let mut guard = snapshot_store.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                        if *guard != snapshot {
                            *guard = snapshot.clone();
                            true
                        } else {
                            false
                        }
                    };

                    if changed {
                        let _ = app.emit("notification-state-changed", &snapshot);
                    }

                    // Poll every 1000ms
                    std::thread::sleep(Duration::from_millis(1000));
                }

                #[cfg(target_os = "windows")]
                unsafe {
                    windows_sys::Win32::System::Com::CoUninitialize();
                }
        });
    }

    pub fn get_current_snapshot(&self) -> NotificationSnapshot {
        self.last_snapshot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    pub fn find_notification_by_id(&self, id: u32) -> Option<NotificationItem> {
        let snap = self
            .last_snapshot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        snap.notifications
            .iter()
            .find(|n| n.id == id || n.underlying_ids.contains(&id))
            .cloned()
            .or_else(|| {
                snap.active_notification
                    .as_ref()
                    .filter(|n| n.id == id || n.underlying_ids.contains(&id))
                    .cloned()
            })
    }

    pub fn dismiss_notification(&self, id: u32) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let mut dismissed = self.dismissed_ids.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        dismissed.insert(id, now);

        let snapshot = self.last_snapshot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for item in &snapshot.notifications {
            if item.id == id || item.underlying_ids.contains(&id) {
                for &uid in &item.underlying_ids {
                    dismissed.insert(uid, now);
                }
            }
        }
    }

    pub fn dismiss_single_notification(&self, id: u32) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let mut dismissed = self
            .dismissed_ids
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        dismissed.insert(id, now);
    }

    pub fn clear_all(&self) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let current = self.last_snapshot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut dismissed = self.dismissed_ids.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for n in &current.notifications {
            dismissed.insert(n.id, now);
            for &uid in &n.underlying_ids {
                dismissed.insert(uid, now);
            }
        }
    }
}

pub fn get_access_status() -> String {
    #[cfg(target_os = "windows")]
    {
        match windows::UI::Notifications::Management::UserNotificationListener::Current() {
            Ok(listener) => match listener.GetAccessStatus() {
                Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Allowed) => {
                    "allowed".to_string()
                }
                Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Denied) => {
                    "denied".to_string()
                }
                Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Unspecified) => {
                    "unspecified".to_string()
                }
                _ => "unspecified".to_string(),
            },
            Err(e) => {
                log::warn!("UserNotificationListener not available: {e}");
                "unsupported".to_string()
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        "unsupported".to_string()
    }
}

pub async fn request_access_async() -> Result<String, String> {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        {
            unsafe {
                windows_sys::Win32::System::Com::CoInitializeEx(
                    std::ptr::null_mut(),
                    windows_sys::Win32::System::Com::COINIT_MULTITHREADED as u32,
                );
            }

            let result = match windows::UI::Notifications::Management::UserNotificationListener::Current() {
                Ok(listener) => match listener.RequestAccessAsync() {
                    Ok(async_op) => match async_op.join() {
                        Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Allowed) => {
                            Ok("allowed".to_string())
                        }
                        Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Denied) => {
                            Ok("denied".to_string())
                        }
                        Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Unspecified) => {
                            Ok("unspecified".to_string())
                        }
                        Ok(_) => Ok("unspecified".to_string()),
                        Err(e) => Err(format!("RequestAccessAsync failed: {e}")),
                    },
                    Err(e) => Err(format!("Failed to initiate RequestAccessAsync: {e}")),
                },
                Err(e) => Err(format!("UserNotificationListener::Current failed: {e}")),
            };

            unsafe {
                windows_sys::Win32::System::Com::CoUninitialize();
            }

            result
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok("unsupported".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedToast {
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub source_kind: NotificationSourceKind,
    pub origin_host: Option<String>,
    pub web_service: Option<String>,
}

pub fn extract_origin_host(raw: &str) -> Option<String> {
    let mut s = raw
        .trim()
        .trim_matches(|c: char| {
            matches!(
                c,
                '<' | '>' | '"' | '\'' | '(' | ')' | '[' | ']' | ',' | ';' | '·' | '•'
            )
        })
        .trim();

    let lower_prefix = s.to_ascii_lowercase();
    if lower_prefix.starts_with("from ") || lower_prefix.starts_with("via ") {
        let idx = s.find(' ').unwrap_or(0);
        s = s[idx..].trim();
    }

    let lower = s.to_ascii_lowercase();
    let (had_scheme, rest) = if let Some(after) = lower.strip_prefix("https://") {
        (true, after)
    } else if let Some(after) = lower.strip_prefix("http://") {
        (true, after)
    } else {
        (false, lower.as_str())
    };

    let host_and_port = if had_scheme {
        rest.split(['/', '?', '#']).next().unwrap_or("")
    } else {
        rest
    };

    let host = match host_and_port.rsplit_once(':') {
        Some((h, port)) if !port.is_empty() && port.parse::<u16>().is_ok() => h,
        _ => host_and_port,
    };

    let host = host.trim_end_matches('.');
    if host.is_empty()
        || host.len() > 253
        || host.chars().any(char::is_whitespace)
        || !host.contains('.')
        || host.starts_with('.')
        || host.ends_with('.')
        || host.starts_with('-')
        || host.ends_with('-')
    {
        return None;
    }

    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return None;
    }
    for label in &labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return None;
        }
    }

    let tld = labels.last()?;
    let tld_ok = (tld.len() >= 2 && tld.len() <= 18 && tld.bytes().all(|b| b.is_ascii_lowercase()))
        || (tld.len() > 4 && tld.starts_with("xn--"));
    if !tld_ok {
        return None;
    }

    Some(host.to_string())
}

fn is_generic_browser_label(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "chrome"
            | "google chrome"
            | "msedge"
            | "microsoft edge"
            | "edge"
            | "brave"
            | "brave browser"
            | "firefox"
            | "mozilla firefox"
            | "opera"
            | "vivaldi"
            | "arc"
    )
}

pub fn classify_browser_vs_native(raw_app_name: &str, app_id: &str) -> bool {
    let name_lower = raw_app_name.trim().to_ascii_lowercase();
    let id_lower = app_id.trim().to_ascii_lowercase();

    // Installed browser PWAs carry `_crx_` or `!pwa` with the site's own display name;
    // keep them Native so they resolve their Windows Shell icon directly.
    if (id_lower.contains("_crx_") || id_lower.contains("!pwa"))
        && !is_generic_browser_label(&name_lower)
    {
        return false;
    }

    if is_generic_browser_label(&name_lower) {
        return true;
    }

    let id_tokens: Vec<&str> = id_lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    let id_is_browser = id_tokens.iter().any(|t| {
        matches!(
            *t,
            "chrome" | "msedge" | "brave" | "firefox" | "opera" | "vivaldi" | "arc"
        )
    });

    id_is_browser && !id_lower.contains("_crx_")
}

fn host_matches(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

pub fn resolve_web_service(host: &str) -> (String, Option<&'static str>) {
    let h = host.trim().to_ascii_lowercase();
    const CURATED: &[(&str, &str, &str)] = &[
        ("music.youtube.com", "YouTube Music", "youtube_music"),
        ("mail.google.com", "Gmail", "gmail"),
        ("calendar.google.com", "Google Calendar", "google_calendar"),
        ("drive.google.com", "Google Drive", "google_drive"),
        ("docs.google.com", "Google Drive", "google_drive"),
        ("meet.google.com", "Google Meet", "google_meet"),
        ("gemini.google.com", "Gemini", "gemini"),
        ("teams.microsoft.com", "Microsoft Teams", "teams"),
        ("teams.live.com", "Microsoft Teams", "teams"),
        ("outlook.live.com", "Outlook", "outlook"),
        ("outlook.office.com", "Outlook", "outlook"),
        ("outlook.office365.com", "Outlook", "outlook"),
        ("outlook.com", "Outlook", "outlook"),
        ("whatsapp.com", "WhatsApp", "whatsapp"),
        ("discord.com", "Discord", "discord"),
        ("discordapp.com", "Discord", "discord"),
        ("claude.ai", "Claude", "claude"),
        ("anthropic.com", "Claude", "claude"),
        ("chatgpt.com", "ChatGPT", "chatgpt"),
        ("openai.com", "ChatGPT", "chatgpt"),
        ("telegram.org", "Telegram", "telegram"),
        ("t.me", "Telegram", "telegram"),
        ("slack.com", "Slack", "slack"),
        ("youtube.com", "YouTube", "youtube"),
        ("youtu.be", "YouTube", "youtube"),
        ("github.com", "GitHub", "github"),
        ("instagram.com", "Instagram", "instagram"),
        ("linkedin.com", "LinkedIn", "linkedin"),
        ("x.com", "X", "x"),
        ("twitter.com", "X", "x"),
        ("reddit.com", "Reddit", "reddit"),
        ("spotify.com", "Spotify", "spotify"),
        ("perplexity.ai", "Perplexity", "perplexity"),
        ("notion.so", "Notion", "notion"),
        ("notion.site", "Notion", "notion"),
        ("linear.app", "Linear", "linear"),
    ];

    for &(domain, display, key) in CURATED {
        if host_matches(&h, domain) {
            return (display.to_string(), Some(key));
        }
    }

    let stripped = h
        .strip_prefix("www.")
        .or_else(|| h.strip_prefix("web."))
        .or_else(|| h.strip_prefix("app."))
        .or_else(|| h.strip_prefix("m."))
        .unwrap_or(&h);

    let core = stripped.split('.').next().unwrap_or(stripped);
    let mut chars = core.chars();
    let display = match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => h,
    };
    (display, None)
}

pub fn parse_toast_elements(
    raw_app_name: &str,
    app_id: &str,
    elements: &[(String, bool)],
) -> ParsedToast {
    let is_browser = classify_browser_vs_native(raw_app_name, app_id);

    if is_browser {
        let mut attribution: Option<(usize, String)> = None;

        for (idx, (text, is_attr)) in elements.iter().enumerate() {
            if *is_attr
                && let Some(host) = extract_origin_host(text)
            {
                attribution = Some((idx, host));
                break;
            }
        }

        if attribution.is_none()
            && elements.len() >= 2
            && let Some((last_idx, (last_text, _))) = elements
                .iter()
                .enumerate()
                .rev()
                .find(|(idx, (t, _))| *idx >= 1 && !t.trim().is_empty())
            && let Some(host) = extract_origin_host(last_text)
        {
            attribution = Some((last_idx, host));
        }

        if let Some((attr_idx, host)) = attribution {
            let remaining: Vec<String> = elements
                .iter()
                .enumerate()
                .filter(|(idx, (t, _))| *idx != attr_idx && !t.trim().is_empty())
                .map(|(_, (t, _))| t.trim().to_string())
                .collect();

            let (app_name, web_svc) = resolve_web_service(&host);
            let title = remaining.first().cloned().unwrap_or_default();
            let body = if remaining.len() > 1 {
                remaining[1..].join(" · ")
            } else {
                String::new()
            };

            return ParsedToast {
                app_name,
                title,
                body,
                source_kind: NotificationSourceKind::Web,
                origin_host: Some(host),
                web_service: web_svc.map(str::to_string),
            };
        }
    }

    let non_empty: Vec<String> = elements
        .iter()
        .map(|(t, _)| t.trim())
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect();
    let title = non_empty.first().cloned().unwrap_or_default();
    let body = if non_empty.len() > 1 {
        non_empty[1..].join(" · ")
    } else {
        String::new()
    };

    ParsedToast {
        app_name: raw_app_name.to_string(),
        title,
        body,
        source_kind: NotificationSourceKind::Native,
        origin_host: None,
        web_service: None,
    }
}

fn is_priority_notification(app_name: &str, app_id: &str, title: &str, body: &str) -> bool {
    let source = format!("{app_name} {app_id}").to_lowercase();
    let message = format!("{title} {body}").to_lowercase();
    let is_time_or_reminder_app = source.contains("clock")
        || source.contains("windowsalarms")
        || source.contains("calendar")
        || source.contains("reminder");

    if !is_time_or_reminder_app {
        return false;
    }

    ["timer", "alarm", "reminder"].iter().any(|word| message.contains(word))
}

fn fetch_notifications_internal(
    dismissed_store: &Arc<Mutex<HashMap<u32, u64>>>,
    privacy_mode: bool,
) -> NotificationSnapshot {
    #[cfg(target_os = "windows")]
    {
        let listener = match windows::UI::Notifications::Management::UserNotificationListener::Current() {
            Ok(l) => l,
            Err(_) => {
                return NotificationSnapshot {
                    access_status: "unsupported".to_string(),
                    ..Default::default()
                };
            }
        };

        let access_status = match listener.GetAccessStatus() {
            Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Allowed) => {
                "allowed".to_string()
            }
            Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Denied) => {
                return NotificationSnapshot {
                    access_status: "denied".to_string(),
                    ..Default::default()
                };
            }
            Ok(windows::UI::Notifications::Management::UserNotificationListenerAccessStatus::Unspecified) => {
                return NotificationSnapshot {
                    access_status: "unspecified".to_string(),
                    ..Default::default()
                };
            }
            _ => {
                return NotificationSnapshot {
                    access_status: "unspecified".to_string(),
                    ..Default::default()
                };
            }
        };

        let async_op = match listener.GetNotificationsAsync(
            windows::UI::Notifications::NotificationKinds::Toast,
        ) {
            Ok(op) => op,
            Err(e) => {
                log::warn!("GetNotificationsAsync failed: {e}");
                return NotificationSnapshot {
                    access_status,
                    ..Default::default()
                };
            }
        };

        let raw_notifications = match async_op.join() {
            Ok(list) => list,
            Err(e) => {
                log::warn!("Awaiting GetNotificationsAsync failed: {e}");
                return NotificationSnapshot {
                    access_status,
                    ..Default::default()
                };
            }
        };

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let count = raw_notifications.Size().unwrap_or(0);
        let mut current_windows_ids = std::collections::HashSet::new();
        for i in 0..count {
            if let Ok(user_notif) = raw_notifications.GetAt(i) {
                if let Ok(id) = user_notif.Id() {
                    current_windows_ids.insert(id);
                }
            }
        }

        // Prune local suppression:
        // Keep IDs only if the source notification is still present in Windows Notification Center.
        // Once the user clears it from Windows (or it expires), prune it from dismissed_ids
        // so future notifications from that app or ID are not blocked.
        {
            let mut dismissed = dismissed_store.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            dismissed.retain(|id, _| current_windows_ids.contains(id));
        }

        let dismissed = dismissed_store.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
        let mut items: Vec<NotificationItem> = Vec::new();

        for i in 0..count {
            if let Ok(user_notif) = raw_notifications.GetAt(i) {
                let id = user_notif.Id().unwrap_or(0);
                if dismissed.contains_key(&id) {
                    continue;
                }

                let app_info = user_notif.AppInfo().ok();
                let display_info = app_info.as_ref().and_then(|a| a.DisplayInfo().ok());
                let raw_app_name = display_info
                    .as_ref()
                    .and_then(|d| d.DisplayName().ok())
                    .map(|h| h.to_string())
                    .unwrap_or_else(|| "System Notification".to_string());
                let app_id = app_info
                    .as_ref()
                    .and_then(|a| a.AppUserModelId().ok())
                    .map(|h| h.to_string())
                    .unwrap_or_default();

                // Convert Windows DateTime (100ns intervals since Jan 1 1601) to Unix epoch millis
                let timestamp_ms = match user_notif.CreationTime() {
                    Ok(dt) => {
                        let ticks = dt.UniversalTime;
                        const TICKS_BETWEEN_1601_AND_1970: i64 = 116_444_736_000_000_000;
                        if ticks > TICKS_BETWEEN_1601_AND_1970 {
                            ((ticks - TICKS_BETWEEN_1601_AND_1970) / 10_000) as u64
                        } else {
                            now_ms
                        }
                    }
                    Err(_) => now_ms,
                };

                let mut raw_elements: Vec<(String, bool)> = Vec::new();

                if let Ok(notif) = user_notif.Notification()
                    && let Ok(visual) = notif.Visual()
                    && let Ok(bindings) = visual.Bindings()
                {
                    let b_count = bindings.Size().unwrap_or(0);
                    for b_idx in 0..b_count {
                        if let Ok(binding) = bindings.GetAt(b_idx)
                            && let Ok(text_elements) = binding.GetTextElements()
                        {
                            let t_count = text_elements.Size().unwrap_or(0);
                            for t_idx in 0..t_count {
                                if let Ok(t_elem) = text_elements.GetAt(t_idx)
                                    && let Ok(text_h) = t_elem.Text()
                                {
                                    let is_attribution = t_elem
                                        .Hints()
                                        .ok()
                                        .and_then(|hints| {
                                            hints
                                                .Lookup(&windows_core::HSTRING::from(
                                                    "placement",
                                                ))
                                                .ok()
                                        })
                                        .map(|val| {
                                            val.to_string()
                                                .eq_ignore_ascii_case("attribution")
                                        })
                                        .unwrap_or(false);
                                    raw_elements
                                        .push((text_h.to_string(), is_attribution));
                                }
                            }
                        }
                    }
                }

                let parsed = parse_toast_elements(&raw_app_name, &app_id, &raw_elements);
                let mut title = parsed.title;
                let body = parsed.body;
                let app_name = parsed.app_name;

                if title.is_empty() && body.is_empty() {
                    continue;
                }

                if title.is_empty() {
                    title = app_name.clone();
                }

                let is_critical = is_priority_notification(&app_name, &app_id, &title, &body);

                let actions = vec![
                    NotificationAction {
                        id: "open".to_string(),
                        label: "Open".to_string(),
                        is_supported: true,
                    },
                    NotificationAction {
                        id: "dismiss".to_string(),
                        label: "Dismiss".to_string(),
                        is_supported: true,
                    },
                ];

                let icon_key = match parsed.source_kind {
                    NotificationSourceKind::Native => {
                        crate::services::icon_resolver::resolve_native_app_icon_key(
                            &app_id,
                            &app_name,
                            &display_info,
                        )
                    }
                    NotificationSourceKind::Web => {
                        if parsed.web_service.is_none() {
                            parsed.origin_host.as_deref().and_then(|host| {
                                crate::services::icon_resolver::resolve_web_favicon_key(
                                    host,
                                    privacy_mode,
                                )
                            })
                        } else {
                            None
                        }
                    }
                };

                items.push(NotificationItem {
                    id,
                    app_name,
                    app_id,
                    title: title.clone(),
                    body: body.clone(),
                    timestamp_ms,
                    is_critical,
                    count: 1,
                    actions,
                    app_icon: None,
                    underlying_ids: vec![id],
                    messages: vec![NotificationMessageEntry {
                        id,
                        title,
                        body,
                        timestamp_ms,
                        is_critical,
                    }],
                    source_kind: parsed.source_kind,
                    origin_host: parsed.origin_host,
                    web_service: parsed.web_service,
                    icon_key,
                });
            }
        }

        process_notification_items(items, now_ms, access_status)
    }
    #[cfg(not(target_os = "windows"))]
    {
        NotificationSnapshot::default()
    }
}

pub fn process_notification_items(
    mut items: Vec<NotificationItem>,
    now_ms: u64,
    access_status: String,
) -> NotificationSnapshot {
    // Sort: critical items first, then descending by timestamp (newest first)
    items.sort_by(|a, b| {
        match b.is_critical.cmp(&a.is_critical) {
            std::cmp::Ordering::Equal => b.timestamp_ms.cmp(&a.timestamp_ms),
            other => other,
        }
    });

    // Group repeated notifications from the same application (keeping all individual messages per app)
    let mut grouped_items: Vec<NotificationItem> = Vec::new();
    for mut item in items {
        if item.messages.is_empty() {
            item.messages.push(NotificationMessageEntry {
                id: item.id,
                title: item.title.clone(),
                body: item.body.clone(),
                timestamp_ms: item.timestamp_ms,
                is_critical: item.is_critical,
            });
        }
        if let Some(existing) = grouped_items.iter_mut().find(|g| {
            let same_display_name = g.app_name.eq_ignore_ascii_case(&item.app_name);
            let same_app_id = g.app_id.is_empty()
                || item.app_id.is_empty()
                || g.app_id.eq_ignore_ascii_case(&item.app_id);
            let same_source = g.source_kind == item.source_kind && g.origin_host == item.origin_host;
            same_display_name && same_app_id && same_source
        })
        {
            existing.count += 1;
            existing.is_critical |= item.is_critical;
            existing.underlying_ids.extend(item.underlying_ids);
            for msg in item.messages {
                if !existing.messages.iter().any(|m| m.id == msg.id) {
                    existing.messages.push(msg);
                }
            }
            existing.messages.sort_by(|a, b| b.timestamp_ms.cmp(&a.timestamp_ms));
            existing.messages.truncate(12);
            // If newer, update headline title & body
            if item.timestamp_ms > existing.timestamp_ms {
                existing.title = item.title;
                existing.body = item.body;
                existing.timestamp_ms = item.timestamp_ms;
                existing.id = item.id;
            }
            if existing.app_icon.is_none() && item.app_icon.is_some() {
                existing.app_icon = item.app_icon;
            }
            if existing.icon_key.is_none() && item.icon_key.is_some() {
                existing.icon_key = item.icon_key;
            }
            if existing.web_service.is_none() && item.web_service.is_some() {
                existing.web_service = item.web_service;
            }
            if existing.origin_host.is_none() && item.origin_host.is_some() {
                existing.origin_host = item.origin_host;
            }
        } else {
            item.messages.sort_by(|a, b| b.timestamp_ms.cmp(&a.timestamp_ms));
            item.messages.truncate(12);
            grouped_items.push(item);
        }
    }

    // Sort grouped items: critical alerts first, then newest
    grouped_items.sort_by(|a, b| {
        match b.is_critical.cmp(&a.is_critical) {
            std::cmp::Ordering::Equal => b.timestamp_ms.cmp(&a.timestamp_ms),
            other => other,
        }
    });

    let total_count = grouped_items.len();
    const MAX_QUEUE: usize = 10;
    let overflow_count = total_count.saturating_sub(MAX_QUEUE);
    grouped_items.truncate(MAX_QUEUE);

    // Determine active compact notification:
    // Prioritize critical alert first; otherwise the freshest notification if under 2 minutes old
    let active_notification = grouped_items
        .iter()
        .find(|n| n.is_critical)
        .or_else(|| {
            grouped_items.first().filter(|n| {
                now_ms.saturating_sub(n.timestamp_ms) < 120_000 // within 2 minutes
            })
        })
        .cloned();

    NotificationSnapshot {
        access_status,
        active_notification,
        notifications: grouped_items,
        overflow_count,
        total_count,
    }
}

pub fn apply_filtering_and_privacy(
    mut snapshot: NotificationSnapshot,
    config: &crate::services::config::AppConfig,
) -> NotificationSnapshot {
    if !config.notifications_enabled {
        return NotificationSnapshot {
            access_status: snapshot.access_status,
            active_notification: None,
            notifications: Vec::new(),
            overflow_count: 0,
            total_count: 0,
        };
    }

    // Filter out blocked apps
    snapshot.notifications.retain(|item| {
        !config.blocked_apps.iter().any(|b| {
            b.eq_ignore_ascii_case(&item.app_name)
                || (!item.app_id.is_empty() && b.eq_ignore_ascii_case(&item.app_id))
        })
    });

    if let Some(ref active) = snapshot.active_notification {
        if config.blocked_apps.iter().any(|b| {
            b.eq_ignore_ascii_case(&active.app_name)
                || (!active.app_id.is_empty() && b.eq_ignore_ascii_case(&active.app_id))
        }) {
            snapshot.active_notification = None;
        }
    }

    if snapshot.active_notification.is_none() && !snapshot.notifications.is_empty() {
        snapshot.active_notification = snapshot.notifications.first().cloned();
    }

    // Apply Privacy Mode if enabled: redact title and body
    // Older saved configs only have `privacy_mode`; keep those redacted everywhere.
    // The new previews-only choice keeps full content available in the expanded inbox.
    if config.privacy_mode && config.notification_privacy_scope != "previews_only" {
        for item in &mut snapshot.notifications {
            item.title = item.app_name.clone();
            item.body = "New notification".to_string();
            for msg in &mut item.messages {
                msg.title = item.app_name.clone();
                msg.body = "New notification".to_string();
            }
        }
        if let Some(ref mut active) = snapshot.active_notification {
            active.title = active.app_name.clone();
            active.body = "New notification".to_string();
            for msg in &mut active.messages {
                msg.title = active.app_name.clone();
                msg.body = "New notification".to_string();
            }
        }
    }

    snapshot.total_count = snapshot.notifications.len();
    snapshot.overflow_count = snapshot.total_count.saturating_sub(10);

    snapshot
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_text_cannot_trigger_a_false_alert_badge() {
        assert!(!is_priority_notification(
            "ChatGPT",
            "ChatGPT",
            "Fix ORBIT sharing behavior",
            "WhatsApp and alert words are part of this normal message"
        ));
        assert!(is_priority_notification(
            "Windows Clock",
            "Microsoft.WindowsAlarms!App",
            "Timer finished",
            "Your timer is up"
        ));
    }

    #[test]
    fn groups_repeated_notifications_from_same_app() {
        let items = vec![
            NotificationItem {
                id: 1,
                app_name: "Slack".to_string(),
                app_id: "slack.exe".to_string(),
                title: "Alice".to_string(),
                body: "First message".to_string(),
                timestamp_ms: 1000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![1],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
            NotificationItem {
                id: 2,
                app_name: "Slack".to_string(),
                app_id: "slack.exe".to_string(),
                title: "Alice".to_string(),
                body: "Second message".to_string(),
                timestamp_ms: 2000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: Some("data:image/png;base64,mock".to_string()),
                underlying_ids: vec![2],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
        ];

        let snap = process_notification_items(items, 2500, "allowed".to_string());
        assert_eq!(snap.total_count, 1);
        assert_eq!(snap.notifications[0].count, 2);
        assert_eq!(snap.notifications[0].body, "Second message");
        assert_eq!(snap.notifications[0].id, 2);
        assert_eq!(
            snap.notifications[0].app_icon.as_deref(),
            Some("data:image/png;base64,mock")
        );
    }

    #[test]
    fn prioritizes_critical_alerts_and_bounds_queue() {
        let mut items = Vec::new();
        // Add 12 ordinary items from different apps
        for i in 1..=12 {
            items.push(NotificationItem {
                id: i,
                app_name: format!("App {i}"),
                app_id: format!("app{i}.exe"),
                title: "Title".to_string(),
                body: "Body".to_string(),
                timestamp_ms: i as u64 * 1000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![i],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            });
        }
        // Add 1 critical timer alert
        items.push(NotificationItem {
            id: 99,
            app_name: "Clock".to_string(),
            app_id: "clock.exe".to_string(),
            title: "Timer Done".to_string(),
            body: "Your 10m timer is up".to_string(),
            timestamp_ms: 500,
            is_critical: true,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![99],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
            messages: Vec::new(),
        });

        let snap = process_notification_items(items, 15000, "allowed".to_string());
        assert_eq!(snap.notifications.len(), 10);
        assert_eq!(snap.total_count, 13);
        assert_eq!(snap.overflow_count, 3);
        // Critical item is prioritized as activeNotification even though timestamp is older
        assert!(snap.active_notification.is_some());
        assert_eq!(snap.active_notification.unwrap().id, 99);
    }

    #[test]
    fn local_dismissal_preserves_windows_history_and_prunes_safely() {
        let manager = NotificationManager::new();
        // Simulate notification 42 dismissed locally
        manager.dismiss_notification(42);

        {
            let dismissed = manager.dismissed_ids.lock().unwrap();
            assert!(dismissed.contains_key(&42));
        }

        // Case 1: Notification 42 is still present in Windows Notification Center
        let mut current_windows_ids = std::collections::HashSet::new();
        current_windows_ids.insert(42);
        current_windows_ids.insert(100);

        // Retention check matches fetch_notifications_internal logic
        {
            let mut dismissed = manager.dismissed_ids.lock().unwrap();
            dismissed.retain(|id, _| current_windows_ids.contains(id));
            assert!(dismissed.contains_key(&42), "Still present in Windows -> remain locally suppressed");
        }

        // Case 2: User clears notification 42 from Windows Action Center
        current_windows_ids.remove(&42);
        {
            let mut dismissed = manager.dismissed_ids.lock().unwrap();
            dismissed.retain(|id, _| current_windows_ids.contains(id));
            assert!(!dismissed.contains_key(&42), "Cleared from Windows -> pruned from suppression list");
        }
    }

    #[test]
    fn app_identity_and_icon_preserved_without_fake_brand_guessing() {
        // Notification from Microsoft Edge containing WhatsApp text must report Microsoft Edge,
        // never fabricated as WhatsApp.
        let edge_notif = NotificationItem {
            id: 55,
            app_name: "Microsoft Edge".to_string(),
            app_id: "Microsoft.MicrosoftEdge.Stable".to_string(),
            title: "WhatsApp Web".to_string(),
            body: "New message from Bob".to_string(),
            timestamp_ms: 5000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: Some("data:image/png;base64,edge_logo".to_string()),
            underlying_ids: vec![55],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
            messages: Vec::new(),
        };

        let snap = process_notification_items(vec![edge_notif], 6000, "allowed".to_string());
        assert_eq!(snap.notifications[0].app_name, "Microsoft Edge");
        assert_eq!(snap.notifications[0].app_id, "Microsoft.MicrosoftEdge.Stable");
        assert_eq!(snap.notifications[0].app_icon.as_deref(), Some("data:image/png;base64,edge_logo"));
    }

    #[test]
    fn notifications_from_different_apps_with_the_same_name_stay_separate() {
        let first = NotificationItem {
            id: 1,
            app_name: "Mail".to_string(),
            app_id: "com.example.mail".to_string(),
            title: "First app".to_string(),
            body: "First message".to_string(),
            timestamp_ms: 1000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![1],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
            messages: Vec::new(),
        };
        let second = NotificationItem {
            id: 2,
            app_id: "com.other.mail".to_string(),
            title: "Second app".to_string(),
            timestamp_ms: 2000,
            underlying_ids: vec![2],
            ..first.clone()
        };

        let snapshot = process_notification_items(vec![first, second], 2500, "allowed".to_string());
        assert_eq!(snapshot.notifications.len(), 2);
        assert_eq!(snapshot.notifications[0].app_id, "com.other.mail");
        assert_eq!(snapshot.notifications[1].app_id, "com.example.mail");
    }

    #[test]
    fn blocked_apps_never_reach_frontend_initial_or_live() {
        use crate::services::config::AppConfig;

        let allowed_item = NotificationItem {
            id: 1,
            app_name: "Calendar".to_string(),
            app_id: "calendar.exe".to_string(),
            title: "Meeting at 3".to_string(),
            body: "Product sync".to_string(),
            timestamp_ms: 1000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![1],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
            messages: Vec::new(),
        };

        let blocked_item = NotificationItem {
            id: 2,
            app_name: "BlockedChat".to_string(),
            app_id: "com.blocked.chat".to_string(),
            title: "Spam message".to_string(),
            body: "Should not be seen".to_string(),
            timestamp_ms: 2000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![2],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
            messages: Vec::new(),
        };

        let snapshot = NotificationSnapshot {
            access_status: "allowed".to_string(),
            active_notification: Some(blocked_item.clone()),
            notifications: vec![blocked_item, allowed_item.clone()],
            overflow_count: 0,
            total_count: 2,
        };

        let mut config = AppConfig::default();
        config.blocked_apps = vec!["BlockedChat".to_string()];

        let filtered = apply_filtering_and_privacy(snapshot, &config);

        // Blocked app is completely excluded
        assert_eq!(filtered.notifications.len(), 1);
        assert_eq!(filtered.total_count, 1);
        assert_eq!(filtered.notifications[0].app_name, "Calendar");

        // Active notification switches to allowed notification
        assert!(filtered.active_notification.is_some());
        assert_eq!(filtered.active_notification.unwrap().app_name, "Calendar");
    }

    #[test]
    fn privacy_mode_redacts_initial_and_live_without_logging_content() {
        use crate::services::config::AppConfig;

        let item = NotificationItem {
            id: 10,
            app_name: "Signal".to_string(),
            app_id: "org.whispersystems.signal".to_string(),
            title: "Secret Contact".to_string(),
            body: "Top secret private message content".to_string(),
            timestamp_ms: 5000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![10],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
            messages: Vec::new(),
        };

        let snapshot = NotificationSnapshot {
            access_status: "allowed".to_string(),
            active_notification: Some(item.clone()),
            notifications: vec![item],
            overflow_count: 0,
            total_count: 1,
        };

        // 1. With Privacy Mode ENABLED: title is app name, body is generic label
        let mut private_config = AppConfig::default();
        private_config.privacy_mode = true;
        private_config.notification_privacy_scope = "everywhere".to_string();

        let redacted = apply_filtering_and_privacy(snapshot.clone(), &private_config);
        assert_eq!(redacted.notifications[0].title, "Signal");
        assert_eq!(redacted.notifications[0].body, "New notification");
        assert_eq!(redacted.active_notification.as_ref().unwrap().title, "Signal");
        assert_eq!(redacted.active_notification.as_ref().unwrap().body, "New notification");

        // Preview-only privacy keeps the inbox copy available while the compact preview is redacted in the UI.
        let mut preview_only_config = AppConfig::default();
        preview_only_config.privacy_mode = true;
        preview_only_config.notification_privacy_scope = "previews_only".to_string();
        let inbox_visible = apply_filtering_and_privacy(snapshot.clone(), &preview_only_config);
        assert_eq!(inbox_visible.notifications[0].title, "Secret Contact");
        assert_eq!(inbox_visible.notifications[0].body, "Top secret private message content");

        // 2. With Privacy Mode DISABLED: normal details shown
        let mut normal_config = AppConfig::default();
        normal_config.privacy_mode = false;

        let normal = apply_filtering_and_privacy(snapshot, &normal_config);
        assert_eq!(normal.notifications[0].title, "Secret Contact");
        assert_eq!(normal.notifications[0].body, "Top secret private message content");
    }

    #[test]
    fn grouped_notifications_track_all_underlying_ids_and_suppress_on_dismiss() {
        let manager = NotificationManager::new();

        // 3 incoming notifications from WhatsApp arriving in sequence
        let items = vec![
            NotificationItem {
                id: 101,
                app_name: "WhatsApp".to_string(),
                app_id: "whatsapp.exe".to_string(),
                title: "Mom".to_string(),
                body: "Message 1".to_string(),
                timestamp_ms: 1000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![101],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
            NotificationItem {
                id: 102,
                app_name: "WhatsApp".to_string(),
                app_id: "whatsapp.exe".to_string(),
                title: "Mom".to_string(),
                body: "Message 2".to_string(),
                timestamp_ms: 2000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![102],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
            NotificationItem {
                id: 103,
                app_name: "WhatsApp".to_string(),
                app_id: "whatsapp.exe".to_string(),
                title: "Mom".to_string(),
                body: "Message 3".to_string(),
                timestamp_ms: 3000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![103],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
        ];

        // Process grouping for Poll 1
        let snap1 = process_notification_items(items.clone(), 3500, "allowed".to_string());
        assert_eq!(snap1.total_count, 1);
        let grouped = &snap1.notifications[0];
        assert_eq!(grouped.underlying_ids, vec![103, 102, 101]);
        assert!(grouped.underlying_ids.contains(&101));
        assert!(grouped.underlying_ids.contains(&102));
        assert!(grouped.underlying_ids.contains(&103));

        // Store snapshot in manager and dismiss the displayed notification (id 103)
        *manager.last_snapshot.lock().unwrap() = snap1;
        manager.dismiss_notification(103);

        // Verify that dismissing 103 suppressed ALL underlying IDs: 101, 102, and 103
        {
            let dismissed = manager.dismissed_ids.lock().unwrap();
            assert!(dismissed.contains_key(&101), "ID 101 must be suppressed");
            assert!(dismissed.contains_key(&102), "ID 102 must be suppressed");
            assert!(dismissed.contains_key(&103), "ID 103 must be suppressed");
        }

        // Simulate Poll 2: Windows returns raw items 101, 102, 103
        // Simulating the dismissal check in fetch_notifications_internal
        let dismissed_guard = manager.dismissed_ids.lock().unwrap().clone();
        let unsuppressed_poll2: Vec<NotificationItem> = items
            .iter()
            .filter(|item| !dismissed_guard.contains_key(&item.id))
            .cloned()
            .collect();

        assert!(unsuppressed_poll2.is_empty(), "No grouped notification may reappear on subsequent polls");

        // Simulate Poll 3: A brand new message (ID 104) arrives alongside 101, 102, 103
        let mut poll3_raw = items;
        poll3_raw.push(NotificationItem {
            id: 104,
            app_name: "WhatsApp".to_string(),
            app_id: "whatsapp.exe".to_string(),
            title: "Mom".to_string(),
            body: "Message 4 (new)".to_string(),
            timestamp_ms: 4000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![104],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
            messages: Vec::new(),
        });

        let unsuppressed_poll3: Vec<NotificationItem> = poll3_raw
            .into_iter()
            .filter(|item| !dismissed_guard.contains_key(&item.id))
            .collect();

        assert_eq!(unsuppressed_poll3.len(), 1, "Only the new notification appears");
        assert_eq!(unsuppressed_poll3[0].id, 104);
        assert_eq!(unsuppressed_poll3[0].body, "Message 4 (new)");
    }

    #[test]
    fn clear_all_suppresses_all_grouped_and_ungrouped_ids_across_multiple_polls() {
        let manager = NotificationManager::new();

        let raw_items = vec![
            NotificationItem {
                id: 1,
                app_name: "AppA".to_string(),
                app_id: "appa.exe".to_string(),
                title: "A1".to_string(),
                body: "Text A1".to_string(),
                timestamp_ms: 1000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![1],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
            NotificationItem {
                id: 2,
                app_name: "AppA".to_string(),
                app_id: "appa.exe".to_string(),
                title: "A2".to_string(),
                body: "Text A2".to_string(),
                timestamp_ms: 2000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![2],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
            NotificationItem {
                id: 3,
                app_name: "AppB".to_string(),
                app_id: "appb.exe".to_string(),
                title: "B1".to_string(),
                body: "Text B1".to_string(),
                timestamp_ms: 1500,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![3],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: None,
                messages: Vec::new(),
            },
        ];

        let snapshot = process_notification_items(raw_items.clone(), 2500, "allowed".to_string());
        *manager.last_snapshot.lock().unwrap() = snapshot;

        // User clears entire queue
        manager.clear_all();

        // Check that all IDs (1, 2, 3) are in dismissed_ids
        {
            let dismissed = manager.dismissed_ids.lock().unwrap();
            assert!(dismissed.contains_key(&1));
            assert!(dismissed.contains_key(&2));
            assert!(dismissed.contains_key(&3));
        }

        // On next poll, raw items 1, 2, 3 are all suppressed
        let dismissed_guard = manager.dismissed_ids.lock().unwrap().clone();
        let remaining: Vec<NotificationItem> = raw_items
            .into_iter()
            .filter(|i| !dismissed_guard.contains_key(&i.id))
            .collect();
        assert!(remaining.is_empty(), "All notifications remain suppressed on future polls");
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn test_windows_notification_listener_returns_valid_access_status() {
        let status = get_access_status();
        assert!(
            status == "allowed" || status == "denied" || status == "unspecified" || status == "unsupported",
            "Access status must be one of the known values"
        );
    }

    #[test]
    fn empty_body_web_notifications_detect_origin_host_without_swallowing_into_body() {
        let claude = parse_toast_elements(
            "Brave",
            "Brave",
            &[("Claude finished responding".to_string(), false), ("claude.ai".to_string(), true)],
        );
        assert_eq!(claude.source_kind, NotificationSourceKind::Web);
        assert_eq!(claude.origin_host.as_deref(), Some("claude.ai"));
        assert_eq!(claude.web_service.as_deref(), Some("claude"));
        assert_eq!(claude.app_name, "Claude");
        assert_eq!(claude.title, "Claude finished responding");
        assert_eq!(claude.body, "");

        let gemini = parse_toast_elements(
            "Microsoft Edge",
            "MSEdge",
            &[
                ("Gemini".to_string(), false),
                ("".to_string(), false),
                ("gemini.google.com".to_string(), false),
            ],
        );
        assert_eq!(gemini.source_kind, NotificationSourceKind::Web);
        assert_eq!(gemini.origin_host.as_deref(), Some("gemini.google.com"));
        assert_eq!(gemini.web_service.as_deref(), Some("gemini"));
        assert_eq!(gemini.app_name, "Gemini");
        assert_eq!(gemini.body, "");
    }

    #[test]
    fn web_whatsapp_and_discord_stay_separate_by_origin_host_and_preserve_app_id() {
        let wa = parse_toast_elements(
            "Google Chrome",
            "Chrome",
            &[
                ("Mom".to_string(), false),
                ("Dinner at 8".to_string(), false),
                ("web.whatsapp.com".to_string(), true),
            ],
        );
        let dc = parse_toast_elements(
            "Google Chrome",
            "Chrome",
            &[
                ("#general".to_string(), false),
                ("New ping".to_string(), false),
                ("discord.com".to_string(), true),
            ],
        );
        let claude = parse_toast_elements(
            "Google Chrome",
            "Chrome",
            &[("Claude".to_string(), false), ("claude.ai".to_string(), true)],
        );

        assert_eq!(wa.source_kind, NotificationSourceKind::Web);
        assert_eq!(wa.origin_host.as_deref(), Some("web.whatsapp.com"));
        assert_eq!(wa.web_service.as_deref(), Some("whatsapp"));
        assert_eq!(dc.web_service.as_deref(), Some("discord"));

        let claude_item = NotificationItem {
            id: 1,
            app_name: claude.app_name,
            app_id: "Chrome".to_string(),
            title: claude.title,
            body: claude.body,
            timestamp_ms: 1000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![1],
            source_kind: claude.source_kind,
            origin_host: claude.origin_host,
            web_service: claude.web_service,
            icon_key: None,
            messages: Vec::new(),
        };
        let wa_item = NotificationItem {
            id: 2,
            app_name: wa.app_name,
            app_id: "Chrome".to_string(),
            title: wa.title,
            body: wa.body,
            timestamp_ms: 2000,
            is_critical: false,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![2],
            source_kind: wa.source_kind,
            origin_host: wa.origin_host,
            web_service: wa.web_service,
            icon_key: None,
            messages: Vec::new(),
        };

        let snap = process_notification_items(vec![claude_item, wa_item], 2500, "allowed".to_string());
        assert_eq!(snap.total_count, 2);
        assert_eq!(snap.notifications[0].origin_host.as_deref(), Some("web.whatsapp.com"));
        assert_eq!(snap.notifications[1].origin_host.as_deref(), Some("claude.ai"));
    }

    #[test]
    fn serialized_snapshot_with_20_notifications_is_under_20kb() {
        let mut items = Vec::new();
        for i in 1..=20u32 {
            let key = crate::services::icon_resolver::register_icon_data_url(
                "native",
                &format!("app{i}"),
                format!("data:image/png;base64,{}", "A".repeat(4096)),
            );
            items.push(NotificationItem {
                id: i,
                app_name: format!("App {i}"),
                app_id: format!("com.example.app{i}"),
                title: format!("Sender {i}"),
                body: format!("Notification body text {i}"),
                timestamp_ms: i as u64 * 1000,
                is_critical: false,
                count: 1,
                actions: Vec::new(),
                app_icon: None,
                underlying_ids: vec![i],
                source_kind: NotificationSourceKind::Native,
                origin_host: None,
                web_service: None,
                icon_key: Some(key),
                messages: Vec::new(),
            });
        }
        let snap = process_notification_items(items, 25_000, "allowed".to_string());
        let json = serde_json::to_string(&snap).unwrap();
        assert!(json.len() < 20_000, "snapshot json too large: {} bytes", json.len());
    }

    #[test]
    fn native_apps_are_immune_to_brand_words_and_domains_in_body() {
        let antigravity = parse_toast_elements(
            "Antigravity",
            "Antigravity",
            &[
                ("Task complete".to_string(), false),
                ("Check claude.ai and our teams radio.in update".to_string(), false),
                ("claude.ai".to_string(), false),
            ],
        );
        assert_eq!(antigravity.source_kind, NotificationSourceKind::Native);
        assert_eq!(antigravity.app_name, "Antigravity");
        assert_eq!(antigravity.origin_host, None);
        assert_eq!(antigravity.web_service, None);

        let discord = parse_toast_elements(
            "Discord",
            "com.squirrel.Discord.Discord",
            &[("Alice".to_string(), false), ("Look at teams.microsoft.com".to_string(), false)],
        );
        assert_eq!(discord.source_kind, NotificationSourceKind::Native);
        assert_eq!(discord.app_name, "Discord");
        assert_eq!(discord.origin_host, None);
    }

    #[test]
    fn installed_pwa_stays_native_and_prose_line_is_not_parsed_as_domain() {
        let pwa = parse_toast_elements(
            "Claude",
            "Chrome._crx_fmpnliohjhemenmnlpbfagaolkdacoja",
            &[("Reply ready".to_string(), false), ("claude.ai".to_string(), true)],
        );
        assert_eq!(pwa.source_kind, NotificationSourceKind::Native);
        assert_eq!(pwa.app_name, "Claude");
        assert_eq!(pwa.origin_host, None);

        let browser_prose = parse_toast_elements(
            "Google Chrome",
            "Chrome",
            &[
                ("Alice".to_string(), false),
                ("Hey are you free?".to_string(), false),
            ],
        );
        assert_eq!(browser_prose.source_kind, NotificationSourceKind::Native);
        assert_eq!(browser_prose.origin_host, None);
        assert_eq!(browser_prose.body, "Hey are you free?");
    }

    #[test]
    fn preserves_individual_messages_per_app_and_single_dismiss_keeps_siblings() {
        let manager = NotificationManager::new();
        let make = |id: u32, title: &str, body: &str, ts: u64, crit: bool| NotificationItem {
            id,
            app_name: "WhatsApp".to_string(),
            app_id: "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App".to_string(),
            title: title.to_string(),
            body: body.to_string(),
            timestamp_ms: ts,
            is_critical: crit,
            count: 1,
            actions: Vec::new(),
            app_icon: None,
            underlying_ids: vec![id],
            messages: vec![NotificationMessageEntry {
                id,
                title: title.to_string(),
                body: body.to_string(),
                timestamp_ms: ts,
                is_critical: crit,
            }],
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
            web_service: None,
            icon_key: None,
        };

        let raw = vec![
            make(11, "Alice", "Hey", 1000, false),
            make(12, "Bob", "Urgent call", 2000, true),
        ];
        let snap = process_notification_items(raw.clone(), 2500, "allowed".to_string());
        assert_eq!(snap.total_count, 1);
        assert_eq!(snap.notifications[0].messages.len(), 2);
        assert_eq!(snap.notifications[0].messages[0].id, 12);
        assert_eq!(snap.notifications[0].messages[1].id, 11);

        manager.dismiss_single_notification(12);
        let dismissed = manager.dismissed_ids.lock().unwrap();
        assert!(dismissed.contains_key(&12));
        assert!(!dismissed.contains_key(&11));
    }
}


