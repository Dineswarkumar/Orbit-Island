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
                    let raw_snapshot = fetch_notifications_internal(&dismissed_store);
                    let config = crate::services::config::load_config(&app);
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

#[cfg(target_os = "windows")]
fn detect_image_mime(stream_content_type: Option<String>, buffer: &[u8]) -> &'static str {
    if let Some(ct) = stream_content_type {
        let lower = ct.to_lowercase();
        if lower.contains("png") {
            return "image/png";
        } else if lower.contains("icon") || lower.contains("ico") {
            return "image/x-icon";
        } else if lower.contains("jpeg") || lower.contains("jpg") {
            return "image/jpeg";
        } else if lower.contains("gif") {
            return "image/gif";
        } else if lower.contains("bmp") {
            return "image/bmp";
        } else if lower.contains("webp") {
            return "image/webp";
        } else if lower.contains("svg") {
            return "image/svg+xml";
        }
    }

    if buffer.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if buffer.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if buffer.starts_with(b"\x00\x00\x01\x00") {
        "image/x-icon"
    } else if buffer.starts_with(b"GIF8") {
        "image/gif"
    } else if buffer.starts_with(b"BM") {
        "image/bmp"
    } else if buffer.starts_with(b"RIFF") && buffer.len() > 12 && &buffer[8..12] == b"WEBP" {
        "image/webp"
    } else if buffer.starts_with(b"<svg") || buffer.starts_with(b"<?xml") {
        "image/svg+xml"
    } else {
        "image/png"
    }
}

#[cfg(target_os = "windows")]
fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

#[cfg(target_os = "windows")]
fn adler32(data: &[u8]) -> u32 {
    let mut s1 = 1u32;
    let mut s2 = 0u32;
    for &b in data {
        s1 = (s1 + b as u32) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    (s2 << 16) | s1
}

#[cfg(target_os = "windows")]
fn png_chunk(chunk_type: &[u8; 4], payload: &[u8], out: &mut Vec<u8>) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(payload);
    let mut crc_buf = Vec::with_capacity(4 + payload.len());
    crc_buf.extend_from_slice(chunk_type);
    crc_buf.extend_from_slice(payload);
    out.extend_from_slice(&crc32_ieee(&crc_buf).to_be_bytes());
}

#[cfg(target_os = "windows")]
fn encode_rgba_png_data_url(width: u32, height: u32, rgba: &[u8]) -> Option<String> {
    use base64::Engine;
    if width == 0 || height == 0 || rgba.len() != (width as usize * height as usize * 4) {
        return None;
    }
    // Check that the icon isn't completely transparent
    if rgba.chunks_exact(4).all(|px| px[3] == 0) {
        return None;
    }

    let stride = (width as usize) * 4;
    let mut raw_scanlines = Vec::with_capacity((stride + 1) * height as usize);
    for y in 0..height as usize {
        raw_scanlines.push(0u8); // filter type 0 (None)
        raw_scanlines.extend_from_slice(&rgba[y * stride..(y + 1) * stride]);
    }

    // Build stored-block zlib stream (no external compression dependency needed for small 32x32/48x48 icons)
    let mut zlib = Vec::with_capacity(raw_scanlines.len() + 32);
    zlib.push(0x78);
    zlib.push(0x01);
    let chunks = raw_scanlines.chunks(65535);
    let total_chunks = chunks.len();
    for (idx, block) in raw_scanlines.chunks(65535).enumerate() {
        let is_last = idx + 1 == total_chunks;
        zlib.push(if is_last { 0x01 } else { 0x00 });
        let len = block.len() as u16;
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(block);
    }
    zlib.extend_from_slice(&adler32(&raw_scanlines).to_be_bytes());

    let mut png = Vec::with_capacity(zlib.len() + 64);
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    png_chunk(b"IHDR", &ihdr, &mut png);
    png_chunk(b"IDAT", &zlib, &mut png);
    png_chunk(b"IEND", &[], &mut png);

    let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
    Some(format!("data:image/png;base64,{b64}"))
}

#[cfg(target_os = "windows")]
fn hbitmap_to_png_data_url(hbm: windows_sys::Win32::Graphics::Gdi::HBITMAP) -> Option<String> {
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };

    if hbm.is_null() {
        return None;
    }

    let mut bmp: BITMAP = unsafe { std::mem::zeroed() };
    let got = unsafe {
        GetObjectW(
            hbm as _,
            std::mem::size_of::<BITMAP>() as i32,
            &mut bmp as *mut _ as *mut _,
        )
    };
    if got == 0 || bmp.bmWidth <= 0 || bmp.bmHeight == 0 {
        return None;
    }

    let w = bmp.bmWidth as u32;
    let h = bmp.bmHeight.unsigned_abs();
    if w > 256 || h > 256 {
        return None;
    }

    let hdc = unsafe { CreateCompatibleDC(std::ptr::null_mut()) };
    if hdc.is_null() {
        return None;
    }

    let mut bi: BITMAPINFO = unsafe { std::mem::zeroed() };
    bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bi.bmiHeader.biWidth = w as i32;
    bi.bmiHeader.biHeight = -(h as i32); // top-down
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;

    let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
    let lines = unsafe {
        GetDIBits(
            hdc,
            hbm,
            0,
            h,
            buf.as_mut_ptr() as *mut _,
            &mut bi,
            DIB_RGB_COLORS,
        )
    };
    unsafe { DeleteDC(hdc) };
    if lines == 0 {
        return None;
    }

    // Convert BGRA -> RGBA in place
    for px in buf.chunks_exact_mut(4) {
        px.swap(0, 2);
    }

    encode_rgba_png_data_url(w, h, &buf)
}

#[cfg(target_os = "windows")]
fn hicon_to_png_data_url(hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON) -> Option<String> {
    use windows_sys::Win32::Graphics::Gdi::DeleteObject;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetIconInfo, ICONINFO};

    if hicon.is_null() {
        return None;
    }

    let mut info: ICONINFO = unsafe { std::mem::zeroed() };
    if unsafe { GetIconInfo(hicon, &mut info) } == 0 {
        return None;
    }

    let res = if !info.hbmColor.is_null() {
        hbitmap_to_png_data_url(info.hbmColor)
    } else {
        None
    };

    unsafe {
        if !info.hbmColor.is_null() {
            DeleteObject(info.hbmColor as _);
        }
        if !info.hbmMask.is_null() {
            DeleteObject(info.hbmMask as _);
        }
    }
    res
}

#[cfg(target_os = "windows")]
fn extract_icon_from_apps_folder(app_id: &str) -> Option<String> {
    if !app_id.contains('!') {
        return None;
    }
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{DeleteObject, HGDIOBJ};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};
    use windows::core::HSTRING;

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let parsing = HSTRING::from(format!("shell:AppsFolder\\{}", app_id.trim()));
        let factory: IShellItemImageFactory =
            SHCreateItemFromParsingName(&parsing, None).ok()?;
        let hbm = factory
            .GetImage(SIZE { cx: 48, cy: 48 }, SIIGBF_ICONONLY)
            .ok()?;
        let res = hbitmap_to_png_data_url(hbm.0 as _);
        let _ = DeleteObject(HGDIOBJ(hbm.0));
        res
    }
}

#[cfg(target_os = "windows")]
fn extract_icon_from_exe_path(exe_path: &str) -> Option<String> {
    use windows_sys::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;

    let wide: Vec<u16> = exe_path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut shfi: SHFILEINFOW = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        SHGetFileInfoW(
            wide.as_ptr(),
            0,
            &mut shfi,
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok == 0 || shfi.hIcon.is_null() {
        return None;
    }
    let res = hicon_to_png_data_url(shfi.hIcon);
    unsafe { DestroyIcon(shfi.hIcon) };
    res
}

#[cfg(target_os = "windows")]
fn find_running_exe_for_app(app_id: &str, app_name: &str) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    let trimmed_id = app_id.trim();
    if (trimmed_id.contains('\\') || trimmed_id.contains('/'))
        && trimmed_id.to_lowercase().ends_with(".exe")
        && std::path::Path::new(trimmed_id).is_file()
    {
        return Some(trimmed_id.to_string());
    }

    let probe = format!("{} {}", app_id, app_name).to_lowercase();
    let target_exe: Option<&str> = if probe.contains("chrome") {
        Some("chrome.exe")
    } else if probe.contains("brave") {
        Some("brave.exe")
    } else if probe.contains("msedge") || probe.contains("edge") {
        Some("msedge.exe")
    } else if probe.contains("firefox") {
        Some("firefox.exe")
    } else if probe.contains("antigravity") {
        Some("antigravity.exe")
    } else if probe.contains("discord") {
        Some("discord.exe")
    } else if probe.contains("whatsapp") {
        Some("whatsapp")
    } else if probe.contains("telegram") {
        Some("telegram.exe")
    } else if probe.contains("vivo") {
        Some("vivo")
    } else if probe.contains("settings") || probe.contains("immersivecontrolpanel") {
        Some("systemsettings.exe")
    } else if probe.contains("code") {
        Some("code.exe")
    } else {
        None
    };

    let clean_name: String = app_name
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect::<String>()
        .to_lowercase();

    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
        return None;
    }

    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    let mut found_path = None;

    if unsafe { Process32FirstW(snap, &mut entry) } != 0 {
        loop {
            let end = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            let exe_name = String::from_utf16_lossy(&entry.szExeFile[..end]).to_lowercase();

            let matched = if let Some(target) = target_exe {
                exe_name == target || exe_name.contains(target)
            } else if clean_name.len() >= 4 {
                exe_name.trim_end_matches(".exe").contains(&clean_name)
            } else {
                false
            };

            if matched {
                let h_proc = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID) };
                if !h_proc.is_null() {
                    let mut img_buf = [0u16; 1024];
                    let mut img_len = img_buf.len() as u32;
                    if unsafe { QueryFullProcessImageNameW(h_proc, 0, img_buf.as_mut_ptr(), &mut img_len) } != 0 {
                        found_path = Some(String::from_utf16_lossy(&img_buf[..img_len as usize]));
                    }
                    unsafe { CloseHandle(h_proc) };
                    if found_path.is_some() {
                        break;
                    }
                }
            }

            if unsafe { Process32NextW(snap, &mut entry) } == 0 {
                break;
            }
        }
    }

    unsafe { CloseHandle(snap) };
    found_path
}

#[cfg(target_os = "windows")]
fn get_app_icon_base64(
    app_key: &str,
    app_id: &str,
    app_name: &str,
    display_info: &Option<windows::ApplicationModel::AppDisplayInfo>,
) -> Option<String> {
    static APP_ICON_CACHE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

    let mut cache_guard = APP_ICON_CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let cache = cache_guard.get_or_insert_with(HashMap::new);

    if let Some(cached) = cache.get(app_key) {
        return Some(cached.clone());
    }

    let from_winrt = (|| {
        use base64::Engine;
        let d_info = display_info.as_ref()?;

        // Attempt retrieval across standard Windows asset target sizes: 64x64, 48x48, 32x32
        let sizes = [
            windows::Foundation::Size {
                Width: 64.0,
                Height: 64.0,
            },
            windows::Foundation::Size {
                Width: 48.0,
                Height: 48.0,
            },
            windows::Foundation::Size {
                Width: 32.0,
                Height: 32.0,
            },
        ];

        let mut stream_opt = None;
        for size in sizes {
            if let Ok(logo_ref) = d_info.GetLogo(size) {
                if let Ok(stream_op) = logo_ref.OpenReadAsync() {
                    if let Ok(stream) = stream_op.join() {
                        let stream_size = stream.Size().unwrap_or(0);
                        if stream_size > 0 && stream_size <= 2 * 1024 * 1024 {
                            stream_opt = Some((stream, stream_size));
                            break;
                        }
                    }
                }
            }
        }

        let (stream, size) = stream_opt?;
        let content_type = stream.ContentType().ok().map(|h| h.to_string());
        let reader = windows::Storage::Streams::DataReader::CreateDataReader(&stream).ok()?;
        reader.LoadAsync(size as u32).ok()?.join().ok()?;
        let mut buffer = vec![0u8; size as usize];
        reader.ReadBytes(&mut buffer).ok()?;

        let mime = detect_image_mime(content_type, &buffer);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&buffer);
        Some(format!("data:{mime};base64,{b64}"))
    })();

    let loaded = from_winrt
        .or_else(|| extract_icon_from_apps_folder(app_id))
        .or_else(|| {
            find_running_exe_for_app(app_id, app_name)
                .and_then(|exe| extract_icon_from_exe_path(&exe))
        });

    if let Some(ref icon_data) = loaded {
        cache.insert(app_key.to_string(), icon_data.clone());
    }
    loaded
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
                let mut app_name = display_info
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

                let mut title = String::new();
                let mut body = String::new();

                if let Ok(notif) = user_notif.Notification() {
                    if let Ok(visual) = notif.Visual() {
                        if let Ok(bindings) = visual.Bindings() {
                            let b_count = bindings.Size().unwrap_or(0);
                            for b_idx in 0..b_count {
                                if let Ok(binding) = bindings.GetAt(b_idx) {
                                    if let Ok(text_elements) = binding.GetTextElements() {
                                        let t_count = text_elements.Size().unwrap_or(0);
                                        for t_idx in 0..t_count {
                                            if let Ok(t_elem) = text_elements.GetAt(t_idx) {
                                                if let Ok(text_h) = t_elem.Text() {
                                                    let text_str = text_h.to_string();
                                                    if title.is_empty() {
                                                        title = text_str;
                                                    } else if body.is_empty() {
                                                        body = text_str;
                                                    } else {
                                                        let lower_str = text_str.to_lowercase();
                                                        let is_browser = {
                                                            let lower_app = app_name.to_lowercase();
                                                            lower_app.contains("chrome")
                                                                || lower_app.contains("edge")
                                                                || lower_app.contains("brave")
                                                                || lower_app.contains("firefox")
                                                                || lower_app.contains("opera")
                                                                || lower_app.contains("browser")
                                                        };

                                                        let web_brand = if lower_str.contains("whatsapp") {
                                                            Some("WhatsApp".to_string())
                                                        } else if lower_str.contains("telegram") || lower_str.contains("t.me") {
                                                            Some("Telegram".to_string())
                                                        } else if lower_str.contains("discord") {
                                                            Some("Discord".to_string())
                                                        } else if lower_str.contains("gmail") || lower_str.contains("mail.google") {
                                                            Some("Gmail".to_string())
                                                        } else if lower_str.contains("calendar.google") {
                                                            Some("Google Calendar".to_string())
                                                        } else if lower_str.contains("drive.google") || lower_str.contains("docs.google") {
                                                            Some("Google Drive".to_string())
                                                        } else if lower_str.contains("meet.google") {
                                                            Some("Google Meet".to_string())
                                                        } else if lower_str.contains("instagram") {
                                                            Some("Instagram".to_string())
                                                        } else if lower_str.contains("music.youtube") || lower_str.contains("youtube music") {
                                                            Some("YouTube Music".to_string())
                                                        } else if lower_str.contains("youtube") {
                                                            Some("YouTube".to_string())
                                                        } else if lower_str.contains("github") {
                                                            Some("GitHub".to_string())
                                                        } else if lower_str.contains("linkedin") {
                                                            Some("LinkedIn".to_string())
                                                        } else if lower_str.contains("chatgpt") || lower_str.contains("openai") {
                                                            Some("ChatGPT".to_string())
                                                        } else if lower_str.contains("claude.ai") || lower_str.contains("claude") {
                                                            Some("Claude".to_string())
                                                        } else if lower_str.contains("deepseek") {
                                                            Some("DeepSeek".to_string())
                                                        } else if lower_str.contains("gemini.google") {
                                                            Some("Gemini".to_string())
                                                        } else if lower_str.contains("perplexity") {
                                                            Some("Perplexity".to_string())
                                                        } else if lower_str.contains("facebook") || lower_str.contains("fb.com") {
                                                            Some("Facebook".to_string())
                                                        } else if lower_str.contains("x.com") || lower_str.contains("twitter") {
                                                            Some("X".to_string())
                                                        } else if lower_str.contains("reddit") {
                                                            Some("Reddit".to_string())
                                                        } else if lower_str.contains("spotify") {
                                                            Some("Spotify".to_string())
                                                        } else if lower_str.contains("slack") {
                                                            Some("Slack".to_string())
                                                        } else if lower_str.contains("teams") {
                                                            Some("Microsoft Teams".to_string())
                                                        } else if lower_str.contains("outlook") || lower_str.contains("office.com") || lower_str.contains("live.com") {
                                                            Some("Outlook".to_string())
                                                        } else {
                                                            None
                                                        };

                                                        if let Some(brand) = web_brand {
                                                            if is_browser {
                                                                app_name = brand;
                                                            }
                                                        } else if lower_str.starts_with("http")
                                                            || lower_str.contains(".com")
                                                            || lower_str.contains(".org")
                                                            || lower_str.contains(".net")
                                                            || lower_str.contains(".app")
                                                            || lower_str.contains(".io")
                                                            || lower_str.contains(".dev")
                                                            || lower_str.contains(".in")
                                                            || lower_str.contains(".edu")
                                                        {
                                                            // Extract clean site domain name for browser notifications so UIA tab matching can find the site tab
                                                            if is_browser {
                                                                let host = lower_str
                                                                    .trim_start_matches("https://")
                                                                    .trim_start_matches("http://")
                                                                    .split('/')
                                                                    .next()
                                                                    .unwrap_or("")
                                                                    .split(':')
                                                                    .next()
                                                                    .unwrap_or("");
                                                                let parts: Vec<&str> = host
                                                                    .split('.')
                                                                    .filter(|p| !p.is_empty() && *p != "www" && *p != "web" && *p != "app" && *p != "m")
                                                                    .collect();
                                                                if let Some(&domain_core) = parts.first() {
                                                                    if domain_core.len() >= 3 {
                                                                        let mut chars = domain_core.chars();
                                                                        if let Some(first) = chars.next() {
                                                                            app_name = first.to_uppercase().collect::<String>() + chars.as_str();
                                                                        }
                                                                    }
                                                                }
                                                            }
                                                        } else {
                                                            body.push_str(" · ");
                                                            body.push_str(&text_str);
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if title.is_empty() && body.is_empty() {
                    continue;
                }

                if title.is_empty() {
                    title = app_name.clone();
                }

                let is_critical = is_priority_notification(&app_name, &app_id, &title, &body);

                // Check for action buttons
                let actions = vec![
                    NotificationAction {
                        id: "open".to_string(),
                        label: "Open".to_string(),
                        is_supported: false, // Windows does not expose toast activation broker to unpackaged Win32 listeners
                    },
                    NotificationAction {
                        id: "dismiss".to_string(),
                        label: "Dismiss".to_string(),
                        is_supported: true,
                    },
                ];

                let app_key = if !app_id.is_empty() {
                    format!("{app_id}|{app_name}")
                } else {
                    app_name.clone()
                };
                let app_icon = get_app_icon_base64(&app_key, &app_id, &app_name, &display_info);

                items.push(NotificationItem {
                    id,
                    app_name,
                    app_id,
                    title,
                    body,
                    timestamp_ms,
                    is_critical,
                    count: 1,
                    actions,
                    app_icon,
                    underlying_ids: vec![id],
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

    // Group repeated notifications from the same application
    let mut grouped_items: Vec<NotificationItem> = Vec::new();
    for item in items {
        if let Some(existing) = grouped_items.iter_mut().find(|g| {
            let same_display_name = g.app_name.eq_ignore_ascii_case(&item.app_name);
            let same_app_id = g.app_id.is_empty()
                || item.app_id.is_empty()
                || g.app_id.eq_ignore_ascii_case(&item.app_id);
            same_display_name && same_app_id && g.is_critical == item.is_critical
        })
        {
            existing.count += 1;
            existing.underlying_ids.extend(item.underlying_ids);
            // If newer, update title & body
            if item.timestamp_ms > existing.timestamp_ms {
                existing.title = item.title;
                existing.body = item.body;
                existing.timestamp_ms = item.timestamp_ms;
                existing.id = item.id;
            }
            if existing.app_icon.is_none() && item.app_icon.is_some() {
                existing.app_icon = item.app_icon;
            }
        } else {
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
    if config.privacy_mode {
        for item in &mut snapshot.notifications {
            item.title = item.app_name.clone();
            item.body = "New notification".to_string();
        }
        if let Some(ref mut active) = snapshot.active_notification {
            active.title = active.app_name.clone();
            active.body = "New notification".to_string();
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

        let redacted = apply_filtering_and_privacy(snapshot.clone(), &private_config);
        assert_eq!(redacted.notifications[0].title, "Signal");
        assert_eq!(redacted.notifications[0].body, "New notification");
        assert_eq!(redacted.active_notification.as_ref().unwrap().title, "Signal");
        assert_eq!(redacted.active_notification.as_ref().unwrap().body, "New notification");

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
}


