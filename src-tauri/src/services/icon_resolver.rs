use base64::Engine;
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_WEB_ICON_BYTES: usize = 512 * 1024;
const HTTP_TIMEOUT: Duration = Duration::from_secs(4);

static NATIVE_ICON_CACHE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
static NATIVE_MISS_CACHE: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

static WEB_ICON_CACHE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
static WEB_MISS_CACHE: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
static IN_FLIGHT_HOSTS: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static ICON_KEY_STORE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn fnv1a_64(s: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

pub fn register_icon_data_url(namespace: &str, id: &str, data_url: String) -> String {
    let key = if namespace == "web" {
        format!("web:{}", sanitize_host_filename(id))
    } else {
        format!("{namespace}:{:016x}", fnv1a_64(&id.to_ascii_lowercase()))
    };
    let mut guard = ICON_KEY_STORE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let store = guard.get_or_insert_with(HashMap::new);
    if store.len() > 256 {
        store.clear();
    }
    store.insert(key.clone(), data_url);
    key
}

pub fn get_icon_by_key(key: &str) -> Option<String> {
    let mut guard = ICON_KEY_STORE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.get_or_insert_with(HashMap::new).get(key).cloned()
}

#[cfg(target_os = "windows")]
pub fn resolve_native_app_icon_key(
    app_id: &str,
    app_name: &str,
    display_info: &Option<windows::ApplicationModel::AppDisplayInfo>,
) -> Option<String> {
    let id_for_key = if !app_id.trim().is_empty() {
        app_id.trim()
    } else {
        app_name.trim()
    };
    let data_url = resolve_native_app_icon(app_id, app_name, display_info)?;
    Some(register_icon_data_url("native", id_for_key, data_url))
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_native_app_icon_key(
    _app_id: &str,
    _app_name: &str,
    _display_info: &Option<()>,
) -> Option<String> {
    None
}

pub fn resolve_web_favicon_key(origin_host: &str, privacy_mode: bool) -> Option<String> {
    let data_url = resolve_web_favicon(origin_host, privacy_mode)?;
    Some(register_icon_data_url("web", origin_host, data_url))
}

pub fn is_non_blank_rgba(rgba: &[u8]) -> bool {
    rgba.as_chunks::<4>().0.iter().any(|px| px[3] > 8)
}

pub fn detect_image_mime(stream_content_type: Option<String>, buffer: &[u8]) -> &'static str {
    if let Some(ct) = stream_content_type {
        let lower = ct.to_lowercase();
        if lower.contains("png") {
            return "image/png";
        } else if lower.contains("jpeg") || lower.contains("jpg") {
            return "image/jpeg";
        } else if lower.contains("icon") || lower.contains("ico") {
            return "image/x-icon";
        } else if lower.contains("svg") {
            return "image/svg+xml";
        } else if lower.contains("webp") {
            return "image/webp";
        } else if lower.contains("gif") {
            return "image/gif";
        }
    }

    if buffer.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if buffer.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if buffer.starts_with(b"GIF87a") || buffer.starts_with(b"GIF89a") {
        "image/gif"
    } else if buffer.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        "image/x-icon"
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

pub fn validate_image_bytes(mime: &str, bytes: &[u8]) -> bool {
    if bytes.len() < 32 {
        return false;
    }
    if mime == "image/png" {
        return decode_png_non_blank(bytes).is_some();
    }
    true
}

fn decode_png_rgba(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    let width = info.width;
    let height = info.height;
    if width == 0 || height == 0 || width > 1024 || height > 1024 {
        return None;
    }
    let buf_size = reader.output_buffer_size();
    if buf_size == 0 || buf_size > 4 * 1024 * 1024 {
        return None;
    }
    let mut buf = vec![0u8; buf_size];
    let frame = reader.next_frame(&mut buf).ok()?;
    let raw = &buf[..frame.buffer_size()];
    let rgba = match frame.color_type {
        png::ColorType::Rgba => raw.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((width * height * 4) as usize);
            for px in raw.as_chunks::<3>().0 {
                out.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((width * height * 4) as usize);
            for px in raw.as_chunks::<2>().0 {
                out.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity((width * height * 4) as usize);
            for &g in raw {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::Indexed => return None,
    };
    Some((width, height, rgba))
}

fn decode_png_non_blank(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let (w, h, rgba) = decode_png_rgba(bytes)?;
    if !is_non_blank_rgba(&rgba) {
        return None;
    }
    // Also reject opaque images whose RGB pixels are completely zeroed
    let has_visible_rgb_or_alpha = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .any(|px| px[3] > 8 && (px[0] > 0 || px[1] > 0 || px[2] > 0 || px[3] == 255));
    if !has_visible_rgb_or_alpha {
        return None;
    }
    Some((w, h, rgba))
}

/// Crops away excess transparent padding around an RGBA glyph so icons from different
/// apps (e.g. padded UWP tiles vs full-bleed icons) render at uniform visual scale.
pub fn trim_transparent_padding_rgba(
    width: u32,
    height: u32,
    rgba: &[u8],
) -> Option<(u32, u32, Vec<u8>)> {
    if width == 0 || height == 0 || rgba.len() != (width as usize) * (height as usize) * 4 {
        return None;
    }

    let mut min_x = width;
    let mut min_y = height;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut has_visible = false;

    for y in 0..height {
        for x in 0..width {
            let alpha = rgba[((y * width + x) * 4 + 3) as usize];
            if alpha >= 16 {
                has_visible = true;
                if x < min_x {
                    min_x = x;
                }
                if x > max_x {
                    max_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if y > max_y {
                    max_y = y;
                }
            }
        }
    }

    if !has_visible {
        return None;
    }

    let bw = max_x - min_x + 1;
    let bh = max_y - min_y + 1;
    let side = bw.max(bh);

    // Only crop when significant transparent margin (>12%) exists.
    if side >= (width.max(height) * 88) / 100 {
        return Some((width, height, rgba.to_vec()));
    }

    let pad = ((side as f32) * 0.04).round().max(1.0) as u32;
    let out_side = side + pad * 2;
    let mut out_rgba = vec![0u8; (out_side as usize) * (out_side as usize) * 4];
    let dst_x0 = pad + (side - bw) / 2;
    let dst_y0 = pad + (side - bh) / 2;

    for sy in 0..bh {
        for sx in 0..bw {
            let src_idx = (((min_y + sy) * width + (min_x + sx)) * 4) as usize;
            let dst_idx = (((dst_y0 + sy) * out_side + (dst_x0 + sx)) * 4) as usize;
            out_rgba[dst_idx..dst_idx + 4].copy_from_slice(&rgba[src_idx..src_idx + 4]);
        }
    }

    Some((out_side, out_side, out_rgba))
}

pub fn encode_rgba_to_png_bytes(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    if width == 0 || height == 0 || rgba.len() != (width as usize) * (height as usize) * 4 {
        return None;
    }
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(out)
}

pub fn encode_rgba_to_png_data_url(width: u32, height: u32, rgba: &[u8]) -> Option<String> {
    let (tw, th, trimmed) = trim_transparent_padding_rgba(width, height, rgba)
        .unwrap_or_else(|| (width, height, rgba.to_vec()));
    let png_bytes = encode_rgba_to_png_bytes(tw, th, &trimmed)?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Some(format!("data:image/png;base64,{b64}"))
}

fn normalize_png_to_data_url(png_bytes: &[u8]) -> Option<String> {
    if let Some((w, h, rgba)) = decode_png_rgba(png_bytes)
        && let Some((tw, th, trimmed)) = trim_transparent_padding_rgba(w, h, &rgba)
        && let Some(normalized_bytes) = encode_rgba_to_png_bytes(tw, th, &trimmed)
    {
        let b64 = base64::engine::general_purpose::STANDARD.encode(&normalized_bytes);
        return Some(format!("data:image/png;base64,{b64}"));
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
    Some(format!("data:image/png;base64,{b64}"))
}

fn is_negatively_cached(
    cache_mutex: &Mutex<Option<HashMap<String, Instant>>>,
    key: &str,
) -> bool {
    let mut guard = cache_mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if let Some(&ts) = map.get(key) {
        if ts.elapsed() < NEGATIVE_CACHE_TTL {
            return true;
        }
        map.remove(key);
    }
    false
}

fn record_negative_cache(cache_mutex: &Mutex<Option<HashMap<String, Instant>>>, key: &str) {
    let mut guard = cache_mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() > 256 {
        map.retain(|_, ts| ts.elapsed() < NEGATIVE_CACHE_TTL);
    }
    map.insert(key.to_string(), Instant::now());
}

#[cfg(target_os = "windows")]
pub fn resolve_native_app_icon(
    app_id: &str,
    app_name: &str,
    display_info: &Option<windows::ApplicationModel::AppDisplayInfo>,
) -> Option<String> {
    let key_raw = if !app_id.trim().is_empty() {
        app_id.trim()
    } else {
        app_name.trim()
    };
    if key_raw.is_empty() {
        return None;
    }
    let cache_key = key_raw.to_lowercase();

    {
        let mut guard = NATIVE_ICON_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let cache = guard.get_or_insert_with(HashMap::new);
        if let Some(hit) = cache.get(&cache_key) {
            return Some(hit.clone());
        }
    }

    if is_negatively_cached(&NATIVE_MISS_CACHE, &cache_key) {
        return None;
    }

    let resolved = resolve_from_display_info(display_info)
        .or_else(|| resolve_from_apps_folder(app_id))
        .or_else(|| resolve_from_running_process(app_id, app_name));

    match resolved {
        Some(data_url) => {
            let mut guard = NATIVE_ICON_CACHE
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let cache = guard.get_or_insert_with(HashMap::new);
            cache.insert(cache_key, data_url.clone());
            Some(data_url)
        }
        None => {
            record_negative_cache(&NATIVE_MISS_CACHE, &cache_key);
            None
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_native_app_icon(
    _app_id: &str,
    _app_name: &str,
    _display_info: &Option<()>,
) -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn resolve_from_display_info(
    display_info: &Option<windows::ApplicationModel::AppDisplayInfo>,
) -> Option<String> {
    let d_info = display_info.as_ref()?;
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
        if let Ok(logo_ref) = d_info.GetLogo(size)
            && let Ok(stream_op) = logo_ref.OpenReadAsync()
            && let Ok(stream) = stream_op.join()
        {
            let stream_size = stream.Size().unwrap_or(0);
            if stream_size > 0 && stream_size <= 2 * 1024 * 1024 {
                stream_opt = Some((stream, stream_size));
                break;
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
    if !validate_image_bytes(mime, &buffer) {
        return None;
    }
    if mime == "image/png" {
        return normalize_png_to_data_url(&buffer);
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&buffer);
    Some(format!("data:{mime};base64,{b64}"))
}

#[cfg(target_os = "windows")]
fn resolve_from_apps_folder(app_id: &str) -> Option<String> {
    let trimmed = app_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsing_name = format!("shell:AppsFolder\\{trimmed}");
    extract_shell_item_icon(&parsing_name)
}

#[cfg(target_os = "windows")]
fn extract_shell_item_icon(parsing_name: &str) -> Option<String> {
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{
        BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CreateCompatibleDC, DIB_RGB_COLORS,
        DeleteDC, DeleteObject, GetDIBits, GetObjectW, HBITMAP, HGDIOBJ,
    };
    use windows::Win32::System::Com::IBindCtx;
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY,
    };
    use windows_core::HSTRING;

    let path_h = HSTRING::from(parsing_name);
    let factory: IShellItemImageFactory =
        unsafe { SHCreateItemFromParsingName(&path_h, None::<&IBindCtx>) }.ok()?;

    let size = SIZE { cx: 64, cy: 64 };
    let hbitmap: HBITMAP = unsafe { factory.GetImage(size, SIIGBF_BIGGERSIZEOK) }
        .or_else(|_| unsafe { factory.GetImage(size, SIIGBF_ICONONLY) })
        .ok()?;

    if hbitmap.is_invalid() {
        return None;
    }

    struct HBitmapGuard(HBITMAP);
    impl Drop for HBitmapGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(self.0.0));
            }
        }
    }
    let _hbmp_guard = HBitmapGuard(hbitmap);

    let mut bmp = BITMAP::default();
    let got = unsafe {
        GetObjectW(
            HGDIOBJ(hbitmap.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bmp as *mut BITMAP as *mut core::ffi::c_void),
        )
    };
    if got == 0 || bmp.bmWidth <= 0 || bmp.bmHeight <= 0 || bmp.bmWidth > 512 || bmp.bmHeight > 512 {
        return None;
    }

    let width = bmp.bmWidth as u32;
    let height = bmp.bmHeight as u32;
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            biHeight: -(height as i32), // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    let hdc = unsafe { CreateCompatibleDC(None) };
    if hdc.is_invalid() {
        return None;
    }
    struct HdcGuard(windows::Win32::Graphics::Gdi::HDC);
    impl Drop for HdcGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = DeleteDC(self.0);
            }
        }
    }
    let _hdc_guard = HdcGuard(hdc);

    let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];
    let lines = unsafe {
        GetDIBits(
            hdc,
            hbitmap,
            0,
            height,
            Some(bgra.as_mut_ptr() as *mut core::ffi::c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 {
        return None;
    }

    let has_any_alpha = bgra.as_chunks::<4>().0.iter().any(|px| px[3] > 0);
    let mut rgba = Vec::with_capacity(bgra.len());
    for px in bgra.as_chunks::<4>().0 {
        let b = px[0];
        let g = px[1];
        let r = px[2];
        let a = if has_any_alpha {
            px[3]
        } else if r > 0 || g > 0 || b > 0 {
            255
        } else {
            0
        };
        rgba.extend_from_slice(&[r, g, b, a]);
    }

    if !is_non_blank_rgba(&rgba) {
        return None;
    }

    encode_rgba_to_png_data_url(width, height, &rgba)
}

#[cfg(target_os = "windows")]
fn resolve_from_running_process(app_id: &str, app_name: &str) -> Option<String> {
    let tokens = collect_match_tokens(app_id, app_name);
    if tokens.is_empty() {
        return None;
    }
    let exe_path = find_matching_process_exe(&tokens)?;
    extract_shell_item_icon(&exe_path)
}

#[cfg(target_os = "windows")]
fn collect_match_tokens(app_id: &str, app_name: &str) -> Vec<String> {
    let mut out = Vec::new();
    for raw in [app_id, app_name] {
        let lower = raw.trim().to_lowercase();
        if lower.is_empty() {
            continue;
        }
        // Check last segment after '.' or '\' or '!' or ' '
        let before_bang = lower.split('!').next().unwrap_or(&lower);
        let before_underscore = before_bang.split('_').next().unwrap_or(before_bang);
        if let Some(last) = before_underscore
            .split(['.', '\\', '/'])
            .rfind(|s| !s.is_empty())
        {
            let clean = last.trim_end_matches(".exe");
            if clean.len() >= 3 && !is_generic_app_token(clean) && !out.contains(&clean.to_string()) {
                out.push(clean.to_string());
            }
        }
        for tok in lower.split(|c: char| !c.is_alphanumeric()) {
            let clean = tok.trim_end_matches("exe");
            if clean.len() >= 4 && !is_generic_app_token(clean) && !out.contains(&clean.to_string()) {
                out.push(clean.to_string());
            }
        }
    }
    out
}

#[cfg(target_os = "windows")]
fn is_generic_app_token(token: &str) -> bool {
    matches!(
        token,
        "app"
            | "apps"
            | "com"
            | "org"
            | "net"
            | "microsoft"
            | "windows"
            | "desktop"
            | "client"
            | "squirrel"
            | "exe"
            | "win32"
            | "system"
            | "notification"
    )
}

#[cfg(target_os = "windows")]
fn find_matching_process_exe(tokens: &[String]) -> Option<String> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return None;
        }
        struct SnapGuard(windows_sys::Win32::Foundation::HANDLE);
        impl Drop for SnapGuard {
            fn drop(&mut self) {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
        let _snap_guard = SnapGuard(snap);

        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) == 0 {
            return None;
        }

        loop {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            let exe_name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
            let exe_stem = exe_name.trim_end_matches(".exe");

            let matched = tokens
                .iter()
                .any(|tok| exe_stem == tok || exe_stem.contains(tok));
            if matched && entry.th32ProcessID != 0 {
                let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                if !h_proc.is_null() {
                    let mut buf = [0u16; 1024];
                    let mut buf_len = buf.len() as u32;
                    let ok = QueryFullProcessImageNameW(h_proc, 0, buf.as_mut_ptr(), &mut buf_len);
                    CloseHandle(h_proc);
                    if ok != 0 && buf_len > 0 {
                        let path = String::from_utf16_lossy(&buf[..buf_len as usize]);
                        if !path.is_empty() {
                            return Some(path);
                        }
                    }
                }
            }

            if Process32NextW(snap, &mut entry) == 0 {
                break;
            }
        }
    }
    None
}

fn is_disallowed_web_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    if h.is_empty() || h == "localhost" || h.ends_with(".local") || h.ends_with(".localhost") {
        return true;
    }
    if h.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    false
}

fn sanitize_host_filename(host: &str) -> String {
    host.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect()
}

fn web_icon_cache_path(host: &str) -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")?;
    Some(
        PathBuf::from(base)
            .join("orbit")
            .join("web-icons")
            .join(format!("{}.png", sanitize_host_filename(host))),
    )
}

#[cfg(target_os = "windows")]
pub fn resolve_web_favicon(origin_host: &str, privacy_mode: bool) -> Option<String> {
    if privacy_mode {
        return None;
    }
    let host = origin_host.trim().to_ascii_lowercase();
    if is_disallowed_web_host(&host) {
        return None;
    }

    {
        let mut guard = WEB_ICON_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let cache = guard.get_or_insert_with(HashMap::new);
        if let Some(hit) = cache.get(&host) {
            return Some(hit.clone());
        }
    }

    if let Some(disk_path) = web_icon_cache_path(&host)
        && let Ok(bytes) = std::fs::read(&disk_path)
        && validate_image_bytes("image/png", &bytes)
        && let Some(data_url) = normalize_png_to_data_url(&bytes)
    {
        let mut guard = WEB_ICON_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let cache = guard.get_or_insert_with(HashMap::new);
        cache.insert(host, data_url.clone());
        return Some(data_url);
    }

    if is_negatively_cached(&WEB_MISS_CACHE, &host) {
        return None;
    }

    let should_spawn = {
        let mut guard = IN_FLIGHT_HOSTS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let set = guard.get_or_insert_with(HashSet::new);
        set.insert(host.clone())
    };

    if should_spawn {
        let host_clone = host.clone();
        let thread_name = format!("orbit-favicon-{}", sanitize_host_filename(&host_clone));
        let _ = std::thread::Builder::new().name(thread_name).spawn(move || {
            struct InFlightGuard(String);
            impl Drop for InFlightGuard {
                fn drop(&mut self) {
                    let mut guard = IN_FLIGHT_HOSTS
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if let Some(set) = guard.as_mut() {
                        set.remove(&self.0);
                    }
                }
            }
            let _in_flight = InFlightGuard(host_clone.clone());

            unsafe {
                let _ = windows::Win32::System::Com::CoInitializeEx(
                    None,
                    windows::Win32::System::Com::COINIT_MULTITHREADED,
                );
            }
            struct CoUninitGuard;
            impl Drop for CoUninitGuard {
                fn drop(&mut self) {
                    unsafe {
                        windows::Win32::System::Com::CoUninitialize();
                    }
                }
            }
            let _com_guard = CoUninitGuard;

            if let Some(png_bytes) = fetch_favicon_png_for_host(&host_clone) {
                if let Some(disk_path) = web_icon_cache_path(&host_clone) {
                    if let Some(parent) = disk_path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    let _ = std::fs::write(&disk_path, &png_bytes);
                }
                if let Some(data_url) = normalize_png_to_data_url(&png_bytes) {
                    let mut guard = WEB_ICON_CACHE
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    let cache = guard.get_or_insert_with(HashMap::new);
                    cache.insert(host_clone, data_url);
                }
            } else {
                record_negative_cache(&WEB_MISS_CACHE, &host_clone);
            }
        });
    }

    None
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_web_favicon(_origin_host: &str, _privacy_mode: bool) -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn fetch_favicon_png_for_host(host: &str) -> Option<Vec<u8>> {
    use windows::Web::Http::HttpClient;
    use windows_core::HSTRING;

    let client = HttpClient::new().ok()?;
    if let Ok(headers) = client.DefaultRequestHeaders()
        && let Ok(ua) = headers.UserAgent()
    {
        let _ = ua.ParseAdd(&HSTRING::from(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        ));
    }

    let base_url = format!("https://{host}");
    let mut candidates: Vec<String> = Vec::new();

    if let Some(html_bytes) = winrt_http_get_bytes(&client, &format!("{base_url}/"), MAX_WEB_ICON_BYTES) {
        let html = String::from_utf8_lossy(&html_bytes);
        if let Some(best_href) = parse_best_icon_href(&html)
            && let Some(resolved_url) = resolve_icon_url(&base_url, &best_href)
        {
            candidates.push(resolved_url);
        }
    }

    let apple_touch = format!("{base_url}/apple-touch-icon.png");
    if !candidates.contains(&apple_touch) {
        candidates.push(apple_touch);
    }
    let favicon_ico = format!("{base_url}/favicon.ico");
    if !candidates.contains(&favicon_ico) {
        candidates.push(favicon_ico);
    }

    for url in candidates {
        if let Some(bytes) = winrt_http_get_bytes(&client, &url, MAX_WEB_ICON_BYTES)
            && let Some(png_bytes) = decode_favicon_to_png(&bytes)
        {
            return Some(png_bytes);
        }
    }

    None
}

#[cfg(target_os = "windows")]
fn winrt_http_get_bytes(
    client: &windows::Web::Http::HttpClient,
    url: &str,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    use windows::Foundation::Uri;
    use windows::Storage::Streams::DataReader;
    use windows_core::HSTRING;

    let uri = Uri::CreateUri(&HSTRING::from(url)).ok()?;
    let op = client.GetBufferAsync(&uri).ok()?;
    let start = Instant::now();
    loop {
        match op.Status().map(|s| s.0) {
            Ok(0) => {
                if start.elapsed() >= HTTP_TIMEOUT {
                    let _ = op.Cancel();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Ok(1) => break,
            _ => return None,
        }
    }

    let buffer = op.join().ok()?;
    let len = buffer.Length().ok()? as usize;
    if len == 0 || len > max_bytes {
        return None;
    }
    let reader = DataReader::FromBuffer(&buffer).ok()?;
    let mut out = vec![0u8; len];
    reader.ReadBytes(&mut out).ok()?;
    Some(out)
}

fn decode_favicon_to_png(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        let (w, h, rgba) = decode_png_non_blank(bytes)?;
        if w < 16 || h < 16 {
            return None;
        }
        return encode_rgba_to_png_bytes(w, h, &rgba);
    }

    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        let icon_dir = ico::IconDir::read(Cursor::new(bytes)).ok()?;
        let best = icon_dir
            .entries()
            .iter()
            .filter(|e| e.width() >= 16 && e.height() >= 16)
            .max_by_key(|e| e.width().min(e.height()))?;
        let image = best.decode().ok()?;
        let w = image.width();
        let h = image.height();
        let rgba = image.rgba_data();
        if w < 16 || h < 16 || !is_non_blank_rgba(rgba) {
            return None;
        }
        return encode_rgba_to_png_bytes(w, h, rgba);
    }

    None
}

pub fn parse_best_icon_href(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut best: Option<(u32, String)> = None;
    let mut search_from = 0;

    while let Some(rel_start) = lower[search_from..].find("<link") {
        let tag_start = search_from + rel_start;
        let Some(rel_end) = lower[tag_start..].find('>') else {
            break;
        };
        let tag_end = tag_start + rel_end + 1;
        let tag_orig = &html[tag_start..tag_end];
        search_from = tag_end;

        let rel_val = extract_html_attr(tag_orig, "rel")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let is_apple = rel_val.split_whitespace().any(|t| t == "apple-touch-icon");
        let is_icon = rel_val.split_whitespace().any(|t| t == "icon");
        if !is_apple && !is_icon {
            continue;
        }

        let Some(href) = extract_html_attr(tag_orig, "href") else {
            continue;
        };
        let href = href.trim();
        if href.is_empty() || href.starts_with("data:") {
            continue;
        }

        let size_score = extract_html_attr(tag_orig, "sizes")
            .and_then(|s| parse_max_icon_size(&s))
            .unwrap_or(if is_apple { 180 } else { 32 });
        let score = size_score + if is_apple { 1000 } else { 0 };

        if best.as_ref().map(|(s, _)| score > *s).unwrap_or(true) {
            best = Some((score, href.to_string()));
        }
    }

    best.map(|(_, href)| href)
}

fn parse_max_icon_size(sizes: &str) -> Option<u32> {
    sizes
        .split_whitespace()
        .filter_map(|part| {
            let (w, _) = part.split_once(['x', 'X'])?;
            w.parse::<u32>().ok()
        })
        .max()
}

fn extract_html_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0;
    while let Some(pos) = lower[i..].find(attr_name) {
        let start = i + pos;
        let before_ok = start == 0 || bytes[start - 1].is_ascii_whitespace();
        let after = start + attr_name.len();
        if !before_ok {
            i = after;
            continue;
        }
        let mut cur = after;
        while cur < bytes.len() && bytes[cur].is_ascii_whitespace() {
            cur += 1;
        }
        if cur >= bytes.len() || bytes[cur] != b'=' {
            i = after;
            continue;
        }
        cur += 1;
        while cur < bytes.len() && bytes[cur].is_ascii_whitespace() {
            cur += 1;
        }
        if cur >= bytes.len() {
            return None;
        }
        let quote = bytes[cur];
        if quote == b'"' || quote == b'\'' {
            let val_start = cur + 1;
            let val_end = tag[val_start..].find(quote as char)? + val_start;
            return Some(tag[val_start..val_end].to_string());
        } else {
            let val_start = cur;
            let val_end = tag[val_start..]
                .find(|c: char| c.is_ascii_whitespace() || c == '>')
                .map(|p| val_start + p)
                .unwrap_or(tag.len());
            return Some(tag[val_start..val_end].to_string());
        }
    }
    None
}

pub fn resolve_icon_url(base_url: &str, href: &str) -> Option<String> {
    let trimmed = href.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Some(trimmed.to_string())
    } else if trimmed.starts_with("//") {
        Some(format!("https:{trimmed}"))
    } else if trimmed.starts_with('/') {
        Some(format!("{}{}", base_url.trim_end_matches('/'), trimmed))
    } else if !trimmed.is_empty() {
        Some(format!("{}/{}", base_url.trim_end_matches('/'), trimmed))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_fully_transparent_rgba_and_accepts_opaque_pixel() {
        let transparent = vec![255, 255, 255, 0, 12, 34, 56, 8];
        assert!(!is_non_blank_rgba(&transparent));

        let visible = vec![0, 0, 0, 0, 200, 100, 50, 255];
        assert!(is_non_blank_rgba(&visible));
    }

    #[test]
    fn validate_image_bytes_rejects_transparent_png_and_accepts_valid_png() {
        let transparent_rgba = vec![0u8; 4 * 4 * 4];
        let transparent_png = encode_rgba_to_png_bytes(4, 4, &transparent_rgba).unwrap();
        assert!(!validate_image_bytes("image/png", &transparent_png));

        let mut visible_rgba = vec![0u8; 4 * 4 * 4];
        visible_rgba[0] = 255;
        visible_rgba[3] = 255;
        let visible_png = encode_rgba_to_png_bytes(4, 4, &visible_rgba).unwrap();
        assert!(validate_image_bytes("image/png", &visible_png));
    }

    #[test]
    fn parses_largest_icon_link_from_html() {
        let html = r#"
            <html><head>
              <link rel="icon" sizes="16x16" href="/small.png">
              <link rel="icon" sizes="64x64" href="/med.png">
              <link rel="apple-touch-icon" sizes="180x180" href="/apple.png">
            </head></html>
        "#;
        assert_eq!(parse_best_icon_href(html).as_deref(), Some("/apple.png"));
        assert_eq!(
            resolve_icon_url("https://claude.ai", "/apple.png").as_deref(),
            Some("https://claude.ai/apple.png")
        );
    }

    #[test]
    fn trims_transparent_padding_to_normalize_icon_scale() {
        let mut rgba = vec![0u8; 64 * 64 * 4];
        for y in 22..42 {
            for x in 22..42 {
                let idx = (y * 64 + x) * 4;
                rgba[idx] = 0;
                rgba[idx + 1] = 120;
                rgba[idx + 2] = 212;
                rgba[idx + 3] = 255;
            }
        }
        let (tw, th, trimmed) = trim_transparent_padding_rgba(64, 64, &rgba).expect("trimmed");
        assert!(tw <= 24 && th <= 24, "expected tight crop, got {tw}x{th}");
        assert_eq!(trimmed.len(), (tw as usize) * (th as usize) * 4);
    }
}
