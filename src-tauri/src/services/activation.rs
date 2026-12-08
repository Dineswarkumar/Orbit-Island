use crate::services::notifications::{NotificationItem, NotificationSourceKind};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ActivationTier {
    TitleMatch,
    UiAutomation,
    DeepLink,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ActivationOutcome {
    ChatOpened { tier: ActivationTier },
    TabFocused,
    AppFocused,
    Launched,
    NotFound,
}

#[derive(Debug, Clone)]
pub struct ActivationRequest {
    pub app_id: String,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub source_kind: NotificationSourceKind,
    pub origin_host: Option<String>,
}

impl From<&NotificationItem> for ActivationRequest {
    fn from(item: &NotificationItem) -> Self {
        Self {
            app_id: item.app_id.clone(),
            app_name: item.app_name.clone(),
            title: item.title.clone(),
            body: item.body.clone(),
            source_kind: item.source_kind,
            origin_host: item.origin_host.clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProbeWindow {
    pub hwnd: isize,
    pub title: String,
    pub process_name: String,
    pub is_browser: bool,
}

pub trait WindowProbe {
    fn list_windows(&self) -> Vec<ProbeWindow>;
    fn focus_window(&self, hwnd: isize) -> bool;
}

pub trait TabProbe {
    fn select_tab(
        &self,
        hwnd: isize,
        title_hint: Option<&str>,
        app_token: &str,
        origin_core: &str,
    ) -> bool;
}

pub trait ChatProbe {
    fn select_chat(&self, hwnd: isize, sender_hint: &str, budget_ms: u64) -> bool;
}

pub trait Launcher {
    fn open_url_in_browser(&self, browser_token: &str, url: &str) -> bool;
    fn open_aumid(&self, aumid: &str) -> bool;
    fn open_protocol(&self, proto: &str) -> bool;
}

pub fn normalize_chat_sender(title: &str) -> String {
    let mut s = title.trim().to_string();

    // Strip leading "(2)" or "[3]" unread counts
    loop {
        let trimmed = s.trim_start();
        if let Some(rest) = trimmed.strip_prefix('(')
            && let Some((inside, after)) = rest.split_once(')')
            && !inside.is_empty()
            && inside.chars().all(|c| c.is_ascii_digit() || c == '+')
        {
            s = after.trim().to_string();
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('[')
            && let Some((inside, after)) = rest.split_once(']')
            && !inside.is_empty()
            && inside.chars().all(|c| c.is_ascii_digit() || c == '+')
        {
            s = after.trim().to_string();
            continue;
        }
        break;
    }

    // Strip trailing "(2)" / " · 2 messages" / ": message" style suffixes
    if let Some((before, after)) = s.rsplit_once('(')
        && let Some(inner) = after.strip_suffix(')')
        && !inner.is_empty()
        && inner.chars().all(|c| c.is_ascii_digit() || c == '+')
    {
        s = before.trim().to_string();
    }

    for sep in [" · ", " • ", " - "] {
        if let Some((before, after)) = s.split_once(sep) {
            let after_l = after.trim().to_ascii_lowercase();
            if after_l.contains("message") || after_l.contains("unread") {
                s = before.trim().to_string();
            }
        }
    }

    s.trim_matches(|c: char| c.is_whitespace() || matches!(c, ':' | '-' | '·' | '•'))
        .to_string()
}

pub fn extract_whatsapp_phone_digits(title: &str) -> Option<String> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '+' | ' ' | '-' | '(' | ')'))
    {
        return None;
    }
    let digits: String = trimmed.chars().filter(|c| c.is_ascii_digit()).collect();
    if (7..=15).contains(&digits.len()) {
        Some(digits)
    } else {
        None
    }
}

fn origin_core_from_host(origin_host: Option<&str>) -> String {
    let Some(host) = origin_host else {
        return String::new();
    };
    let h = host.trim().to_ascii_lowercase();
    let stripped = h
        .strip_prefix("www.")
        .or_else(|| h.strip_prefix("web."))
        .or_else(|| h.strip_prefix("app."))
        .or_else(|| h.strip_prefix("m."))
        .unwrap_or(&h);
    stripped.split('.').next().unwrap_or("").to_string()
}

fn browser_token_from_app_id(app_id: &str) -> String {
    let lower = app_id.trim().to_ascii_lowercase();
    for tok in ["brave", "chrome", "msedge", "firefox", "opera", "vivaldi", "arc"] {
        if lower.contains(tok) {
            return tok.to_string();
        }
    }
    if lower.contains("edge") {
        return "msedge".to_string();
    }
    String::new()
}

fn app_match_token(req: &ActivationRequest) -> String {
    let id_lower = req.app_id.trim().to_ascii_lowercase();
    let name_lower = req.app_name.trim().to_ascii_lowercase();
    for known in [
        "whatsapp",
        "discord",
        "telegram",
        "slack",
        "teams",
        "outlook",
        "spotify",
        "youtube",
        "claude",
        "gemini",
        "chatgpt",
        "signal",
    ] {
        if id_lower.contains(known) || name_lower.contains(known) {
            return known.to_string();
        }
    }
    let candidate = if !name_lower.is_empty() {
        name_lower
    } else {
        id_lower
    };
    candidate
        .split(|c: char| !c.is_ascii_alphanumeric())
        .find(|t| t.len() >= 3)
        .unwrap_or("")
        .to_string()
}

fn title_matches_sender(window_title: &str, sender: &str) -> bool {
    if sender.len() < 2 {
        return false;
    }
    window_title
        .to_ascii_lowercase()
        .contains(&sender.to_ascii_lowercase())
}

fn known_protocol_for_native(app_id: &str, app_name: &str) -> Option<&'static str> {
    let id_l = app_id.to_ascii_lowercase();
    let name_l = app_name.to_ascii_lowercase();
    if id_l.contains("whatsapp") || name_l.contains("whatsapp") {
        Some("whatsapp:")
    } else if id_l.contains("discord") || name_l.contains("discord") {
        Some("discord:")
    } else if id_l.contains("telegram") || name_l.contains("telegram") {
        Some("tg:")
    } else if id_l.contains("slack") || name_l.contains("slack") {
        Some("slack:")
    } else if id_l.contains("spotify") || name_l.contains("spotify") {
        Some("spotify:")
    } else if id_l.contains("outlook") || name_l.contains("outlook") {
        Some("ms-outlook:")
    } else if id_l.contains("teams") || name_l.contains("teams") {
        Some("msteams:")
    } else {
        None
    }
}

fn known_aumid_for_native(app_id: &str, app_name: &str) -> Option<String> {
    let trimmed = app_id.trim();
    if trimmed.contains('!') {
        return Some(trimmed.to_string());
    }
    let id_l = trimmed.to_ascii_lowercase();
    let name_l = app_name.to_ascii_lowercase();
    if id_l.contains("whatsapp") || name_l.contains("whatsapp") {
        Some("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App".to_string())
    } else {
        None
    }
}

pub fn activate_with_probes(
    req: &ActivationRequest,
    win: &dyn WindowProbe,
    tab: &dyn TabProbe,
    chat: &dyn ChatProbe,
    launcher: &dyn Launcher,
) -> ActivationOutcome {
    let windows = win.list_windows();
    let sender = normalize_chat_sender(&req.title);
    let app_tok = app_match_token(req);
    let is_web = req.source_kind == NotificationSourceKind::Web
        || req
            .origin_host
            .as_deref()
            .map(|h| !h.trim().is_empty())
            .unwrap_or(false);

    if is_web {
        let browser_tok = browser_token_from_app_id(&req.app_id);
        let origin_core = origin_core_from_host(req.origin_host.as_deref());
        let candidates: Vec<&ProbeWindow> = windows
            .iter()
            .filter(|w| w.is_browser)
            .filter(|w| {
                browser_tok.is_empty()
                    || w.process_name
                        .to_ascii_lowercase()
                        .contains(&browser_tok)
            })
            .collect();

        let title_hint = if !sender.is_empty() {
            Some(sender.as_str())
        } else {
            None
        };

        for cand in &candidates {
            if tab.select_tab(cand.hwnd, title_hint, &app_tok, &origin_core) {
                let _ = win.focus_window(cand.hwnd);
                // Re-check title after tab selection (or current candidate title) for T1
                if let Some(updated) = win
                    .list_windows()
                    .into_iter()
                    .find(|w| w.hwnd == cand.hwnd)
                    && title_matches_sender(&updated.title, &sender)
                {
                    return ActivationOutcome::ChatOpened {
                        tier: ActivationTier::TitleMatch,
                    };
                }
                if !sender.is_empty() && chat.select_chat(cand.hwnd, &sender, 800) {
                    return ActivationOutcome::ChatOpened {
                        tier: ActivationTier::UiAutomation,
                    };
                }
                return ActivationOutcome::TabFocused;
            }
        }

        if let Some(host) = req
            .origin_host
            .as_deref()
            .map(str::trim)
            .filter(|h| !h.is_empty())
        {
            let target_url = if host.starts_with("https://") || host.starts_with("http://") {
                host.to_string()
            } else {
                format!("https://{host}")
            };
            if launcher.open_url_in_browser(&browser_tok, &target_url) {
                return ActivationOutcome::Launched;
            }
        }

        if let Some(first_browser) = candidates.first()
            && win.focus_window(first_browser.hwnd)
        {
            return ActivationOutcome::AppFocused;
        }
        return ActivationOutcome::NotFound;
    }

    // Native path
    let is_pwa = req.app_id.to_ascii_lowercase().contains("_crx_");
    let matching_win = windows.iter().find(|w| {
        if !is_pwa && w.is_browser {
            return false;
        }
        let proc_l = w.process_name.to_ascii_lowercase();
        let title_l = w.title.to_ascii_lowercase();
        (!app_tok.is_empty() && (proc_l.contains(&app_tok) || title_l.contains(&app_tok)))
            || (!req.app_name.is_empty()
                && title_l.contains(&req.app_name.to_ascii_lowercase()))
    });

    if let Some(target) = matching_win {
        let _ = win.focus_window(target.hwnd);
        if title_matches_sender(&target.title, &sender) {
            return ActivationOutcome::ChatOpened {
                tier: ActivationTier::TitleMatch,
            };
        }
        if !sender.is_empty() && chat.select_chat(target.hwnd, &sender, 800) {
            return ActivationOutcome::ChatOpened {
                tier: ActivationTier::UiAutomation,
            };
        }
        return ActivationOutcome::AppFocused;
    }

    // T3: deep link only when derivable (WhatsApp + numeric phone title)
    if (req.app_id.to_ascii_lowercase().contains("whatsapp")
        || req.app_name.to_ascii_lowercase().contains("whatsapp"))
        && let Some(digits) = extract_whatsapp_phone_digits(&req.title)
        && launcher.open_protocol(&format!("whatsapp://send?phone={digits}"))
    {
        return ActivationOutcome::ChatOpened {
            tier: ActivationTier::DeepLink,
        };
    }

    if let Some(aumid) = known_aumid_for_native(&req.app_id, &req.app_name)
        && launcher.open_aumid(&aumid)
    {
        return ActivationOutcome::Launched;
    }

    if let Some(proto) = known_protocol_for_native(&req.app_id, &req.app_name)
        && launcher.open_protocol(proto)
    {
        return ActivationOutcome::Launched;
    }

    ActivationOutcome::NotFound
}

#[cfg(target_os = "windows")]
struct RealWindowsProbes;

#[cfg(target_os = "windows")]
impl WindowProbe for RealWindowsProbes {
    fn list_windows(&self) -> Vec<ProbeWindow> {
        use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM};
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW,
            PROCESS_QUERY_LIMITED_INFORMATION,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
        };

        struct Ctx {
            current_pid: u32,
            out: Vec<ProbeWindow>,
        }

        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            unsafe {
                let ctx = &mut *(lparam as *mut Ctx);
                if IsWindowVisible(hwnd) == 0 {
                    return 1;
                }
                let mut pid: u32 = 0;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if pid == 0 || pid == ctx.current_pid {
                    return 1;
                }
                let mut title_buf = [0u16; 512];
                let tlen = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
                if tlen <= 0 {
                    return 1;
                }
                let title = String::from_utf16_lossy(&title_buf[..tlen as usize]);
                let title_l = title.to_ascii_lowercase();

                let mut process_name = String::new();
                let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if !h_proc.is_null() {
                    let mut img_buf = [0u16; 1024];
                    let mut img_len = img_buf.len() as u32;
                    if QueryFullProcessImageNameW(h_proc, 0, img_buf.as_mut_ptr(), &mut img_len)
                        != 0
                    {
                        let full = String::from_utf16_lossy(&img_buf[..img_len as usize])
                            .to_ascii_lowercase();
                        process_name = full
                            .rsplit('\\')
                            .next()
                            .unwrap_or(&full)
                            .to_string();
                    }
                    CloseHandle(h_proc);
                }

                let is_generic_browser_proc = [
                    "brave", "chrome", "msedge", "firefox", "opera", "vivaldi", "arc",
                ]
                .iter()
                .any(|b| process_name.contains(b));

                let has_browser_suffix = title_l.ends_with(" - google chrome")
                    || title_l.ends_with(" - chrome")
                    || title_l.ends_with(" - brave")
                    || title_l.ends_with(" - mozilla firefox")
                    || title_l.ends_with(" - opera")
                    || title_l.ends_with(" - vivaldi")
                    || (title_l.ends_with("edge") && title_l.contains("microsoft"));

                ctx.out.push(ProbeWindow {
                    hwnd: hwnd as isize,
                    title,
                    process_name,
                    is_browser: is_generic_browser_proc && has_browser_suffix,
                });
                1
            }
        }

        let mut ctx = Ctx {
            current_pid: unsafe { GetCurrentProcessId() },
            out: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(cb), &mut ctx as *mut _ as LPARAM);
        }
        ctx.out
    }

    fn focus_window(&self, hwnd: isize) -> bool {
        if hwnd == 0 {
            return false;
        }
        unsafe {
            crate::services::window::force_foreground_window(
                hwnd as windows_sys::Win32::Foundation::HWND,
            );
        }
        true
    }
}

#[cfg(target_os = "windows")]
impl TabProbe for RealWindowsProbes {
    fn select_tab(
        &self,
        hwnd: isize,
        title_hint: Option<&str>,
        app_token: &str,
        origin_core: &str,
    ) -> bool {
        crate::services::window::try_activate_browser_tab_via_uia(
            hwnd as windows_sys::Win32::Foundation::HWND,
            title_hint,
            "",
            app_token,
            origin_core,
        )
    }
}

#[cfg(target_os = "windows")]
impl ChatProbe for RealWindowsProbes {
    fn select_chat(&self, hwnd: isize, sender_hint: &str, budget_ms: u64) -> bool {
        use windows::Win32::Foundation::HWND as WinHwnd;
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
        };
        use windows::Win32::System::Variant::VARIANT;
        use windows::Win32::UI::Accessibility::{
            CUIAutomation, IUIAutomation, IUIAutomationInvokePattern,
            IUIAutomationSelectionItemPattern, TreeScope_Descendants, UIA_ButtonControlTypeId,
            UIA_ControlTypePropertyId, UIA_InvokePatternId, UIA_ListItemControlTypeId,
            UIA_SelectionItemPatternId, UIA_TreeItemControlTypeId,
        };

        let needle = normalize_chat_sender(sender_hint).to_ascii_lowercase();
        if needle.len() < 2 || hwnd == 0 {
            return false;
        }
        let budget = Duration::from_millis(budget_ms.min(1200));
        let start = Instant::now();

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let Ok(automation) =
                CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            else {
                return false;
            };
            let Ok(root) = automation.ElementFromHandle(WinHwnd(hwnd as *mut _)) else {
                return false;
            };

            for ctrl_id in [
                UIA_ListItemControlTypeId.0,
                UIA_TreeItemControlTypeId.0,
                UIA_ButtonControlTypeId.0,
            ] {
                if start.elapsed() >= budget {
                    break;
                }
                let prop = VARIANT::from(ctrl_id);
                let Ok(cond) =
                    automation.CreatePropertyCondition(UIA_ControlTypePropertyId, &prop)
                else {
                    continue;
                };
                let Ok(list) = root.FindAll(TreeScope_Descendants, &cond) else {
                    continue;
                };
                let len = list.Length().unwrap_or(0).min(400);
                for i in 0..len {
                    if start.elapsed() >= budget {
                        break;
                    }
                    let Ok(el) = list.GetElement(i) else {
                        continue;
                    };
                    let Ok(name_bstr) = el.CurrentName() else {
                        continue;
                    };
                    let name_norm =
                        normalize_chat_sender(&name_bstr.to_string()).to_ascii_lowercase();
                    if name_norm.is_empty() || !name_norm.contains(&needle) {
                        continue;
                    }
                    if let Ok(sel) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                        UIA_SelectionItemPatternId,
                    ) && sel.Select().is_ok()
                    {
                        return true;
                    }
                    if let Ok(inv) =
                        el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                        && inv.Invoke().is_ok()
                    {
                        return true;
                    }
                }
            }
        }
        false
    }
}

#[cfg(target_os = "windows")]
impl Launcher for RealWindowsProbes {
    fn open_url_in_browser(&self, browser_token: &str, url: &str) -> bool {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let wide_open: Vec<u16> = "open\0".encode_utf16().collect();
        if let Some(browser_exe) =
            crate::services::window::resolve_browser_exe_from_registry(browser_token)
        {
            let wide_exe: Vec<u16> = browser_exe.encode_utf16().chain(std::iter::once(0)).collect();
            let wide_url: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
            let res = unsafe {
                ShellExecuteW(
                    std::ptr::null_mut(),
                    wide_open.as_ptr(),
                    wide_exe.as_ptr(),
                    wide_url.as_ptr(),
                    std::ptr::null(),
                    1,
                )
            };
            if (res as isize) > 32 {
                return true;
            }
        }
        let wide_url: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                wide_open.as_ptr(),
                wide_url.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        (res as isize) > 32
    }

    fn open_aumid(&self, aumid: &str) -> bool {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let folder_arg = format!("shell:AppsFolder\\{aumid}");
        let wide_explorer: Vec<u16> = "explorer.exe\0".encode_utf16().collect();
        let wide_arg: Vec<u16> = folder_arg.encode_utf16().chain(std::iter::once(0)).collect();
        let wide_open: Vec<u16> = "open\0".encode_utf16().collect();
        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                wide_open.as_ptr(),
                wide_explorer.as_ptr(),
                wide_arg.as_ptr(),
                std::ptr::null(),
                1,
            )
        };
        (res as isize) > 32
    }

    fn open_protocol(&self, proto: &str) -> bool {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let wide_proto: Vec<u16> = proto.encode_utf16().chain(std::iter::once(0)).collect();
        let wide_open: Vec<u16> = "open\0".encode_utf16().collect();
        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                wide_open.as_ptr(),
                wide_proto.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        (res as isize) > 32
    }
}

pub fn activate_notification_item(item: &NotificationItem) -> ActivationOutcome {
    let req = ActivationRequest::from(item);
    #[cfg(target_os = "windows")]
    {
        let probes = RealWindowsProbes;
        activate_with_probes(&req, &probes, &probes, &probes, &probes)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = req;
        ActivationOutcome::NotFound
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct FakeProbes {
        windows: Vec<ProbeWindow>,
        tab_match: bool,
        chat_match: bool,
        url_calls: RefCell<Vec<(String, String)>>,
        aumid_calls: RefCell<Vec<String>>,
        proto_calls: RefCell<Vec<String>>,
    }

    impl FakeProbes {
        fn new(windows: Vec<ProbeWindow>) -> Self {
            Self {
                windows,
                tab_match: false,
                chat_match: false,
                url_calls: RefCell::new(Vec::new()),
                aumid_calls: RefCell::new(Vec::new()),
                proto_calls: RefCell::new(Vec::new()),
            }
        }
    }

    impl WindowProbe for FakeProbes {
        fn list_windows(&self) -> Vec<ProbeWindow> {
            self.windows.clone()
        }
        fn focus_window(&self, _hwnd: isize) -> bool {
            true
        }
    }

    impl TabProbe for FakeProbes {
        fn select_tab(&self, _hwnd: isize, _t: Option<&str>, _a: &str, _o: &str) -> bool {
            self.tab_match
        }
    }

    impl ChatProbe for FakeProbes {
        fn select_chat(&self, _hwnd: isize, _s: &str, _b: u64) -> bool {
            self.chat_match
        }
    }

    impl Launcher for FakeProbes {
        fn open_url_in_browser(&self, browser_token: &str, url: &str) -> bool {
            self.url_calls
                .borrow_mut()
                .push((browser_token.to_string(), url.to_string()));
            true
        }
        fn open_aumid(&self, aumid: &str) -> bool {
            self.aumid_calls.borrow_mut().push(aumid.to_string());
            true
        }
        fn open_protocol(&self, proto: &str) -> bool {
            self.proto_calls.borrow_mut().push(proto.to_string());
            true
        }
    }

    #[test]
    fn web_whatsapp_matching_tab_and_chat_never_touches_native_launchers() {
        let mut fake = FakeProbes::new(vec![ProbeWindow {
            hwnd: 10,
            title: "WhatsApp - Google Chrome".to_string(),
            process_name: "chrome.exe".to_string(),
            is_browser: true,
        }]);
        fake.tab_match = true;
        fake.chat_match = true;

        let req = ActivationRequest {
            app_id: "Chrome".to_string(),
            app_name: "WhatsApp".to_string(),
            title: "Mom (2)".to_string(),
            body: "Hello".to_string(),
            source_kind: NotificationSourceKind::Web,
            origin_host: Some("web.whatsapp.com".to_string()),
        };

        let out = activate_with_probes(&req, &fake, &fake, &fake, &fake);
        assert_eq!(
            out,
            ActivationOutcome::ChatOpened {
                tier: ActivationTier::UiAutomation
            }
        );
        assert!(fake.aumid_calls.borrow().is_empty());
        assert!(fake.proto_calls.borrow().is_empty());
    }

    #[test]
    fn web_whatsapp_no_tab_opens_url_in_originating_browser_without_native_launch() {
        let fake = FakeProbes::new(vec![ProbeWindow {
            hwnd: 11,
            title: "New Tab - Brave".to_string(),
            process_name: "brave.exe".to_string(),
            is_browser: true,
        }]);

        let req = ActivationRequest {
            app_id: "Brave".to_string(),
            app_name: "WhatsApp".to_string(),
            title: "Alice".to_string(),
            body: "Ping".to_string(),
            source_kind: NotificationSourceKind::Web,
            origin_host: Some("web.whatsapp.com".to_string()),
        };

        let out = activate_with_probes(&req, &fake, &fake, &fake, &fake);
        assert_eq!(out, ActivationOutcome::Launched);
        assert_eq!(
            fake.url_calls.borrow().as_slice(),
            &[("brave".to_string(), "https://web.whatsapp.com".to_string())]
        );
        assert!(fake.aumid_calls.borrow().is_empty());
        assert!(fake.proto_calls.borrow().is_empty());
    }

    #[test]
    fn native_discord_with_channel_in_title_hits_title_match() {
        let fake = FakeProbes::new(vec![ProbeWindow {
            hwnd: 20,
            title: "#general - Discord".to_string(),
            process_name: "discord.exe".to_string(),
            is_browser: false,
        }]);

        let req = ActivationRequest {
            app_id: "com.squirrel.Discord.Discord".to_string(),
            app_name: "Discord".to_string(),
            title: "#general".to_string(),
            body: "New message".to_string(),
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
        };

        let out = activate_with_probes(&req, &fake, &fake, &fake, &fake);
        assert_eq!(
            out,
            ActivationOutcome::ChatOpened {
                tier: ActivationTier::TitleMatch
            }
        );
    }

    #[test]
    fn native_whatsapp_closed_phone_number_uses_deep_link() {
        let fake = FakeProbes::new(Vec::new());
        let req = ActivationRequest {
            app_id: "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App".to_string(),
            app_name: "WhatsApp".to_string(),
            title: "+91 98765 43210".to_string(),
            body: "Hi".to_string(),
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
        };

        let out = activate_with_probes(&req, &fake, &fake, &fake, &fake);
        assert_eq!(
            out,
            ActivationOutcome::ChatOpened {
                tier: ActivationTier::DeepLink
            }
        );
        assert_eq!(
            fake.proto_calls.borrow().as_slice(),
            &["whatsapp://send?phone=919876543210".to_string()]
        );
    }

    #[test]
    fn normal_contact_name_when_closed_never_invents_phone_deep_link() {
        let fake = FakeProbes::new(Vec::new());
        let req = ActivationRequest {
            app_id: "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App".to_string(),
            app_name: "WhatsApp".to_string(),
            title: "Mom".to_string(),
            body: "Call me".to_string(),
            source_kind: NotificationSourceKind::Native,
            origin_host: None,
        };

        let out = activate_with_probes(&req, &fake, &fake, &fake, &fake);
        assert_eq!(out, ActivationOutcome::Launched);
        assert!(fake.proto_calls.borrow().is_empty());
        assert_eq!(
            fake.aumid_calls.borrow().as_slice(),
            &["5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App".to_string()]
        );
    }
}
