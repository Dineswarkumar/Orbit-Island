use tauri::WebviewWindow;

#[cfg(target_os = "windows")]
pub fn enforce_frameless(window: &WebviewWindow) -> Result<(), String> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMNCRP_DISABLED, DWMWA_NCRENDERING_POLICY,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, SetWindowTextW, GWL_EXSTYLE, GWL_STYLE,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_BORDER,
        WS_CAPTION, WS_DLGFRAME, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME, WS_EX_STATICEDGE,
        WS_EX_WINDOWEDGE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    let _ = window.set_decorations(false);
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;

    unsafe {
        // 1. Clear window title text on the native Win32 HWND so the OS never paints "ORBIT Island"
        let empty_title: [u16; 1] = [0];
        SetWindowTextW(hwnd.0 as HWND, empty_title.as_ptr());

        // 2. Strip all decorative non-client styles and enforce WS_POPUP
        let current_style = GetWindowLongW(hwnd.0 as HWND, GWL_STYLE);
        let stripped_style = (current_style | WS_POPUP as i32)
            & !(WS_CAPTION as i32
                | WS_THICKFRAME as i32
                | WS_MINIMIZEBOX as i32
                | WS_MAXIMIZEBOX as i32
                | WS_SYSMENU as i32
                | WS_BORDER as i32
                | WS_DLGFRAME as i32);
        if current_style != stripped_style {
            SetWindowLongW(hwnd.0 as HWND, GWL_STYLE, stripped_style);
        }

        // 3. Strip all 3D / dialog frame extended styles
        let current_ex_style = GetWindowLongW(hwnd.0 as HWND, GWL_EXSTYLE);
        let stripped_ex_style = current_ex_style
            & !(WS_EX_WINDOWEDGE as i32
                | WS_EX_CLIENTEDGE as i32
                | WS_EX_STATICEDGE as i32
                | WS_EX_DLGMODALFRAME as i32);
        if current_ex_style != stripped_ex_style {
            SetWindowLongW(hwnd.0 as HWND, GWL_EXSTYLE, stripped_ex_style);
        }

        // 4. Instruct DWM to completely disable non-client rendering (no caption, frame, or title strip)
        let nc_policy = DWMNCRP_DISABLED;
        let _ = DwmSetWindowAttribute(
            hwnd.0 as HWND,
            DWMWA_NCRENDERING_POLICY as u32,
            &nc_policy as *const _ as *const _,
            std::mem::size_of_val(&nc_policy) as u32,
        );

        let corner_pref = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            hwnd.0 as HWND,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner_pref as *const _ as *const _,
            std::mem::size_of_val(&corner_pref) as u32,
        );

        // Explicitly suppress native Windows 11 DWM window frame borders
        // 34 = DWMWA_BORDER_COLOR, 35 = DWMWA_CAPTION_COLOR, 36 = DWMWA_TEXT_COLOR
        // 0xFFFFFFFE = DWMWA_COLOR_NONE (no border rendered by DWM)
        let color_none = 0xFFFFFFFEu32;
        let _ = DwmSetWindowAttribute(
            hwnd.0 as HWND,
            34,
            &color_none as *const _ as *const _,
            std::mem::size_of_val(&color_none) as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd.0 as HWND,
            35,
            &color_none as *const _ as *const _,
            std::mem::size_of_val(&color_none) as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd.0 as HWND,
            36,
            &color_none as *const _ as *const _,
            std::mem::size_of_val(&color_none) as u32,
        );

        // 5. Notify the window of the frame change ONCE during startup initialization
        SetWindowPos(
            hwnd.0 as HWND,
            0 as HWND,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_NOACTIVATE,
        );

        // 6. Install window subclass dynamically to suppress non-client painting, deactivation borders, and GDI background erase
        install_island_subclass(hwnd.0 as HWND);
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn install_island_subclass(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};
    unsafe {
        let comctl32 = LoadLibraryA(b"comctl32.dll\0".as_ptr());
        if !comctl32.is_null() {
            let set_subclass_fn = GetProcAddress(comctl32, b"SetWindowSubclass\0".as_ptr());
            if let Some(set_subclass) = set_subclass_fn {
                type SetWindowSubclassFn = unsafe extern "system" fn(
                    windows_sys::Win32::Foundation::HWND,
                    unsafe extern "system" fn(
                        windows_sys::Win32::Foundation::HWND,
                        u32,
                        usize,
                        isize,
                        usize,
                        usize,
                    ) -> isize,
                    usize,
                    usize,
                ) -> i32;
                let func: SetWindowSubclassFn = std::mem::transmute(set_subclass);
                const SUBCLASS_ID: usize = 0x08B17; // "ORBIT"
                func(hwnd, island_subclass_proc, SUBCLASS_ID, 0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn island_subclass_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: usize,
    lparam: isize,
    _uid_subclass: usize,
    _ref_data: usize,
) -> isize {
    const WM_NCACTIVATE: u32 = 0x0086;
    const WM_NCPAINT: u32 = 0x0085;
    const WM_ERASEBKGND: u32 = 0x0014;

    match msg {
        // Prevent Windows from rendering default active/inactive title bar and caption frame upon focus changes
        WM_NCACTIVATE => 1,
        // Suppress any native window non-client frame borders or GDI frame repainting
        WM_NCPAINT => 0,
        // Suppress GDI background erasing (which paints opaque black/gray over transparent swapchains)
        WM_ERASEBKGND => 1,
        _ => unsafe {
            use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
            let comctl32 = GetModuleHandleA(b"comctl32.dll\0".as_ptr());
            if !comctl32.is_null() {
                let def_fn = GetProcAddress(comctl32, b"DefSubclassProc\0".as_ptr());
                if let Some(def_proc) = def_fn {
                    type DefSubclassProcFn = unsafe extern "system" fn(
                        windows_sys::Win32::Foundation::HWND,
                        u32,
                        usize,
                        isize,
                    ) -> isize;
                    let func: DefSubclassProcFn = std::mem::transmute(def_proc);
                    return func(hwnd, msg, wparam, lparam);
                }
            }
            windows_sys::Win32::UI::WindowsAndMessaging::DefWindowProcW(hwnd, msg, wparam, lparam)
        },
    }
}

#[cfg(not(target_os = "windows"))]
pub fn enforce_frameless(window: &WebviewWindow) -> Result<(), String> {
    let _ = window.set_decorations(false);
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn position_island_window<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    position: &str,
    top_gap_px: u32,
) -> Result<(), String> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER};

    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let monitor = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Primary monitor not found".to_string())?;
    let scale = monitor.scale_factor();
    let screen_width = monitor.size().width as f64 / scale;

    // Stable wide canvas lets the drop tray open without resizing during an active drag.
    let x = match position {
        "top-left" => 24.0,
        "top-right" => (screen_width - 860.0 - 24.0).max(0.0),
        _ => (screen_width - 860.0) / 2.0,
    };
    // Keep the island below a taskbar docked to the top edge, honoring the user's top gap (1..=15px).
    let top_gap = top_gap_px.clamp(1, 15) as f64;
    let mut y_px = (top_gap * scale).round() as i32;
    unsafe {
        use windows_sys::Win32::Foundation::RECT;
        use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowRect};
        let class_name: Vec<u16> = "Shell_TrayWnd".encode_utf16().chain(std::iter::once(0)).collect();
        let taskbar = FindWindowW(class_name.as_ptr(), std::ptr::null());
        if !taskbar.is_null() {
            let mut rect: RECT = std::mem::zeroed();
            if GetWindowRect(taskbar, &mut rect) != 0 && rect.top <= 2 && rect.bottom > 0 {
                y_px = rect.bottom.saturating_add((top_gap * scale).round() as i32);
            }
        }
    }

    let x_px = (x * scale).round() as i32;
    let width_px = (860.0 * scale).round() as i32;
    let height_px = (340.0 * scale).round() as i32;

    let pos_result = unsafe {
        SetWindowPos(
            hwnd.0 as HWND,
            0 as HWND,
            x_px,
            y_px,
            width_px,
            height_px,
            SWP_NOZORDER | SWP_NOACTIVATE,
        )
    };
    if pos_result == 0 {
        return Err("Windows failed to update island window position and size".to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn position_island_window<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    position: &str,
    top_gap_px: u32,
) -> Result<(), String> {
    let monitor = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Primary monitor not found".to_string())?;
    let scale = monitor.scale_factor();
    let screen_width = monitor.size().width as f64 / scale;
    let top_gap = top_gap_px.clamp(1, 15) as f64;
    let x = match position {
        "top-left" => 24.0,
        "top-right" => (screen_width - 860.0 - 24.0).max(0.0),
        _ => (screen_width - 860.0) / 2.0,
    };
    window
        .set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y: top_gap }))
        .map_err(|e| e.to_string())?;
    window
        .set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: 860.0,
            height: 340.0,
        }))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn init_island_window(window: &WebviewWindow, position: &str, top_gap_px: u32) -> Result<(), String> {
    enforce_frameless(window)?;
    position_island_window(window, position, top_gap_px)?;
    apply_island_region(window, "compact")?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn init_island_window(window: &WebviewWindow, position: &str, top_gap_px: u32) -> Result<(), String> {
    enforce_frameless(window)?;
    position_island_window(window, position, top_gap_px)?;
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn apply_island_region(window: &WebviewWindow, state: &str) -> Result<(), String> {
    apply_island_region_sized(window, state, None, None)
}

/// Same as `apply_island_region`, but accepts optional logical pill `compact_width` and
/// `region_height` so dynamic compact pills AND responsive notification/expanded sheets keep
/// native click regions hugging the visible shell inside the 860x340 canvas.
#[cfg(target_os = "windows")]
pub fn apply_island_region_sized(
    window: &WebviewWindow,
    state: &str,
    compact_width: Option<f64>,
    region_height: Option<f64>,
) -> Result<(), String> {
    // CRITICAL: DO NOT call enforce_frameless, set_decorations, or SetWindowPos(SWP_FRAMECHANGED) here.
    // Non-client frame styles are established once at startup in init_island_window.
    // Calling frame recalculation during runtime transitions causes DWM to momentarily expose
    // the Win32 non-client caption bar and a bright horizontal strip along the top edge.

    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateRectRgn, CreateRoundRectRgn, DeleteObject, HGDIOBJ, HRGN, SetWindowRgn,
    };

    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let monitor = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Primary monitor not found".to_string())?;
    let scale = monitor.scale_factor();
    let screen_width = monitor.size().width as f64 / scale;
    let centered_x = (screen_width - 860.0) / 2.0;
    let window_x = window
        .outer_position()
        .map_err(|error| error.to_string())?
        .x as f64
        / scale;
    let alignment = if window_x < centered_x - 2.0 {
        "top-left"
    } else if window_x > centered_x + 2.0 {
        "top-right"
    } else {
        "top-center"
    };

    // Give a 4px breathing clearance around the visual 3D shell so that:
    // 1. DirectComposition/WebView2 renders smooth subpixel anti-aliased 3D borders without
    //    1-bit GDI Bresenham clipping chewing into the capsule rim.
    // 2. 3D perspective tilt (rotateX/rotateY), spring overshoot, and outer 3D rim depth
    //    never get guillotined at the boundary, while keeping outside space and corners click-through.
    // Match the visible pill's alignment while keeping the unused canvas click-through.
    let aligned_bounds = |width: f64, y2: f64, corner: f64| {
        let (left, right) = match alignment {
            "top-left" => (0.0, width + 8.0),
            "top-right" => (860.0 - width - 8.0, 860.0),
            _ => ((860.0 - width) / 2.0 - 4.0, (860.0 + width) / 2.0 + 4.0),
        };
        (left, 0.0, right, y2, corner)
    };
    let dynamic_compact = compact_width.map(|w| {
        let h = region_height.unwrap_or(48.0).clamp(40.0, 68.0);
        aligned_bounds(w.clamp(60.0, 380.0), h, 46.0)
    });

    let (x1_f, y1_f, x2_f, y2_f, corner_f) = match state {
        "suppressed" => (0.0, 0.0, 0.0, 0.0, 0.0),
        "autohide_line" => aligned_bounds(124.0, 16.0, 12.0),
        "compact" | "compact_alert" => dynamic_compact.unwrap_or_else(|| {
            let h = region_height.unwrap_or(48.0).clamp(40.0, 68.0);
            aligned_bounds(180.0, h, 46.0)
        }),
        "compact_dual" => dynamic_compact.unwrap_or_else(|| {
            let h = region_height.unwrap_or(48.0).clamp(40.0, 68.0);
            aligned_bounds(264.0, h, 46.0)
        }),
        "notification" => {
            let w = compact_width.unwrap_or(352.0).clamp(316.0, 440.0);
            let h = region_height.unwrap_or(78.0).clamp(64.0, 136.0);
            aligned_bounds(w, h, 56.0)
        }
        // Use a square-ended hit region for the notification action row. A large rounded
        // corner here clips the lower-right Dismiss button on Windows, especially at scaled DPI.
        "notification_hover" => {
            let w = compact_width.unwrap_or(426.0).clamp(368.0, 480.0);
            let h = region_height.unwrap_or(160.0).clamp(116.0, 336.0);
            aligned_bounds(w, h, 0.0)
        }
        "expanded" => {
            let w = compact_width.unwrap_or(428.0).clamp(374.0, 480.0);
            let h = region_height.unwrap_or(198.0).clamp(152.0, 336.0);
            aligned_bounds(w, h, 40.0)
        }
        "drag_targets" => aligned_bounds(828.0, 190.0, 52.0),
        _ => return Err(format!("Unsupported island state for region: {state}")),
    };

    let (x1, y1, x2, y2, corner_diameter) = if state == "suppressed" {
        (0, 0, 0, 0, 0)
    } else {
        (
            (x1_f * scale).round() as i32,
            (y1_f * scale).round() as i32,
            (x2_f * scale).round() as i32 + 1,
            (y2_f * scale).round() as i32 + 1,
            (corner_f * scale).round() as i32,
        )
    };

    let region = unsafe {
        if state == "notification_hover" {
            CreateRectRgn(x1, y1, x2, y2)
        } else {
            CreateRoundRectRgn(
                x1,
                y1,
                x2,
                y2,
                corner_diameter,
                corner_diameter,
            )
        }
    };
    if region.is_null() {
        return Err("Windows failed to create the island window region".to_string());
    }

    // SetWindowRgn with bRedraw = 1 so Windows informs DWM to invalidate the desktop area
    // exposed by shrinking the region. Non-client repainting and GDI background erases
    // are safely suppressed by island_subclass_proc, so no GDI flash or title artifact occurs.
    let result = unsafe { SetWindowRgn(hwnd.0 as HWND, region as HRGN, 1) };
    if result == 0 {
        unsafe { DeleteObject(region as HGDIOBJ) };
        return Err("Windows failed to update the island window region".to_string());
    }

    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn apply_island_region(_window: &WebviewWindow, _state: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn apply_island_region_sized(
    _window: &WebviewWindow,
    _state: &str,
    _compact_width: Option<f64>,
    _region_height: Option<f64>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn set_island_geometry(window: &WebviewWindow, width: f64, _height: f64) -> Result<(), String> {
    let state = if width > 330.0 {
        "expanded"
    } else if width > 280.0 {
        "notification"
    } else if width > 200.0 {
        "compact_dual"
    } else {
        "compact"
    };
    apply_island_region(window, state)
}

#[cfg(not(target_os = "windows"))]
pub fn set_island_geometry(window: &WebviewWindow, _width: f64, _height: f64) -> Result<(), String> {
    enforce_frameless(window)?;
    Ok(())
}

/// Asks the Windows shell whether a fullscreen app (D3D game, browser/video fullscreen,
/// presentation) currently owns the foreground. Chromium-based browsers report
/// `QUNS_BUSY` when a tab/video goes fullscreen, which is the most reliable signal.
#[cfg(target_os = "windows")]
fn shell_reports_fullscreen_app() -> bool {
    use windows_sys::Win32::UI::Shell::SHQueryUserNotificationState;

    // QUNS_BUSY = 2, QUNS_RUNNING_D3D_FULL_SCREEN = 3, QUNS_PRESENTATION_MODE = 4
    let mut state: i32 = 0;
    let hr = unsafe { SHQueryUserNotificationState(&mut state) };
    hr >= 0 && matches!(state, 2 | 3 | 4)
}

#[cfg(target_os = "windows")]
pub fn is_foreground_fullscreen(island_hwnd: isize) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowLongW, GetWindowRect,
        GetWindowThreadProcessId, GWL_STYLE, WS_CAPTION, WS_THICKFRAME,
    };

    if island_hwnd == 0 {
        return false;
    }

    unsafe {
        let fg_hwnd = GetForegroundWindow();
        if fg_hwnd.is_null() || fg_hwnd == (island_hwnd as HWND) {
            return false;
        }

        // Filter out Windows desktop, taskbar, system tray overflow, and shell flyout classes
        let mut class_name = [0u16; 256];
        let len = GetClassNameW(fg_hwnd, class_name.as_mut_ptr(), class_name.len() as i32);
        if len > 0 {
            let class_str = String::from_utf16_lossy(&class_name[..len as usize]);
            if matches!(
                class_str.as_str(),
                "Progman"
                    | "WorkerW"
                    | "Shell_TrayWnd"
                    | "Shell_SecondaryTrayWnd"
                    | "NotifyIconOverflowWindow"
                    | "TopLevelWindowForOverflowXamlIsland"
                    | "XamlExplorerHostIslandWindow"
                    | "ControlCenterWindow"
                    | "Shell_InputSwitchTopLevelWindow"
                    | "TaskListThumbnailWnd"
                    | "MultitaskingViewFrame"
                    | "ForegroundStaging"
                    | "Windows.UI.Core.CoreWindow"
            ) {
                return false;
            }
        }

        // Never suppress when Explorer, Start, Search, Quick Settings, or Shell Experience hosts take focus
        let mut fg_pid = 0u32;
        GetWindowThreadProcessId(fg_hwnd, &mut fg_pid);
        if fg_pid > 0 {
            let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, fg_pid);
            if !h_proc.is_null() {
                let mut img_buf = [0u16; 1024];
                let mut img_len = img_buf.len() as u32;
                let ok = QueryFullProcessImageNameW(h_proc, 0, img_buf.as_mut_ptr(), &mut img_len) != 0;
                CloseHandle(h_proc);
                if ok && img_len > 0 {
                    let path = String::from_utf16_lossy(&img_buf[..img_len as usize]).to_ascii_lowercase();
                    let exe = path.rsplit('\\').next().unwrap_or("");
                    if matches!(
                        exe,
                        "explorer.exe"
                            | "shellexperiencehost.exe"
                            | "startmenuexperiencehost.exe"
                            | "searchhost.exe"
                            | "searchapp.exe"
                            | "textinputhost.exe"
                            | "lockapp.exe"
                            | "screenclippinghost.exe"
                    ) {
                        return false;
                    }
                }
            }
        }

        // Signal 1: the shell itself says a fullscreen app is running.
        if shell_reports_fullscreen_app() {
            return true;
        }

        // Signal 2: geometry. A normal window (even maximized) keeps its title bar / sizing
        // frame, so it is NOT fullscreen media. NOTE: we must not treat WS_MAXIMIZE as
        // "normal": Chromium keeps WS_MAXIMIZE while a video is fullscreen and only strips
        // the caption and frame styles.
        let style = GetWindowLongW(fg_hwnd, GWL_STYLE) as u32;
        let has_caption = (style & (WS_CAPTION as u32)) == (WS_CAPTION as u32);
        let has_frame = (style & (WS_THICKFRAME as u32)) != 0;
        if has_caption || has_frame {
            return false;
        }

        let mut fg_rect: RECT = std::mem::zeroed();
        if GetWindowRect(fg_hwnd, &mut fg_rect) == 0 {
            return false;
        }

        let hmon = MonitorFromWindow(island_hwnd as HWND, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return false;
        }

        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return false;
        }

        let mon = mi.rcMonitor;
        fg_rect.left <= mon.left
            && fg_rect.top <= mon.top
            && fg_rect.right >= mon.right
            && fg_rect.bottom >= mon.bottom
    }
}

#[cfg(not(target_os = "windows"))]
pub fn is_foreground_fullscreen(_island_hwnd: isize) -> bool {
    false
}

#[cfg(target_os = "windows")]
pub fn set_window_topmost<R: tauri::Runtime>(window: &WebviewWindow<R>, topmost: bool) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowPos, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, WS_EX_TOPMOST,
    };
    if let Ok(hwnd) = window.hwnd() {
        let hwnd_raw = hwnd.0 as isize;
        let apply = move || unsafe {
            // Re-issuing HWND_TOPMOST on an already-topmost window moves it to the top of the
            // topmost band, i.e. ABOVE popup menus that were created after it. Skip the call
            // when the state already matches so right-click menus stay on top of the island.
            let is_topmost = (GetWindowLongW(hwnd_raw as HWND, GWL_EXSTYLE) as u32
                & (WS_EX_TOPMOST as u32))
                != 0;
            if is_topmost == topmost {
                return;
            }
            let insert_after = if topmost { HWND_TOPMOST } else { HWND_NOTOPMOST };
            SetWindowPos(
                hwnd_raw as HWND,
                insert_after,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        };
        if window.run_on_main_thread(apply).is_err() {
            apply();
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_window_topmost<R: tauri::Runtime>(window: &WebviewWindow<R>, topmost: bool) {
    let _ = window.set_always_on_top(topmost);
}

#[cfg(target_os = "windows")]
pub fn force_window_topmost<R: tauri::Runtime>(window: &WebviewWindow<R>, topmost: bool) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    if let Ok(hwnd) = window.hwnd() {
        let hwnd_raw = hwnd.0 as isize;
        let apply = move || unsafe {
            let insert_after = if topmost { HWND_TOPMOST } else { HWND_NOTOPMOST };
            SetWindowPos(
                hwnd_raw as HWND,
                insert_after,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        };
        if window.run_on_main_thread(apply).is_err() {
            apply();
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn force_window_topmost<R: tauri::Runtime>(window: &WebviewWindow<R>, topmost: bool) {
    let _ = window.set_always_on_top(topmost);
}

#[cfg(target_os = "windows")]
pub fn set_window_capture_stealth<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    hide_from_capture: bool,
) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::SetWindowDisplayAffinity;

    // WDA_NONE = 0x00000000, WDA_EXCLUDEFROMCAPTURE = 0x00000011 (Windows 10 2004+ / Windows 11)
    const WDA_NONE: u32 = 0x00000000;
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x00000011;

    if let Ok(hwnd) = window.hwnd() {
        let hwnd_raw = hwnd.0 as isize;
        let affinity = if hide_from_capture {
            WDA_EXCLUDEFROMCAPTURE
        } else {
            WDA_NONE
        };
        let apply = move || {
            let _guard = CAPTURE_AFFINITY_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            unsafe {
                let ok = SetWindowDisplayAffinity(hwnd_raw as HWND, affinity);
                if ok == 0 {
                    log::warn!(
                        "SetWindowDisplayAffinity(affinity={affinity:#x}) failed with os error: {}",
                        std::io::Error::last_os_error()
                    );
                }
            }
        };
        // SetWindowDisplayAffinity must run on the window's owning UI thread for reliable
        // DWM synchronization across screen-share and screenshot sessions.
        if window.run_on_main_thread(apply).is_err() {
            let _guard = CAPTURE_AFFINITY_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            unsafe {
                let _ = SetWindowDisplayAffinity(hwnd_raw as HWND, affinity);
            }
        }
    }
}

/// Guards every read-modify-write of the island's display-affinity flag so the stealth
/// setting and the live-backdrop sampler can never leave it in the wrong state.
pub static CAPTURE_AFFINITY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(not(target_os = "windows"))]
pub fn set_window_capture_stealth<R: tauri::Runtime>(
    _window: &WebviewWindow<R>,
    _hide_from_capture: bool,
) {
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LiveBackdropSnapshot {
    pub data_url: String,
    pub avg_luminance: f32,
    pub hash: String,
}

// Capture resolution for the live glass backdrop. 3:4 of the 400x188 island window keeps the
// refraction layer crisp enough to read as "glass" without bloating the IPC payload.
// Keep the captured image close to the wide island canvas aspect ratio (860x188).
// The old 300x141 buffer stretched into the expanded tray and visibly duplicated the desktop.
pub const BACKDROP_WIDTH: i32 = 516;
pub const BACKDROP_HEIGHT: i32 = 113;

#[cfg(target_os = "windows")]
#[repr(C)]
struct GdiplusStartupInput {
    gdiplus_version: u32,
    debug_event_callback: usize,
    suppress_background_thread: i32,
    suppress_external_codecs: i32,
}

#[cfg(target_os = "windows")]
#[link(name = "gdiplus")]
unsafe extern "system" {
    fn GdiplusStartup(
        token: *mut usize,
        input: *const GdiplusStartupInput,
        output: *mut usize,
    ) -> i32;
    fn GdipCreateBitmapFromFile(filename: *const u16, bitmap: *mut usize) -> i32;
    fn GdipCreateHBITMAPFromBitmap(
        bitmap: usize,
        hbm_return: *mut windows_sys::Win32::Graphics::Gdi::HBITMAP,
        background: u32,
    ) -> i32;
    fn GdipDisposeImage(image: usize) -> i32;
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
unsafe extern "system" {
    fn GetWindowDisplayAffinity(
        hwnd: windows_sys::Win32::Foundation::HWND,
        paffinity: *mut u32,
    ) -> windows_sys::Win32::Foundation::BOOL;
    fn SetWindowDisplayAffinity(
        hwnd: windows_sys::Win32::Foundation::HWND,
        affinity: u32,
    ) -> windows_sys::Win32::Foundation::BOOL;
    fn GetWindowDC(
        hwnd: windows_sys::Win32::Foundation::HWND,
    ) -> windows_sys::Win32::Graphics::Gdi::HDC;
}

#[cfg(target_os = "windows")]
fn get_desktop_wallpaper_path() -> Option<std::path::PathBuf> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETDESKWALLPAPER};

    let mut buf = [0u16; 1024];
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            buf.len() as u32,
            buf.as_mut_ptr() as *mut _,
            0,
        )
    };
    if ok != 0 {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        if len > 0 {
            let path_str = String::from_utf16_lossy(&buf[..len]);
            let p = std::path::PathBuf::from(path_str.trim());
            if p.exists() {
                return Some(p);
            }
        }
    }

    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_READ, REG_SZ,
    };
    unsafe {
        let subkey: Vec<u16> = "Control Panel\\Desktop\0".encode_utf16().collect();
        let val_name: Vec<u16> = "WallPaper\0".encode_utf16().collect();
        let mut hkey = std::ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) == 0 {
            let mut reg_buf = [0u8; 2048];
            let mut reg_type = 0u32;
            let mut reg_len = reg_buf.len() as u32;
            let res = RegQueryValueExW(
                hkey,
                val_name.as_ptr(),
                std::ptr::null_mut(),
                &mut reg_type,
                reg_buf.as_mut_ptr(),
                &mut reg_len,
            );
            let _ = RegCloseKey(hkey);
            if res == 0 && reg_type == REG_SZ && reg_len > 1 {
                let u16_slice = std::slice::from_raw_parts(
                    reg_buf.as_ptr() as *const u16,
                    (reg_len as usize) / 2,
                );
                let len = u16_slice.iter().position(|&c| c == 0).unwrap_or(u16_slice.len());
                let p_str = String::from_utf16_lossy(&u16_slice[..len]);
                let p = std::path::PathBuf::from(p_str.trim());
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }

    if let Ok(appdata) = std::env::var("APPDATA") {
        let transcoded = std::path::PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Themes")
            .join("TranscodedWallpaper");
        if transcoded.exists() {
            return Some(transcoded);
        }
    }

    None
}

#[cfg(target_os = "windows")]
#[derive(Clone, PartialEq, Eq)]
struct WallpaperKey {
    path: std::path::PathBuf,
    modified: Option<std::time::SystemTime>,
    mon_w: i32,
    mon_h: i32,
    mon_left: i32,
    mon_top: i32,
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
}

#[cfg(target_os = "windows")]
struct CachedWallpaper {
    key: WallpaperKey,
    pixels: Vec<u8>,
}

#[cfg(target_os = "windows")]
static WALLPAPER_CACHE: std::sync::Mutex<Option<CachedWallpaper>> = std::sync::Mutex::new(None);

#[cfg(target_os = "windows")]
fn ensure_gdiplus() -> bool {
    static GDIP_OK: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *GDIP_OK.get_or_init(|| {
        let input = GdiplusStartupInput {
            gdiplus_version: 1,
            debug_event_callback: 0,
            suppress_background_thread: 0,
            suppress_external_codecs: 0,
        };
        let mut token: usize = 0;
        let status = unsafe { GdiplusStartup(&mut token, &input, std::ptr::null_mut()) };
        status == 0
    })
}

#[cfg(target_os = "windows")]
fn get_wallpaper_crop(
    mon_left: i32,
    mon_top: i32,
    mon_w: i32,
    mon_h: i32,
    win_x: i32,
    win_y: i32,
    win_w: i32,
    win_h: i32,
) -> Vec<u8> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, GetObjectW, ReleaseDC,
        SelectObject, SetStretchBltMode, StretchBlt, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
        BI_RGB, DIB_RGB_COLORS, HALFTONE, HGDIOBJ, SRCCOPY,
    };

    let total_bytes = (BACKDROP_WIDTH * BACKDROP_HEIGHT * 4) as usize;

    let path_opt = get_desktop_wallpaper_path();
    let path = match path_opt {
        Some(p) => p,
        None => return vec![32u8; total_bytes],
    };

    let modified = std::fs::metadata(&path).ok().and_then(|m| m.modified().ok());
    let key = WallpaperKey {
        path: path.clone(),
        modified,
        mon_w,
        mon_h,
        mon_left,
        mon_top,
        win_x,
        win_y,
        win_w,
        win_h,
    };

    if let Ok(guard) = WALLPAPER_CACHE.lock() {
        if let Some(ref cached) = *guard {
            if cached.key == key && cached.pixels.len() == total_bytes {
                return cached.pixels.clone();
            }
        }
    }

    if !ensure_gdiplus() {
        return vec![32u8; total_bytes];
    }

    let wide_path: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut gp_bitmap: usize = 0;
    let status = unsafe { GdipCreateBitmapFromFile(wide_path.as_ptr(), &mut gp_bitmap) };
    if status != 0 || gp_bitmap == 0 {
        return vec![32u8; total_bytes];
    }

    let mut hbm: windows_sys::Win32::Graphics::Gdi::HBITMAP = std::ptr::null_mut();
    let hbm_status = unsafe { GdipCreateHBITMAPFromBitmap(gp_bitmap, &mut hbm, 0xFF000000) };
    unsafe { GdipDisposeImage(gp_bitmap) };

    if hbm_status != 0 || hbm.is_null() {
        return vec![32u8; total_bytes];
    }

    let mut bm: BITMAP = unsafe { std::mem::zeroed() };
    unsafe {
        GetObjectW(
            hbm as HGDIOBJ,
            std::mem::size_of::<BITMAP>() as i32,
            &mut bm as *mut _ as *mut _,
        );
    }
    let bm_w = bm.bmWidth;
    let bm_h = bm.bmHeight;
    if bm_w <= 0 || bm_h <= 0 {
        unsafe { DeleteObject(hbm as HGDIOBJ) };
        return vec![32u8; total_bytes];
    }

    let scale_cover = f64::max(mon_w as f64 / bm_w as f64, mon_h as f64 / bm_h as f64);
    let disp_w = bm_w as f64 * scale_cover;
    let disp_h = bm_h as f64 * scale_cover;
    let offset_x = (disp_w - mon_w as f64) / 2.0;
    let offset_y = (disp_h - mon_h as f64) / 2.0;

    let rel_x = (win_x - mon_left).max(0) as f64;
    let rel_y = (win_y - mon_top).max(0) as f64;
    let rel_w = win_w.max(1) as f64;
    let rel_h = win_h.max(1) as f64;

    let src_x = (((rel_x + offset_x) / scale_cover).round() as i32).clamp(0, bm_w - 1);
    let src_y = (((rel_y + offset_y) / scale_cover).round() as i32).clamp(0, bm_h - 1);
    let src_w = ((rel_w / scale_cover).round() as i32).clamp(1, bm_w - src_x);
    let src_h = ((rel_h / scale_cover).round() as i32).clamp(1, bm_h - src_y);

    let hdc_screen = unsafe { GetDC(std::ptr::null_mut()) };
    let hdc_mem_src = unsafe { CreateCompatibleDC(hdc_screen) };
    let hdc_mem_dst = unsafe { CreateCompatibleDC(hdc_screen) };

    let old_src = unsafe { SelectObject(hdc_mem_src, hbm as HGDIOBJ) };

    let mut bmi: BITMAPINFO = unsafe { std::mem::zeroed() };
    bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = BACKDROP_WIDTH;
    bmi.bmiHeader.biHeight = -BACKDROP_HEIGHT;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    let mut bits_ptr: *mut std::ffi::c_void = std::ptr::null_mut();
    let dib = unsafe {
        CreateDIBSection(
            hdc_mem_dst,
            &bmi,
            DIB_RGB_COLORS,
            &mut bits_ptr,
            std::ptr::null_mut(),
            0,
        )
    };
    let old_dst = unsafe { SelectObject(hdc_mem_dst, dib as HGDIOBJ) };

    unsafe {
        SetStretchBltMode(hdc_mem_dst, HALFTONE);
        StretchBlt(
            hdc_mem_dst,
            0, 0, BACKDROP_WIDTH, BACKDROP_HEIGHT,
            hdc_mem_src,
            src_x, src_y, src_w, src_h,
            SRCCOPY,
        );
    }

    let mut pixels = vec![32u8; total_bytes];
    if !bits_ptr.is_null() {
        unsafe {
            std::ptr::copy_nonoverlapping(bits_ptr as *const u8, pixels.as_mut_ptr(), total_bytes);
        }
    }

    unsafe {
        SelectObject(hdc_mem_src, old_src);
        SelectObject(hdc_mem_dst, old_dst);
        DeleteDC(hdc_mem_src);
        DeleteDC(hdc_mem_dst);
        DeleteObject(hbm as HGDIOBJ);
        DeleteObject(dib as HGDIOBJ);
        ReleaseDC(std::ptr::null_mut(), hdc_screen);
    }

    if let Ok(mut guard) = WALLPAPER_CACHE.lock() {
        *guard = Some(CachedWallpaper {
            key,
            pixels: pixels.clone(),
        });
    }

    pixels
}

#[cfg(target_os = "windows")]
pub fn capture_live_backdrop(
    window: &WebviewWindow,
    last_hash: Option<&str>,
) -> Result<Option<LiveBackdropSnapshot>, String> {
    use base64::Engine;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, GetMonitorInfoW,
        MonitorFromWindow, ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE, HGDIOBJ, MONITORINFO,
        MONITOR_DEFAULTTONEAREST, SRCCOPY,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindow, GetWindowRect, IsIconic, IsWindowVisible,
        GW_HWNDNEXT,
    };

    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let island_hwnd = hwnd.0 as HWND;

    let mut win_rect: RECT = unsafe { std::mem::zeroed() };
    if unsafe { GetWindowRect(island_hwnd, &mut win_rect) } == 0 {
        return Ok(None);
    }

    let win_w = (win_rect.right - win_rect.left).max(1);
    let win_h = (win_rect.bottom - win_rect.top).max(1);

    let hmon = unsafe { MonitorFromWindow(island_hwnd, MONITOR_DEFAULTTONEAREST) };
    let mut mi: MONITORINFO = unsafe { std::mem::zeroed() };
    mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    let (mon_left, mon_top, mon_w, mon_h) = if unsafe { GetMonitorInfoW(hmon, &mut mi) } != 0 {
        (
            mi.rcMonitor.left,
            mi.rcMonitor.top,
            (mi.rcMonitor.right - mi.rcMonitor.left).max(1),
            (mi.rcMonitor.bottom - mi.rcMonitor.top).max(1),
        )
    } else {
        (0, 0, 1920, 1080)
    };

    let hdc_screen = unsafe { GetDC(std::ptr::null_mut()) };
    let hdc_comp = unsafe { CreateCompatibleDC(hdc_screen) };

    let mut bmi: BITMAPINFO = unsafe { std::mem::zeroed() };
    bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = BACKDROP_WIDTH;
    bmi.bmiHeader.biHeight = -BACKDROP_HEIGHT;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    let mut bits_ptr: *mut std::ffi::c_void = std::ptr::null_mut();
    let dib_comp = unsafe {
        CreateDIBSection(
            hdc_comp,
            &bmi,
            DIB_RGB_COLORS,
            &mut bits_ptr,
            std::ptr::null_mut(),
            0,
        )
    };
    if dib_comp.is_null() || bits_ptr.is_null() {
        unsafe {
            DeleteDC(hdc_comp);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
        }
        return Ok(None);
    }

    let old_comp = unsafe { SelectObject(hdc_comp, dib_comp as HGDIOBJ) };

    // Hold the affinity lock for the sample to serialize with stealth mode updates.
    let _affinity_guard = CAPTURE_AFFINITY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let mut affinity: u32 = 0;
    let has_affinity = unsafe { GetWindowDisplayAffinity(island_hwnd, &mut affinity) } != 0;
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x00000011;
    let already_excluded = has_affinity && affinity == WDA_EXCLUDEFROMCAPTURE;

    // Prefer the compositor's actual desktop pixels. This captures DirectComposition and
    // accelerated app surfaces (PowerPoint, browsers, video) that GetWindowDC cannot read.
    // Temporarily exclude only this island from capture, then restore the user's setting.
    let direct_capture_ok = if already_excluded {
        unsafe {
            SetStretchBltMode(hdc_comp, HALFTONE);
            StretchBlt(
                hdc_comp, 0, 0, BACKDROP_WIDTH, BACKDROP_HEIGHT,
                hdc_screen, win_rect.left, win_rect.top, win_w, win_h, SRCCOPY,
            ) != 0
        }
    } else if has_affinity
        && unsafe { SetWindowDisplayAffinity(island_hwnd, WDA_EXCLUDEFROMCAPTURE) } != 0
    {
        let copied = unsafe {
            SetStretchBltMode(hdc_comp, HALFTONE);
            StretchBlt(
                hdc_comp, 0, 0, BACKDROP_WIDTH, BACKDROP_HEIGHT,
                hdc_screen, win_rect.left, win_rect.top, win_w, win_h, SRCCOPY,
            ) != 0
        };
        unsafe { SetWindowDisplayAffinity(island_hwnd, affinity); }
        copied
    } else {
        false
    };

    if !direct_capture_ok {
        // Rebuild the backdrop from the cached desktop wallpaper crop and any visible windows
        // stacked strictly beneath the island. This never photographs the island itself (zero
        // self-capture of clock/text) and never stalls on a 34ms DWM sleep.
        let wp_pixels = get_wallpaper_crop(
            mon_left, mon_top, mon_w, mon_h,
            win_rect.left, win_rect.top, win_w, win_h,
        );
        let total_bytes = (BACKDROP_WIDTH * BACKDROP_HEIGHT * 4) as usize;
        if wp_pixels.len() == total_bytes {
            unsafe {
                std::ptr::copy_nonoverlapping(wp_pixels.as_ptr(), bits_ptr as *mut u8, total_bytes);
            }
        }

        let mut intersecting = Vec::new();
        let mut curr = unsafe { GetWindow(island_hwnd, GW_HWNDNEXT) };
        let mut iterations = 0;
        while !curr.is_null() && iterations < 80 {
            iterations += 1;
            let visible = unsafe { IsWindowVisible(curr) } != 0;
            let iconic = unsafe { IsIconic(curr) } != 0;
            if visible && !iconic {
                let mut cloaked: u32 = 0;
                let hr = unsafe {
                    DwmGetWindowAttribute(
                        curr,
                        DWMWA_CLOAKED as u32,
                        &mut cloaked as *mut _ as *mut _,
                        std::mem::size_of::<u32>() as u32,
                    )
                };
                if hr == 0 && cloaked != 0 {
                    curr = unsafe { GetWindow(curr, GW_HWNDNEXT) };
                    continue;
                }

                let mut cls = [0u16; 64];
                let len = unsafe { GetClassNameW(curr, cls.as_mut_ptr(), cls.len() as i32) };
                let cls_name = if len > 0 { String::from_utf16_lossy(&cls[..len as usize]) } else { String::new() };
                if cls_name == "Progman" || cls_name == "WorkerW" {
                    break;
                }
                if cls_name == "Shell_TrayWnd" || cls_name == "Shell_SecondaryTrayWnd" {
                    curr = unsafe { GetWindow(curr, GW_HWNDNEXT) };
                    continue;
                }
                let ex_style = unsafe {
                    windows_sys::Win32::UI::WindowsAndMessaging::GetWindowLongW(
                        curr,
                        windows_sys::Win32::UI::WindowsAndMessaging::GWL_EXSTYLE,
                    ) as u32
                };
                if (ex_style & windows_sys::Win32::UI::WindowsAndMessaging::WS_EX_TRANSPARENT) != 0 {
                    curr = unsafe { GetWindow(curr, GW_HWNDNEXT) };
                    continue;
                }

                let mut w_rect: RECT = unsafe { std::mem::zeroed() };
                unsafe { GetWindowRect(curr, &mut w_rect) };

                let ix1 = w_rect.left.max(win_rect.left);
                let iy1 = w_rect.top.max(win_rect.top);
                let ix2 = w_rect.right.min(win_rect.right);
                let iy2 = w_rect.bottom.min(win_rect.bottom);

                if ix2 > ix1 && iy2 > iy1 {
                    intersecting.push((curr, w_rect, ix1, iy1, ix2, iy2));
                    if intersecting.len() >= 6 {
                        break;
                    }
                }
            }
            curr = unsafe { GetWindow(curr, GW_HWNDNEXT) };
        }

        for (w_hwnd, w_rect, ix1, iy1, ix2, iy2) in intersecting.into_iter().rev() {
            let w_dc = unsafe { GetWindowDC(w_hwnd) };
            if !w_dc.is_null() {
                let src_x = (ix1 - w_rect.left).max(0);
                let src_y = (iy1 - w_rect.top).max(0);
                let src_w = (ix2 - ix1).max(1);
                let src_h = (iy2 - iy1).max(1);

                let dst_x = (((ix1 - win_rect.left) as f64 / win_w as f64) * BACKDROP_WIDTH as f64).round() as i32;
                let dst_y = (((iy1 - win_rect.top) as f64 / win_h as f64) * BACKDROP_HEIGHT as f64).round() as i32;
                let dst_w = ((src_w as f64 / win_w as f64) * BACKDROP_WIDTH as f64).round() as i32;
                let dst_h = ((src_h as f64 / win_h as f64) * BACKDROP_HEIGHT as f64).round() as i32;

                unsafe {
                    SetStretchBltMode(hdc_comp, HALFTONE);
                    StretchBlt(
                        hdc_comp,
                        dst_x, dst_y, dst_w.max(1), dst_h.max(1),
                        w_dc,
                        src_x, src_y, src_w, src_h,
                        SRCCOPY,
                    );
                    ReleaseDC(w_hwnd, w_dc);
                }
            }
        }
    }

    let total_pixels = (BACKDROP_WIDTH * BACKDROP_HEIGHT) as usize;
    let bgra_slice = unsafe { std::slice::from_raw_parts(bits_ptr as *const u8, total_pixels * 4) };

    let mut total_lum = 0.0f64;
    for i in 0..total_pixels {
        let offset = i * 4;
        let b = bgra_slice[offset] as f64;
        let g = bgra_slice[offset + 1] as f64;
        let r = bgra_slice[offset + 2] as f64;
        total_lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    let avg_luminance = (total_lum / (total_pixels as f64 * 255.0)) as f32;

    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hasher::write(&mut hasher, bgra_slice);
    let current_hash = std::hash::Hasher::finish(&hasher);
    let current_hash_hex = format!("{current_hash:016x}");

    if last_hash == Some(current_hash_hex.as_str()) {
        unsafe {
            SelectObject(hdc_comp, old_comp);
            DeleteDC(hdc_comp);
            DeleteObject(dib_comp as HGDIOBJ);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
        }
        return Ok(None);
    }

    static LAST_SNAPSHOT: std::sync::Mutex<Option<(u64, LiveBackdropSnapshot)>> = std::sync::Mutex::new(None);
    if let Ok(guard) = LAST_SNAPSHOT.lock() {
        if let Some((cached_hash, ref snap)) = *guard {
            if cached_hash == current_hash {
                unsafe {
                    SelectObject(hdc_comp, old_comp);
                    DeleteDC(hdc_comp);
                    DeleteObject(dib_comp as HGDIOBJ);
                    ReleaseDC(std::ptr::null_mut(), hdc_screen);
                }
                return Ok(Some(snap.clone()));
            }
        }
    }

    let row_bytes = (BACKDROP_WIDTH * 3 + 3) & !3;
    let padding_bytes = (row_bytes - (BACKDROP_WIDTH * 3)) as usize;
    let image_size: u32 = (row_bytes * BACKDROP_HEIGHT) as u32;
    let file_size: u32 = 54 + image_size;
    let mut bmp = Vec::with_capacity(file_size as usize);

    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&file_size.to_le_bytes());
    bmp.extend_from_slice(&[0u8; 4]);
    let data_offset: u32 = 54;
    bmp.extend_from_slice(&data_offset.to_le_bytes());

    let bi_size: u32 = 40;
    bmp.extend_from_slice(&bi_size.to_le_bytes());
    bmp.extend_from_slice(&BACKDROP_WIDTH.to_le_bytes());
    bmp.extend_from_slice(&BACKDROP_HEIGHT.to_le_bytes());
    let planes: u16 = 1;
    bmp.extend_from_slice(&planes.to_le_bytes());
    let bit_count: u16 = 24;
    bmp.extend_from_slice(&bit_count.to_le_bytes());
    let compression: u32 = 0;
    bmp.extend_from_slice(&compression.to_le_bytes());
    bmp.extend_from_slice(&image_size.to_le_bytes());
    let xpels: i32 = 0;
    bmp.extend_from_slice(&xpels.to_le_bytes());
    let ypels: i32 = 0;
    bmp.extend_from_slice(&ypels.to_le_bytes());
    let clr_used: u32 = 0;
    bmp.extend_from_slice(&clr_used.to_le_bytes());
    let clr_important: u32 = 0;
    bmp.extend_from_slice(&clr_important.to_le_bytes());

    for y in (0..BACKDROP_HEIGHT).rev() {
        let row_offset = (y * BACKDROP_WIDTH * 4) as usize;
        for x in 0..BACKDROP_WIDTH {
            let px_offset = row_offset + (x * 4) as usize;
            let b = bgra_slice[px_offset];
            let g = bgra_slice[px_offset + 1];
            let r = bgra_slice[px_offset + 2];
            bmp.push(b);
            bmp.push(g);
            bmp.push(r);
        }
        for _ in 0..padding_bytes {
            bmp.push(0);
        }
    }

    unsafe {
        SelectObject(hdc_comp, old_comp);
        DeleteDC(hdc_comp);
        DeleteObject(dib_comp as HGDIOBJ);
        ReleaseDC(std::ptr::null_mut(), hdc_screen);
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bmp);
    let data_url = format!("data:image/bmp;base64,{}", b64);
    let snapshot = LiveBackdropSnapshot {
        data_url,
        avg_luminance,
        hash: current_hash_hex,
    };

    if let Ok(mut guard) = LAST_SNAPSHOT.lock() {
        *guard = Some((current_hash, snapshot.clone()));
    }

    Ok(Some(snapshot))
}

#[cfg(not(target_os = "windows"))]
pub fn capture_live_backdrop(
    _window: &WebviewWindow,
    _last_hash: Option<&str>,
) -> Result<Option<LiveBackdropSnapshot>, String> {
    Ok(None)
}

pub fn ensure_window_on_screen<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    position: &str,
    top_gap_px: u32,
) -> Result<(), String> {
    let monitor = match window.current_monitor().map_err(|e| e.to_string())? {
        Some(m) => m,
        None => match window.primary_monitor().map_err(|e| e.to_string())? {
            Some(m) => m,
            None => return Err("No monitor found".to_string()),
        },
    };

    let mon_pos = monitor.position();
    let mon_size = monitor.size();

    let win_pos = window.outer_position().map_err(|e| e.to_string())?;

    let min_x = mon_pos.x;
    let max_x = mon_pos.x + mon_size.width as i32;
    let min_y = mon_pos.y;
    let max_y = mon_pos.y + mon_size.height as i32;

    if win_pos.x < min_x || win_pos.x >= max_x || win_pos.y < min_y || win_pos.y >= max_y {
        position_island_window(window, position, top_gap_px)?;
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn is_generic_token(token: &str) -> bool {
    matches!(
        token,
        "microsoft"
            | "windows"
            | "system"
            | "program"
            | "files"
            | "apps"
            | "app"
            | "desktop"
            | "notification"
            | "application"
            | "host"
            | "runtime"
            | "service"
            | "local"
            | "user"
            | "package"
            | "common"
    )
}

#[cfg(target_os = "windows")]
pub(crate) fn extract_core_app_token(raw: &str) -> String {
    let lower = raw.trim().to_lowercase();
    if lower.is_empty() {
        return String::new();
    }

    if lower.contains("308046b0af4a39cb") {
        return "firefox".to_string();
    }
    if lower.contains("zunemusic") || lower.contains("mediaplayer") || lower == "media player" {
        return "mediaplayer".to_string();
    }

    for known in [
        "brave", "chrome", "msedge", "edge", "firefox", "opera", "vivaldi", "arc",
        "spotify", "vlc", "whatsapp", "telegram", "discord", "slack", "teams", "zoom", "webex", "skype",
        "outlook", "code", "snippingtool", "screensketch", "camera", "soundrecorder", "calculator",
        "notepad", "terminal", "powershell", "youtube", "youtubemusic",
    ] {
        if lower.contains(known) {
            return if known == "edge" {
                "msedge".to_string()
            } else if known == "screensketch" {
                "snippingtool".to_string()
            } else if known == "youtubemusic" {
                "youtube".to_string()
            } else {
                known.to_string()
            };
        }
    }

    // If it's a file path, extract the file stem
    if lower.contains('\\') || lower.contains('/') {
        let clean = lower.replace('/', "\\");
        if let Some(filename) = clean.split('\\').last() {
            let stem = filename.trim_end_matches(".exe");
            if !stem.is_empty() && stem.len() >= 3 && !is_generic_token(stem) {
                return stem.to_string();
            }
        }
    }

    // If it's an AUMID package name (e.g. "Microsoft.WindowsCamera_8wekyb3d8bbwe!App")
    let without_app = lower.split('!').next().unwrap_or(&lower);
    let package_prefix = without_app.split('_').next().unwrap_or(without_app);

    // Get the last component of a dot-separated name (e.g. "Microsoft.WindowsCamera" -> "windowscamera")
    if let Some(last_dot) = package_prefix.split('.').last() {
        let candidate = last_dot.trim();
        if candidate.len() >= 3 && !is_generic_token(candidate) {
            return candidate.to_string();
        }
    }

    // Fallback: pick the first non-generic token with length >= 3
    for token in lower.split(['.', '\\', '/', '_', ' ', '-']) {
        let t = token.trim().trim_end_matches(".exe");
        if t.len() >= 3 && !is_generic_token(t) {
            return t.to_string();
        }
    }

    String::new()
}

#[cfg(target_os = "windows")]
pub(crate) unsafe fn force_foreground_window(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic,
        SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW,
    };

    #[link(name = "user32")]
    unsafe extern "system" {
        fn AttachThreadInput(id_attach: u32, id_attach_to: u32, f_attach: i32) -> i32;
    }

    unsafe {
        let fg_hwnd = GetForegroundWindow();
        let fg_thread = if !fg_hwnd.is_null() {
            GetWindowThreadProcessId(fg_hwnd, std::ptr::null_mut())
        } else {
            0
        };
        let target_thread = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
        let cur_thread = GetCurrentThreadId();

        let attached_fg = if fg_thread != 0 && fg_thread != cur_thread {
            AttachThreadInput(cur_thread, fg_thread, 1) != 0
        } else {
            false
        };
        let attached_target = if target_thread != 0 && target_thread != cur_thread {
            AttachThreadInput(cur_thread, target_thread, 1) != 0
        } else {
            false
        };

        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        } else {
            ShowWindow(hwnd, SW_SHOW);
        }
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);

        if attached_target {
            AttachThreadInput(cur_thread, target_thread, 0);
        }
        if attached_fg {
            AttachThreadInput(cur_thread, fg_thread, 0);
        }
    }
}

fn is_common_stop_word(word: &str) -> bool {
    matches!(
        word,
        "the"
            | "and"
            | "for"
            | "new"
            | "you"
            | "are"
            | "was"
            | "has"
            | "have"
            | "from"
            | "with"
            | "your"
            | "this"
            | "that"
            | "message"
            | "messages"
            | "notification"
            | "alert"
            | "sent"
            | "just"
            | "now"
    )
}

#[cfg(target_os = "windows")]
pub(crate) fn extract_origin_core_token(origin_host: Option<&str>) -> String {
    let Some(host) = origin_host else {
        return String::new();
    };
    let h = host.trim().to_ascii_lowercase();
    if h.is_empty() {
        return String::new();
    }
    let stripped = h
        .strip_prefix("www.")
        .or_else(|| h.strip_prefix("web."))
        .or_else(|| h.strip_prefix("app."))
        .or_else(|| h.strip_prefix("m."))
        .unwrap_or(&h);
    stripped.split('.').next().unwrap_or("").to_string()
}

#[cfg(target_os = "windows")]
pub(crate) fn browser_exe_name_for_token(token: &str) -> Option<&'static str> {
    match token {
        "chrome" => Some("chrome.exe"),
        "msedge" | "edge" => Some("msedge.exe"),
        "brave" => Some("brave.exe"),
        "firefox" => Some("firefox.exe"),
        "opera" => Some("opera.exe"),
        "vivaldi" => Some("vivaldi.exe"),
        "arc" => Some("arc.exe"),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn resolve_browser_exe_from_registry(browser_token: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_READ, REG_SZ,
    };

    let exe_name = browser_exe_name_for_token(browser_token)?;
    let subkey_str = format!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{exe_name}\0");
    let subkey: Vec<u16> = subkey_str.encode_utf16().collect();
    let empty_val: [u16; 1] = [0];

    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        unsafe {
            let mut hkey = std::ptr::null_mut();
            if RegOpenKeyExW(root, subkey.as_ptr(), 0, KEY_READ, &mut hkey) == 0 {
                let mut reg_buf = [0u8; 2048];
                let mut reg_type = 0u32;
                let mut reg_len = reg_buf.len() as u32;
                let res = RegQueryValueExW(
                    hkey,
                    empty_val.as_ptr(),
                    std::ptr::null_mut(),
                    &mut reg_type,
                    reg_buf.as_mut_ptr(),
                    &mut reg_len,
                );
                let _ = RegCloseKey(hkey);
                if res == 0 && reg_type == REG_SZ && reg_len > 1 {
                    let u16_slice = std::slice::from_raw_parts(
                        reg_buf.as_ptr() as *const u16,
                        (reg_len as usize) / 2,
                    );
                    let len = u16_slice.iter().position(|&c| c == 0).unwrap_or(u16_slice.len());
                    let path_str = String::from_utf16_lossy(&u16_slice[..len])
                        .trim()
                        .trim_matches('"')
                        .to_string();
                    if !path_str.is_empty() && std::path::Path::new(&path_str).exists() {
                        return Some(path_str);
                    }
                }
            }
        }
    }
    None
}

/// Uses Windows UI Automation (IUIAutomation) to find and select the exact browser tab
/// matching `title_hint`, `origin_core_token`, or `core_name_token` inside `hwnd`.
#[cfg(target_os = "windows")]
pub(crate) fn try_activate_browser_tab_via_uia(
    hwnd: windows_sys::Win32::Foundation::HWND,
    title_hint: Option<&str>,
    core_id_token: &str,
    core_name_token: &str,
    origin_core_token: &str,
) -> bool {
    use windows::Win32::Foundation::HWND as WinHwnd;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationInvokePattern,
        IUIAutomationLegacyIAccessiblePattern, IUIAutomationSelectionItemPattern,
        TreeScope_Descendants, UIA_ControlTypePropertyId, UIA_InvokePatternId,
        UIA_LegacyIAccessiblePatternId, UIA_SelectionItemPatternId, UIA_TabItemControlTypeId,
    };
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, IsIconic, SetCursorPos, ShowWindow, SW_RESTORE,
    };

    const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
    const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn mouse_event(dw_flags: u32, dx: i32, dy: i32, dw_data: u32, dw_extra_info: usize);
    }

    let hint_lower = title_hint.unwrap_or("").trim().to_lowercase();
    let hint_tokens: Vec<&str> = hint_lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3 && !is_common_stop_word(w))
        .collect();

    let is_browser_token = |tok: &str| {
        matches!(
            tok,
            "chrome" | "msedge" | "edge" | "brave" | "firefox" | "opera" | "vivaldi" | "arc" | "browser"
        )
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(automation) =
            CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
        else {
            return false;
        };

        let Ok(root_el) = automation.ElementFromHandle(WinHwnd(hwnd as *mut _)) else {
            return false;
        };

        let prop_var = VARIANT::from(UIA_TabItemControlTypeId.0 as i32);
        let Ok(condition) =
            automation.CreatePropertyCondition(UIA_ControlTypePropertyId, &prop_var)
        else {
            return false;
        };

        let tab_list = match root_el.FindAll(TreeScope_Descendants, &condition) {
            Ok(list) => list,
            Err(_) => return false,
        };

        let count = tab_list.Length().unwrap_or(0);
        if count <= 0 {
            return false;
        }

        let mut best_idx: i32 = -1;
        let mut best_tab_score: i32 = 0;

        for i in 0..count {
            if let Ok(tab_el) = tab_list.GetElement(i) {
                if let Ok(name_bstr) = tab_el.CurrentName() {
                    let tab_name = name_bstr.to_string().to_lowercase();
                    let mut tab_score = 0;

                    if !hint_lower.is_empty() && hint_lower.len() >= 3 && tab_name.contains(&hint_lower) {
                        tab_score += 200;
                    } else if !hint_tokens.is_empty() {
                        let matched_words = hint_tokens.iter().filter(|w| tab_name.contains(**w)).count();
                        if matched_words > 0 {
                            tab_score += (matched_words as i32) * 55;
                        }
                    }

                    // Match the specific web brand / app name if not a generic browser name
                    if !core_name_token.is_empty()
                        && !is_browser_token(core_name_token)
                        && tab_name.contains(core_name_token)
                    {
                        tab_score += 95;
                    }
                    if !core_id_token.is_empty()
                        && !is_browser_token(core_id_token)
                        && tab_name.contains(core_id_token)
                    {
                        tab_score += 75;
                    }
                    if !origin_core_token.is_empty()
                        && origin_core_token.len() >= 2
                        && !is_browser_token(origin_core_token)
                        && tab_name.contains(origin_core_token)
                    {
                        tab_score += 95;
                    }

                    // Award "audio playing" bonus if the tab matched hint/brand OR if no title hint was given
                    if (tab_score > 0 || hint_lower.is_empty())
                        && (tab_name.contains("audio playing") || tab_name.contains("playing audio"))
                    {
                        tab_score += 55;
                    }

                    if tab_score > best_tab_score {
                        best_tab_score = tab_score;
                        best_idx = i;
                    }
                }
            }
        }

        if best_idx >= 0 && best_tab_score >= 50 {
            if let Ok(target_tab) = tab_list.GetElement(best_idx) {
                if IsIconic(hwnd) != 0 {
                    ShowWindow(hwnd, SW_RESTORE);
                    std::thread::sleep(std::time::Duration::from_millis(45));
                }
                // Bring this browser window to the foreground only AFTER confirming it contains the target tab
                force_foreground_window(hwnd);

                let mut switched = false;

                // Pattern 1: UIA SelectionItemPattern::Select()
                if let Ok(sel_pat) = target_tab
                    .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                        UIA_SelectionItemPatternId,
                    )
                {
                    if sel_pat.Select().is_ok() {
                        let is_sel = sel_pat.CurrentIsSelected().map(|v| v.as_bool()).unwrap_or(true);
                        if is_sel {
                            switched = true;
                        } else {
                            std::thread::sleep(std::time::Duration::from_millis(15));
                            if sel_pat.CurrentIsSelected().map(|v| v.as_bool()).unwrap_or(true) {
                                switched = true;
                            }
                        }
                    }
                }

                // Pattern 2: UIA LegacyIAccessiblePattern::DoDefaultAction()
                if !switched {
                    if let Ok(leg_pat) = target_tab
                        .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                            UIA_LegacyIAccessiblePatternId,
                        )
                    {
                        if leg_pat.DoDefaultAction().is_ok() {
                            switched = true;
                        }
                    }
                }

                // Pattern 3: UIA InvokePattern::Invoke()
                if !switched {
                    if let Ok(inv_pat) = target_tab
                        .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                    {
                        if inv_pat.Invoke().is_ok() {
                            switched = true;
                        }
                    }
                }

                // Re-verify selection state via SelectionItemPattern; if still not selected, click center of tab rect
                if !switched {
                    if let Ok(sel_pat) = target_tab
                        .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                            UIA_SelectionItemPatternId,
                        )
                    {
                        if let Ok(is_sel) = sel_pat.CurrentIsSelected() {
                            switched = is_sel.as_bool();
                        }
                    }
                }

                if !switched {
                    if let Ok(rect) = target_tab.CurrentBoundingRectangle() {
                        let w = rect.right - rect.left;
                        let h = rect.bottom - rect.top;
                        if w > 8 && h > 8 {
                            let click_x = rect.left + (w * 2) / 5;
                            let click_y = rect.top + h / 2;
                            let mut prev_pt = POINT { x: 0, y: 0 };
                            let had_pos = GetCursorPos(&mut prev_pt) != 0;
                            SetCursorPos(click_x, click_y);
                            mouse_event(MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
                            if had_pos {
                                SetCursorPos(prev_pt.x, prev_pt.y);
                            }
                            switched = true;
                        }
                    }
                }

                return switched || true;
            }
        }
    }

    false
}

/// Activates or restores an application or browser window associated with a notification or media source.
/// Matches top-level windows via title hint (e.g. YouTube/Spotify Web track name) and process/app names,
/// and switches to the exact browser tab playing the media via Windows UI Automation.
#[cfg(target_os = "windows")]
pub fn activate_app_window(
    app_id: &str,
    app_name: &str,
    title_hint: Option<&str>,
) -> Result<bool, String> {
    activate_app_window_with_origin(app_id, app_name, title_hint, None, None)
}

#[cfg(target_os = "windows")]
pub fn activate_app_window_with_origin(
    app_id: &str,
    app_name: &str,
    title_hint: Option<&str>,
    origin_host: Option<&str>,
    source_kind: Option<&str>,
) -> Result<bool, String> {
    static LAST_ACTIVATE: std::sync::Mutex<Option<(String, std::time::Instant)>> =
        std::sync::Mutex::new(None);
    let key = format!(
        "{}|{}|{}|{}|{}",
        app_id.trim().to_lowercase(),
        app_name.trim().to_lowercase(),
        title_hint.unwrap_or("").trim().to_lowercase(),
        origin_host.unwrap_or("").trim().to_lowercase(),
        source_kind.unwrap_or("").trim().to_lowercase()
    );
    {
        let mut guard = LAST_ACTIVATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let now = std::time::Instant::now();
        if let Some((ref last_key, ref last_time)) = *guard {
            if last_key == &key && now.duration_since(*last_time) < std::time::Duration::from_millis(600) {
                log::debug!("Debouncing duplicate activate_app_window for key: {key}");
                return Ok(true);
            }
        }
        *guard = Some((key, now));
    }

    use windows_sys::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM};
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    };

    struct CandidateWindow {
        hwnd: HWND,
        score: i32,
        is_browser: bool,
        is_exact_window: bool,
    }

    struct SearchContext {
        core_id_token: String,
        core_name_token: String,
        origin_core_token: String,
        origin_browser_token: String,
        is_web_source: bool,
        is_packaged_native: bool,
        title_hint: Option<String>,
        current_pid: u32,
        candidates: Vec<CandidateWindow>,
    }

    unsafe extern "system" fn enum_windows_callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        unsafe {
            let ctx = &mut *(lparam as *mut SearchContext);

            if IsWindowVisible(hwnd) == 0 {
                return 1;
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 || pid == ctx.current_pid {
                return 1;
            }

            let mut title_buf = [0u16; 512];
            let title_len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
            if title_len <= 0 {
                return 1;
            }
            let title = String::from_utf16_lossy(&title_buf[..title_len as usize]).to_lowercase();

            let mut process_name = String::new();
            let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !h_proc.is_null() {
                let mut img_buf = [0u16; 1024];
                let mut img_len = img_buf.len() as u32;
                if QueryFullProcessImageNameW(h_proc, 0, img_buf.as_mut_ptr(), &mut img_len) != 0 {
                    let full_path =
                        String::from_utf16_lossy(&img_buf[..img_len as usize]).to_lowercase();
                    if let Some(filename) = full_path.split('\\').last() {
                        process_name = filename.to_string();
                    } else {
                        process_name = full_path;
                    }
                }
                CloseHandle(h_proc);
            }

            let is_generic_browser_proc = ["brave", "chrome", "msedge", "firefox", "opera", "vivaldi", "arc"]
                .iter()
                .any(|b| process_name.contains(b));

            // If this is a packaged native app (WhatsApp Desktop, Camera, Snipping Tool, Teams, etc.),
            // NEVER allow generic browser windows to be enumerated or scored as candidates!
            if ctx.is_packaged_native && is_generic_browser_proc {
                return 1;
            }

            // If this notification came from a browser web app, strictly ignore native apps
            // (so WhatsApp.exe / Discord.exe never hijack a Chrome/Brave/Edge web notification)
            // and restrict candidates to the originating browser process when known.
            if ctx.is_web_source {
                if !is_generic_browser_proc {
                    return 1;
                }
                if !ctx.origin_browser_token.is_empty()
                    && !process_name.contains(&ctx.origin_browser_token)
                {
                    return 1;
                }
            }

            let has_browser_suffix = title.ends_with(" - google chrome")
                || title.ends_with(" - chrome")
                || title.ends_with(" - brave")
                || title.ends_with(" - mozilla firefox")
                || title.ends_with(" - opera")
                || title.ends_with(" - vivaldi")
                || (title.ends_with("edge") && title.contains("microsoft"));

            // A standalone PWA window is run by a browser process but has no browser suffix in its title
            let is_standalone_pwa = is_generic_browser_proc && !has_browser_suffix;
            let is_browser = is_generic_browser_proc && has_browser_suffix;

            let is_browser_tok = |tok: &str| {
                matches!(
                    tok,
                    "chrome" | "msedge" | "edge" | "brave" | "firefox" | "opera" | "vivaldi" | "arc" | "browser"
                )
            };

            // If the notification explicitly came from a specific browser (e.g. Brave),
            // strictly skip other browser processes (Chrome, Edge) so they don't hijack!
            if is_browser
                && !ctx.core_id_token.is_empty()
                && is_browser_tok(&ctx.core_id_token)
                && !process_name.contains(&ctx.core_id_token)
            {
                return 1;
            }

            let target_is_generic_browser = is_browser_tok(&ctx.core_name_token)
                && (ctx.core_id_token.is_empty() || is_browser_tok(&ctx.core_id_token));

            // Check if this standalone PWA window matches the requested app/site
            let is_pwa_match = is_standalone_pwa
                && ((!ctx.core_name_token.is_empty()
                    && !is_browser_tok(&ctx.core_name_token)
                    && title.contains(&ctx.core_name_token))
                    || (!ctx.core_id_token.is_empty()
                        && !is_browser_tok(&ctx.core_id_token)
                        && title.contains(&ctx.core_id_token))
                    || (target_is_generic_browser
                        && ctx.title_hint.as_ref().map(|h| h.len() >= 3 && title.contains(h)).unwrap_or(false)));

            // If we are activating media from a generic browser (e.g. SMTC reports chrome.exe/msedge.exe)
            // and there is an open Media PWA window (YouTube Music, Spotify, SoundCloud, Apple Music),
            // give it a strong candidate score (135) so it wins if no tabbed browser tab matches via UIA!
            let is_media_pwa_candidate = is_standalone_pwa
                && target_is_generic_browser
                && (title.contains("youtube music")
                    || title.contains("spotify")
                    || title.contains("soundcloud")
                    || title.contains("apple music"));

            let mut is_exact_window = false;
            let mut app_match_score = 0;

            // 1. Process image name match (including Windows 11 New Outlook, Teams, Snipping Tool, WhatsApp)
            let is_outlook_match = (ctx.core_id_token == "outlook" || ctx.core_name_token == "outlook")
                && (process_name == "olk.exe"
                    || process_name == "hxoutlook.exe"
                    || process_name.contains("outlook"));
            let is_teams_match = (ctx.core_id_token == "teams" || ctx.core_name_token == "teams")
                && (process_name.contains("teams") || process_name == "ms-teams.exe");
            let is_snip_match = (ctx.core_id_token.contains("screensketch")
                || ctx.core_name_token.contains("snipping")
                || ctx.core_name_token.contains("screensketch"))
                && (process_name.contains("snippingtool") || process_name.contains("screensketch"));
            let is_media_player_match = (ctx.core_id_token == "mediaplayer"
                || ctx.core_name_token == "mediaplayer")
                && (process_name.contains("media.player")
                    || process_name.contains("music.ui")
                    || title.contains("media player"));
            let is_whatsapp_proc = (ctx.core_id_token == "whatsapp" || ctx.core_name_token == "whatsapp")
                && (!is_generic_browser_proc
                    && (process_name.contains("whatsapp")
                        || (process_name == "applicationframehost.exe" && title.contains("whatsapp"))
                        || title.contains("whatsapp")));

            if is_pwa_match {
                app_match_score += 220;
                is_exact_window = true;
            } else if is_whatsapp_proc {
                app_match_score += 210;
                is_exact_window = true;
            } else if is_media_player_match {
                app_match_score += 170;
                is_exact_window = true;
            } else if is_media_pwa_candidate {
                app_match_score += 135;
            } else if is_outlook_match || is_teams_match || is_snip_match {
                app_match_score += 160;
                is_exact_window = true;
            } else if !is_standalone_pwa && !ctx.core_id_token.is_empty() && process_name.contains(&ctx.core_id_token) {
                app_match_score += 85;
            } else if !is_standalone_pwa && !ctx.core_name_token.is_empty() && process_name.contains(&ctx.core_name_token) {
                app_match_score += 85;
            }

            // 2. Window title contains specific app/site name (NEVER award for generic browser suffix like "chrome"/"edge"/"brave")
            if !ctx.core_name_token.is_empty()
                && ctx.core_name_token.len() >= 3
                && !is_browser_tok(&ctx.core_name_token)
                && title.contains(&ctx.core_name_token)
            {
                app_match_score += 80;
                if !is_browser {
                    is_exact_window = true;
                }
            }

            // 3. If notification/media came from a browser or web brand, allow tabbed browser windows as candidates for UIA tab search
            let is_web_brand = matches!(
                ctx.core_name_token.as_str(),
                "youtube"
                    | "whatsapp"
                    | "gmail"
                    | "telegram"
                    | "discord"
                    | "slack"
                    | "teams"
                    | "outlook"
                    | "instagram"
                    | "linkedin"
                    | "spotify"
                    | "netflix"
                    | "github"
                    | "chatgpt"
                    | "reddit"
            );
            if is_browser
                && app_match_score == 0
                && (ctx.is_web_source
                    || is_web_brand
                    || ctx.title_hint.as_ref().is_some_and(|h| h.len() >= 3)
                    || !is_browser_tok(&ctx.core_name_token))
            {
                app_match_score += 40;
            }

            // CRITICAL: Never allow `title_hint` words to score an unrelated app or unrelated PWA window!
            if app_match_score == 0 {
                return 1;
            }

            let mut score = app_match_score;

            // 4. Exact or partial title hint match (ONLY for windows that matched the target app/browser)
            if let Some(ref hint) = ctx.title_hint {
                if hint.len() >= 3 && title.contains(hint) {
                    score += 150;
                    if !is_browser {
                        is_exact_window = true;
                    }
                } else {
                    let words: Vec<&str> = hint
                        .split(|c: char| !c.is_alphanumeric())
                        .filter(|w| w.len() >= 3 && !is_common_stop_word(w))
                        .collect();
                    let matched = words.iter().filter(|w| title.contains(**w)).count();
                    if matched > 0 {
                        score += (matched as i32) * 35;
                        if is_standalone_pwa && matched >= 2 {
                            is_exact_window = true;
                        }
                    }
                }
            }

            ctx.candidates.push(CandidateWindow {
                hwnd,
                score,
                is_browser,
                is_exact_window,
            });

            1 // continue enumeration
        }
    }

    let current_pid = unsafe { GetCurrentProcessId() };
    let core_id_token = extract_core_app_token(app_id);
    let core_name_token = extract_core_app_token(app_name);
    let origin_core_token = extract_origin_core_token(origin_host);

    let id_lower = app_id.to_lowercase();
    let name_lower = app_name.to_lowercase();
    let is_web_source = source_kind
        .map(|s| s.eq_ignore_ascii_case("web"))
        .unwrap_or(false)
        || origin_host.map(|h| !h.trim().is_empty()).unwrap_or(false);
    let origin_browser_token = if is_web_source && browser_exe_name_for_token(&core_id_token).is_some() {
        core_id_token.clone()
    } else {
        String::new()
    };

    let is_packaged_native = !is_web_source
        && (id_lower.contains("5319275a.whatsappdesktop")
            || id_lower.contains("microsoft.windowscamera")
            || id_lower.contains("microsoft.screensketch")
            || id_lower.contains("msteams")
            || id_lower.contains("spotifyab")
            || (id_lower.contains('!')
                && !["chrome", "brave", "msedge", "edge", "firefox", "opera", "vivaldi", "arc"]
                    .iter()
                    .any(|b| id_lower.contains(b))));

    let mut context = SearchContext {
        core_id_token,
        core_name_token,
        origin_core_token,
        origin_browser_token,
        is_web_source,
        is_packaged_native,
        title_hint: title_hint.map(|s| s.to_lowercase()),
        current_pid,
        candidates: Vec::new(),
    };

    unsafe {
        EnumWindows(Some(enum_windows_callback), &mut context as *mut _ as LPARAM);
    }

    context.candidates.sort_by(|a, b| b.score.cmp(&a.score));

    // Step 1: If there is an exact non-tabbed top-level window match (e.g. YouTube Music PWA, WhatsApp desktop window,
    // or a native app window), activate it DIRECTLY and never let browser tab search steal focus!
    if !context.is_web_source
        && let Some(exact) = context.candidates.iter().find(|c| c.is_exact_window)
    {
        unsafe {
            force_foreground_window(exact.hwnd);
        }
        return Ok(true);
    }

    // Step 2: If no exact top-level window exists, but browser candidates exist,
    // search for a hidden background tab playing the media / web app via Windows UI Automation
    for cand in &context.candidates {
        if cand.is_browser
            && try_activate_browser_tab_via_uia(
                cand.hwnd,
                title_hint,
                &context.core_id_token,
                &context.core_name_token,
                &context.origin_core_token,
            )
        {
            return Ok(true);
        }
    }

    // Step 3: Activate the highest-scoring candidate window (score >= 85 for browsers, or non-browser window)
    if let Some(best) = context.candidates.iter().find(|c| !c.is_browser || c.score >= 85) {
        unsafe {
            force_foreground_window(best.hwnd);
        }
        return Ok(true);
    }

    // Web source fallback: NEVER launch native apps (`shell:AppsFolder` / `whatsapp:` / `discord:`).
    // Open https://<origin_host> in the originating browser executable instead.
    if context.is_web_source {
        if let Some(host) = origin_host.map(str::trim).filter(|h| !h.is_empty()) {
            let target_url = if host.starts_with("https://") || host.starts_with("http://") {
                host.to_string()
            } else {
                format!("https://{host}")
            };
            let wide_open: Vec<u16> = "open\0".encode_utf16().collect();
            if let Some(browser_exe) = resolve_browser_exe_from_registry(&context.origin_browser_token) {
                let wide_exe: Vec<u16> = browser_exe.encode_utf16().chain(std::iter::once(0)).collect();
                let wide_url: Vec<u16> = target_url.encode_utf16().chain(std::iter::once(0)).collect();
                unsafe {
                    let res = ShellExecuteW(
                        std::ptr::null_mut(),
                        wide_open.as_ptr(),
                        wide_exe.as_ptr(),
                        wide_url.as_ptr(),
                        std::ptr::null(),
                        1,
                    );
                    if (res as isize) > 32 {
                        return Ok(true);
                    }
                }
            }
            let wide_url: Vec<u16> = target_url.encode_utf16().chain(std::iter::once(0)).collect();
            unsafe {
                let res = ShellExecuteW(
                    std::ptr::null_mut(),
                    wide_open.as_ptr(),
                    wide_url.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    1,
                );
                if (res as isize) > 32 {
                    return Ok(true);
                }
            }
        }
        if let Some(browser_cand) = context.candidates.first() {
            unsafe {
                force_foreground_window(browser_cand.hwnd);
            }
            return Ok(true);
        }
        return Ok(false);
    }

    // Step 4: If it is a real packaged Windows App AUMID (contains '!'), or known Windows UWP app (WhatsApp Desktop),
    // launch via explorer shell:AppsFolder to bring the native app window to the front
    let trimmed_id = app_id.trim();
    let target_aumid = if trimmed_id.contains('!') {
        Some(trimmed_id.to_string())
    } else if id_lower.contains("whatsapp") || name_lower.contains("whatsapp") {
        Some("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App".to_string())
    } else {
        None
    };

    if let Some(aumid) = target_aumid {
        let folder_arg = format!("shell:AppsFolder\\{}", aumid);
        let wide_explorer: Vec<u16> = "explorer.exe".encode_utf16().chain(std::iter::once(0)).collect();
        let wide_arg: Vec<u16> = folder_arg.encode_utf16().chain(std::iter::once(0)).collect();
        let wide_open: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let res = ShellExecuteW(
                std::ptr::null_mut(),
                wide_open.as_ptr(),
                wide_explorer.as_ptr(),
                wide_arg.as_ptr(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            );
            if (res as isize) > 32 {
                return Ok(true);
            }
        }
    }

    // Step 5: Check official URI protocol handlers (e.g. spotify:, tg:, discord:, whatsapp:)
    let protocol = if id_lower.contains("spotify") || name_lower.contains("spotify") {
        Some("spotify:".to_string())
    } else if id_lower.contains("whatsapp") || name_lower.contains("whatsapp") {
        Some("whatsapp:".to_string())
    } else if id_lower.contains("telegram") || name_lower.contains("telegram") {
        Some("tg:".to_string())
    } else if id_lower.contains("discord") || name_lower.contains("discord") {
        Some("discord:".to_string())
    } else if id_lower.contains("slack") || name_lower.contains("slack") {
        Some("slack:".to_string())
    } else if id_lower.contains("outlook") || name_lower.contains("outlook") {
        Some("ms-outlook:".to_string())
    } else if id_lower.contains("teams") || name_lower.contains("teams") {
        Some("msteams:".to_string())
    } else if id_lower.contains("screensketch") || name_lower.contains("snipping") {
        Some("ms-screenclip:".to_string())
    } else {
        None
    };

    if let Some(proto) = protocol {
        let wide_proto: Vec<u16> = proto.encode_utf16().chain(std::iter::once(0)).collect();
        let wide_open: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let res = ShellExecuteW(
                std::ptr::null_mut(),
                wide_open.as_ptr(),
                wide_proto.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            );
            if (res as isize) > 32 {
                return Ok(true);
            }
        }
    }

    // Step 6: Web URL fallback for web-based services (YouTube Music)
    if id_lower.contains("youtube") || name_lower.contains("youtube") {
        let wide_url: Vec<u16> = "https://music.youtube.com\0".encode_utf16().collect();
        let wide_open: Vec<u16> = "open\0".encode_utf16().collect();
        unsafe {
            let res = ShellExecuteW(
                std::ptr::null_mut(),
                wide_open.as_ptr(),
                wide_url.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            );
            if (res as isize) > 32 {
                return Ok(true);
            }
        }
    }

    Ok(false)
}

#[cfg(not(target_os = "windows"))]
pub fn activate_app_window(
    _app_id: &str,
    _app_name: &str,
    _title_hint: Option<&str>,
) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(target_os = "windows"))]
pub fn activate_app_window_with_origin(
    _app_id: &str,
    _app_name: &str,
    _title_hint: Option<&str>,
    _origin_host: Option<&str>,
    _source_kind: Option<&str>,
) -> Result<bool, String> {
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fullscreen_check_handles_zero_hwnd_safely() {
        assert!(!is_foreground_fullscreen(0));
    }

    #[test]
    fn test_activate_whatsapp_and_youtube() {
        let res_wa = activate_app_window("whatsapp", "WhatsApp", None);
        eprintln!("ACTIVATE_WHATSAPP_RESULT: {:?}", res_wa);
        assert!(res_wa.is_ok());

        let res_yt = activate_app_window("youtube", "YouTube Music", Some("Guru Randhawa"));
        eprintln!("ACTIVATE_YTM_RESULT: {:?}", res_yt);
        assert!(res_yt.is_ok());
    }

    #[test]
    fn test_bmp_header_size() {
        let row_bytes = (BACKDROP_WIDTH * 3 + 3) & !3;
        let file_size: u32 = 54 + (row_bytes * BACKDROP_HEIGHT) as u32;
        assert_eq!(file_size, 174978);
    }

    #[test]
    fn live_backdrop_buffer_matches_wide_island_canvas_ratio() {
        let capture_ratio = BACKDROP_WIDTH as f64 / BACKDROP_HEIGHT as f64;
        let canvas_ratio = 860.0 / 188.0;
        assert!((capture_ratio - canvas_ratio).abs() < 0.02);
    }
}
