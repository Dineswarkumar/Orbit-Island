//! Native Windows OLE Drag-and-Drop (`CF_HDROP` via `DoDragDrop`) and Clipboard `CF_HDROP`
//! so files on ORBIT's Shelf can be dragged directly into Explorer, WhatsApp, Discord, or browsers,
//! or copied as real files for instant Ctrl+V pasting.

#[cfg(target_os = "windows")]
use std::sync::Mutex;
#[cfg(target_os = "windows")]
use tauri::{Emitter, Manager};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{
    DRAGDROP_E_INVALIDHWND, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS,
    DV_E_FORMATETC, E_NOTIMPL, GlobalFree, HGLOBAL, POINTL, S_FALSE, S_OK,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::{
    DATADIR_GET, DVASPECT_CONTENT, FORMATETC, IAdviseSink, IDataObject, IDataObject_Impl,
    IEnumFORMATETC, IEnumSTATDATA, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Ole::{
    DoDragDrop, IDropSource, IDropSource_Impl, IDropTarget, IDropTarget_Impl, OleInitialize,
    RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP, CF_UNICODETEXT, DROPEFFECT,
    DROPEFFECT_COPY, DROPEFFECT_NONE,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Shell::{DragQueryFileW, HDROP, SHCreateStdEnumFmtEtc};
#[cfg(target_os = "windows")]
use windows_core::{implement, w, BOOL, HRESULT, Ref, Result as WinResult};

#[cfg(target_os = "windows")]
#[repr(C)]
struct DropFilesHeader {
    p_files: u32,
    pt_x: i32,
    pt_y: i32,
    f_nc: i32,
    f_wide: i32,
}

/// Encodes local file paths into a Windows `DROPFILES` UTF-16 double-null-terminated byte buffer.
pub fn encode_dropfiles_payload(paths: &[String]) -> Result<Vec<u8>, String> {
    if paths.is_empty() {
        return Err("Provide at least one file path.".to_string());
    }

    let mut wide_chars: Vec<u16> = Vec::new();
    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            continue;
        }
        wide_chars.extend(trimmed.encode_utf16());
        wide_chars.push(0);
    }
    if wide_chars.is_empty() {
        return Err("Provide at least one valid file path.".to_string());
    }
    wide_chars.push(0); // double null terminator

    let header_size = std::mem::size_of::<DropFilesHeader>();
    let mut payload = Vec::with_capacity(header_size + wide_chars.len() * 2);

    let header = DropFilesHeader {
        p_files: header_size as u32,
        pt_x: 0,
        pt_y: 0,
        f_nc: 0,
        f_wide: 1,
    };
    let header_bytes = unsafe {
        std::slice::from_raw_parts(
            (&header as *const DropFilesHeader) as *const u8,
            header_size,
        )
    };
    payload.extend_from_slice(header_bytes);
    for unit in wide_chars {
        payload.extend_from_slice(&unit.to_le_bytes());
    }
    Ok(payload)
}

#[cfg(target_os = "windows")]
fn alloc_hdrop_hglobal(paths: &[String]) -> Result<HGLOBAL, String> {
    let payload = encode_dropfiles_payload(paths)?;
    unsafe {
        let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, payload.len())
            .map_err(|e| format!("Failed to allocate clipboard/drag buffer: {e}"))?;
        let ptr = GlobalLock(hglobal) as *mut u8;
        if ptr.is_null() {
            let _ = GlobalFree(Some(hglobal));
            return Err("Failed to lock Windows global memory buffer.".to_string());
        }
        std::ptr::copy_nonoverlapping(payload.as_ptr(), ptr, payload.len());
        let _ = GlobalUnlock(hglobal);
        Ok(hglobal)
    }
}

#[cfg(target_os = "windows")]
#[implement(IDataObject)]
struct FileDropDataObject {
    paths: Vec<String>,
}

#[cfg(target_os = "windows")]
impl FileDropDataObject {
    fn is_hdrop_format(fmt: *const FORMATETC) -> bool {
        if fmt.is_null() {
            return false;
        }
        unsafe {
            let f = &*fmt;
            f.cfFormat == CF_HDROP.0
                && f.dwAspect == DVASPECT_CONTENT.0
                && (f.tymed & (TYMED_HGLOBAL.0 as u32)) != 0
        }
    }
}

#[cfg(target_os = "windows")]
impl IDataObject_Impl for FileDropDataObject_Impl {
    fn GetData(&self, pformatetcin: *const FORMATETC) -> WinResult<STGMEDIUM> {
        if !FileDropDataObject::is_hdrop_format(pformatetcin) {
            return Err(DV_E_FORMATETC.into());
        }
        let hglobal = alloc_hdrop_hglobal(&self.paths)
            .map_err(|_| windows_core::Error::from(DV_E_FORMATETC))?;
        Ok(STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: hglobal },
            pUnkForRelease: std::mem::ManuallyDrop::new(None),
        })
    }

    fn GetDataHere(
        &self,
        _pformatetcin: *const FORMATETC,
        _pmedium: *mut STGMEDIUM,
    ) -> WinResult<()> {
        Err(E_NOTIMPL.into())
    }

    fn QueryGetData(&self, pformatetcin: *const FORMATETC) -> HRESULT {
        if FileDropDataObject::is_hdrop_format(pformatetcin) {
            S_OK
        } else {
            DV_E_FORMATETC
        }
    }

    fn GetCanonicalFormatEtc(
        &self,
        _pformatectin: *const FORMATETC,
        pformatetcout: *mut FORMATETC,
    ) -> HRESULT {
        if !pformatetcout.is_null() {
            unsafe {
                (*pformatetcout).ptd = std::ptr::null_mut();
            }
        }
        E_NOTIMPL
    }

    fn SetData(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *const STGMEDIUM,
        _frelease: BOOL,
    ) -> WinResult<()> {
        Err(E_NOTIMPL.into())
    }

    fn EnumFormatEtc(&self, dwdirection: u32) -> WinResult<IEnumFORMATETC> {
        if dwdirection == DATADIR_GET.0 as u32 {
            let fmt = FORMATETC {
                cfFormat: CF_HDROP.0,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            unsafe { SHCreateStdEnumFmtEtc(&[fmt]) }
        } else {
            Err(E_NOTIMPL.into())
        }
    }

    fn DAdvise(
        &self,
        _pformatetc: *const FORMATETC,
        _advf: u32,
        _padvsink: Ref<'_, IAdviseSink>,
    ) -> WinResult<u32> {
        Err(E_NOTIMPL.into())
    }

    fn DUnadvise(&self, _dwconnection: u32) -> WinResult<()> {
        Err(E_NOTIMPL.into())
    }

    fn EnumDAdvise(&self) -> WinResult<IEnumSTATDATA> {
        Err(E_NOTIMPL.into())
    }
}

#[cfg(target_os = "windows")]
#[implement(IDropSource)]
struct FileDropSource;

#[cfg(target_os = "windows")]
impl IDropSource_Impl for FileDropSource_Impl {
    fn QueryContinueDrag(&self, fescapepressed: BOOL, grfkeystate: MODIFIERKEYS_FLAGS) -> HRESULT {
        if fescapepressed.as_bool() {
            return DRAGDROP_S_CANCEL;
        }
        if (grfkeystate & MK_LBUTTON) == MODIFIERKEYS_FLAGS(0) {
            return DRAGDROP_S_DROP;
        }
        S_OK
    }

    fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// Starts a native Windows OLE `DoDragDrop` operation on the calling STA UI thread.
#[cfg(target_os = "windows")]
pub fn start_file_drag_on_ui_thread(paths: Vec<String>) -> Result<(), String> {
    if paths.is_empty() {
        return Err("No files provided to drag.".to_string());
    }
    unsafe {
        let _ = OleInitialize(None);
        let data_object: IDataObject = FileDropDataObject { paths }.into();
        let drop_source: IDropSource = FileDropSource.into();
        let mut effect = DROPEFFECT(0);
        let hr = DoDragDrop(&data_object, &drop_source, DROPEFFECT_COPY, &mut effect);
        if hr == DRAGDROP_S_DROP || hr == DRAGDROP_S_CANCEL || hr == S_OK || hr == S_FALSE {
            Ok(())
        } else {
            Err(format!("Drag operation failed (HRESULT 0x{:08X}).", hr.0 as u32))
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn start_file_drag_on_ui_thread(_paths: Vec<String>) -> Result<(), String> {
    Err("Native drag-out is only supported on Windows.".to_string())
}

/// Places local file paths onto the Windows clipboard as `CF_HDROP` so Ctrl+V attaches them in apps.
#[cfg(target_os = "windows")]
pub fn copy_files_to_clipboard(paths: &[String]) -> Result<usize, String> {
    let hglobal = alloc_hdrop_hglobal(paths)?;
    unsafe {
        if OpenClipboard(None).is_err() {
            let _ = GlobalFree(Some(hglobal));
            return Err("Could not open Windows clipboard. Another app may be using it.".to_string());
        }
        if let Err(err) = EmptyClipboard() {
            let _ = CloseClipboard();
            let _ = GlobalFree(Some(hglobal));
            return Err(format!("Could not clear clipboard: {err}"));
        }
        let handle = windows::Win32::Foundation::HANDLE(hglobal.0);
        if let Err(err) = SetClipboardData(CF_HDROP.0 as u32, Some(handle)) {
            let _ = CloseClipboard();
            let _ = GlobalFree(Some(hglobal));
            return Err(format!("Could not copy file(s) to clipboard: {err}"));
        }
        let _ = CloseClipboard();
    }
    Ok(paths.len())
}

#[cfg(not(target_os = "windows"))]
pub fn copy_files_to_clipboard(_paths: &[String]) -> Result<usize, String> {
    Err("File clipboard copy is only supported on Windows.".to_string())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WebDragPayload {
    pub kind: String,
    pub value: String,
}

fn extract_attr_url(html: &str, tag: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut search_from = 0usize;
    while let Some(rel_idx) = lower[search_from..].find(tag) {
        let tag_start = search_from + rel_idx;
        let tag_end = lower[tag_start..]
            .find('>')
            .map(|e| tag_start + e + 1)
            .unwrap_or(html.len());
        let fragment = &html[tag_start..tag_end];
        let frag_lower = &lower[tag_start..tag_end];
        for attr in ["src=\"", "src='"] {
            if let Some(a_idx) = frag_lower.find(attr) {
                let val_start = a_idx + attr.len();
                let quote = if attr.ends_with('"') { '"' } else { '\'' };
                if let Some(val_end_rel) = fragment[val_start..].find(quote) {
                    let candidate = fragment[val_start..val_start + val_end_rel]
                        .replace("&amp;", "&")
                        .trim()
                        .to_string();
                    let cand_lower = candidate.to_ascii_lowercase();
                    if cand_lower.starts_with("https://") || cand_lower.starts_with("http://") {
                        return Some(candidate);
                    }
                }
            }
        }
        search_from = tag_end;
    }
    None
}

pub fn classify_web_payload(
    html: Option<&str>,
    url: Option<&str>,
    plain: Option<&str>,
) -> Option<WebDragPayload> {
    if let Some(html_text) = html {
        if let Some(img_url) = extract_attr_url(html_text, "<img") {
            return Some(WebDragPayload {
                kind: "image".to_string(),
                value: img_url,
            });
        }
        if let Some(vid_url) =
            extract_attr_url(html_text, "<video").or_else(|| extract_attr_url(html_text, "<source"))
        {
            return Some(WebDragPayload {
                kind: "video".to_string(),
                value: vid_url,
            });
        }
    }

    let url_candidate = url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            plain
                .map(str::trim)
                .filter(|s| s.to_ascii_lowercase().starts_with("https://") || s.to_ascii_lowercase().starts_with("http://"))
                .filter(|s| !s.contains(char::is_whitespace))
        });

    if let Some(u) = url_candidate {
        let path_part = u.split('?').next().unwrap_or(u).to_ascii_lowercase();
        let kind = if [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".svg"]
            .iter()
            .any(|ext| path_part.ends_with(ext))
        {
            "image"
        } else if [".mp4", ".webm", ".mov", ".m4v"]
            .iter()
            .any(|ext| path_part.ends_with(ext))
        {
            "video"
        } else {
            "link"
        };
        return Some(WebDragPayload {
            kind: kind.to_string(),
            value: u.to_string(),
        });
    }

    if let Some(text) = plain.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(WebDragPayload {
            kind: "text".to_string(),
            value: text.to_string(),
        });
    }

    None
}

#[cfg(target_os = "windows")]
#[derive(Clone)]
enum ActiveDropPayload {
    Files(Vec<String>),
    Web(WebDragPayload),
}

#[cfg(target_os = "windows")]
unsafe fn read_hdrop_paths(data_obj: &IDataObject) -> Option<Vec<String>> {
    let fmt = FORMATETC {
        cfFormat: CF_HDROP.0,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    let mut medium = unsafe { data_obj.GetData(&fmt) }.ok()?;
    let hdrop = HDROP(unsafe { medium.u.hGlobal.0 });
    let count = unsafe { DragQueryFileW(hdrop, 0xFFFFFFFF, None) };
    let mut paths = Vec::new();
    for i in 0..count {
        let len = unsafe { DragQueryFileW(hdrop, i, None) };
        if len > 0 {
            let mut buf = vec![0u16; (len + 1) as usize];
            let written = unsafe { DragQueryFileW(hdrop, i, Some(&mut buf)) };
            if written > 0 {
                paths.push(String::from_utf16_lossy(&buf[..written as usize]));
            }
        }
    }
    unsafe { ReleaseStgMedium(&mut medium) };
    if paths.is_empty() {
        None
    } else {
        Some(paths)
    }
}

#[cfg(target_os = "windows")]
unsafe fn read_clipboard_utf16(data_obj: &IDataObject, cf_format: u16) -> Option<String> {
    let fmt = FORMATETC {
        cfFormat: cf_format,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    let mut medium = unsafe { data_obj.GetData(&fmt) }.ok()?;
    let hglobal = unsafe { medium.u.hGlobal };
    let size = unsafe { GlobalSize(hglobal) };
    let ptr = unsafe { GlobalLock(hglobal) } as *const u16;
    let text = if !ptr.is_null() && size >= 2 {
        let max_u16 = size / 2;
        let slice = unsafe { std::slice::from_raw_parts(ptr, max_u16) };
        let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        Some(String::from_utf16_lossy(&slice[..end]))
    } else {
        None
    };
    if !ptr.is_null() {
        let _ = unsafe { GlobalUnlock(hglobal) };
    }
    unsafe { ReleaseStgMedium(&mut medium) };
    text
}

#[cfg(target_os = "windows")]
unsafe fn read_clipboard_utf8(data_obj: &IDataObject, cf_format: u16) -> Option<String> {
    let fmt = FORMATETC {
        cfFormat: cf_format,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    let mut medium = unsafe { data_obj.GetData(&fmt) }.ok()?;
    let hglobal = unsafe { medium.u.hGlobal };
    let size = unsafe { GlobalSize(hglobal) };
    let ptr = unsafe { GlobalLock(hglobal) } as *const u8;
    let text = if !ptr.is_null() && size > 0 {
        let slice = unsafe { std::slice::from_raw_parts(ptr, size) };
        let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
        Some(String::from_utf8_lossy(&slice[..end]).into_owned())
    } else {
        None
    };
    if !ptr.is_null() {
        let _ = unsafe { GlobalUnlock(hglobal) };
    }
    unsafe { ReleaseStgMedium(&mut medium) };
    text
}

#[cfg(target_os = "windows")]
unsafe fn inspect_drop_payload(data_obj: &IDataObject) -> Option<ActiveDropPayload> {
    if let Some(paths) = unsafe { read_hdrop_paths(data_obj) } {
        return Some(ActiveDropPayload::Files(paths));
    }
    let cf_html = unsafe { RegisterClipboardFormatW(w!("HTML Format")) } as u16;
    let cf_url_w = unsafe { RegisterClipboardFormatW(w!("UniformResourceLocatorW")) } as u16;
    let cf_url_a = unsafe { RegisterClipboardFormatW(w!("UniformResourceLocator")) } as u16;

    let html = if cf_html != 0 {
        unsafe { read_clipboard_utf8(data_obj, cf_html) }
    } else {
        None
    };
    let url = if cf_url_w != 0 {
        unsafe { read_clipboard_utf16(data_obj, cf_url_w) }
    } else {
        None
    }
    .or_else(|| {
        if cf_url_a != 0 {
            unsafe { read_clipboard_utf8(data_obj, cf_url_a) }
        } else {
            None
        }
    });
    let plain = unsafe { read_clipboard_utf16(data_obj, CF_UNICODETEXT.0) };

    classify_web_payload(html.as_deref(), url.as_deref(), plain.as_deref())
        .map(ActiveDropPayload::Web)
}

#[cfg(target_os = "windows")]
#[implement(IDropTarget)]
struct UnifiedDropTarget {
    app: tauri::AppHandle,
    hwnd: isize,
    active: Mutex<Option<ActiveDropPayload>>,
}

#[cfg(target_os = "windows")]
impl UnifiedDropTarget {
    fn client_pos(&self, pt: &POINTL) -> serde_json::Value {
        let mut client_pt = windows_sys::Win32::Foundation::POINT { x: pt.x, y: pt.y };
        unsafe {
            windows_sys::Win32::Graphics::Gdi::ScreenToClient(
                self.hwnd as windows_sys::Win32::Foundation::HWND,
                &mut client_pt,
            );
        }
        serde_json::json!({ "x": client_pt.x, "y": client_pt.y })
    }
}

#[cfg(target_os = "windows")]
impl IDropTarget_Impl for UnifiedDropTarget_Impl {
    fn DragEnter(
        &self,
        pdataobj: Ref<'_, IDataObject>,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        let Some(data_obj) = pdataobj.as_ref() else {
            if !pdweffect.is_null() {
                unsafe { *pdweffect = DROPEFFECT_NONE };
            }
            return Ok(());
        };
        let payload = unsafe { inspect_drop_payload(data_obj) };
        let pos = self.client_pos(pt);
        let mut guard = self.active.lock().unwrap_or_else(|p| p.into_inner());
        *guard = payload.clone();
        drop(guard);

        match payload {
            Some(ActiveDropPayload::Files(paths)) => {
                let _ = self.app.emit(
                    "tauri://drag-enter",
                    serde_json::json!({ "paths": paths, "position": pos }),
                );
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_COPY };
                }
            }
            Some(ActiveDropPayload::Web(web)) => {
                let _ = self.app.emit(
                    "orbit://web-drag-enter",
                    serde_json::json!({ "kind": web.kind, "value": web.value, "position": pos }),
                );
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_COPY };
                }
            }
            None => {
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_NONE };
                }
            }
        }
        Ok(())
    }

    fn DragOver(
        &self,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        let current = self.active.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let pos = self.client_pos(pt);
        match current {
            Some(ActiveDropPayload::Files(_)) => {
                let _ = self
                    .app
                    .emit("tauri://drag-over", serde_json::json!({ "position": pos }));
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_COPY };
                }
            }
            Some(ActiveDropPayload::Web(_)) => {
                let _ = self.app.emit(
                    "orbit://web-drag-over",
                    serde_json::json!({ "position": pos }),
                );
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_COPY };
                }
            }
            None => {
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_NONE };
                }
            }
        }
        Ok(())
    }

    fn DragLeave(&self) -> WinResult<()> {
        let prev = self
            .active
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        match prev {
            Some(ActiveDropPayload::Files(_)) => {
                let _ = self.app.emit("tauri://drag-leave", ());
            }
            Some(ActiveDropPayload::Web(_)) => {
                let _ = self.app.emit("orbit://web-drag-leave", ());
            }
            None => {}
        }
        Ok(())
    }

    fn Drop(
        &self,
        pdataobj: Ref<'_, IDataObject>,
        _grfkeystate: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdweffect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        let stored = self
            .active
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        let payload = pdataobj
            .as_ref()
            .and_then(|obj| unsafe { inspect_drop_payload(obj) })
            .or(stored);
        let pos = self.client_pos(pt);

        match payload {
            Some(ActiveDropPayload::Files(paths)) => {
                let _ = self.app.emit(
                    "tauri://drag-drop",
                    serde_json::json!({ "paths": paths, "position": pos }),
                );
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_COPY };
                }
            }
            Some(ActiveDropPayload::Web(web)) => {
                let _ = self.app.emit(
                    "orbit://web-drag-drop",
                    serde_json::json!({ "kind": web.kind, "value": web.value, "position": pos }),
                );
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_COPY };
                }
            }
            None => {
                if !pdweffect.is_null() {
                    unsafe { *pdweffect = DROPEFFECT_NONE };
                }
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn collect_child_hwnds(
    hwnd: windows_sys::Win32::Foundation::HWND,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::BOOL {
    let list = unsafe { &mut *(lparam as *mut Vec<isize>) };
    list.push(hwnd as isize);
    1
}

/// Replaces `wry`'s `CF_HDROP`-only `IDropTarget` across the main window and WebView2 child HWNDs
/// with a unified `IDropTarget` that handles both Explorer files and browser links/images/text.
#[cfg(target_os = "windows")]
pub fn install_unified_drop_target(window: &tauri::WebviewWindow) {
    let Ok(main_hwnd) = window.hwnd() else {
        return;
    };
    let app = window.app_handle().clone();
    let root_raw = main_hwnd.0 as isize;
    let _ = window.run_on_main_thread(move || unsafe {
        let _ = OleInitialize(None);
        let mut hwnds = vec![root_raw];
        windows_sys::Win32::UI::WindowsAndMessaging::EnumChildWindows(
            root_raw as windows_sys::Win32::Foundation::HWND,
            Some(collect_child_hwnds),
            (&mut hwnds as *mut Vec<isize>) as windows_sys::Win32::Foundation::LPARAM,
        );
        let drop_target: IDropTarget = UnifiedDropTarget {
            app,
            hwnd: root_raw,
            active: Mutex::new(None),
        }
        .into();

        for h in hwnds {
            let hwnd = windows::Win32::Foundation::HWND(h as *mut core::ffi::c_void);
            if RevokeDragDrop(hwnd) != Err(DRAGDROP_E_INVALIDHWND.into()) {
                let _ = RegisterDragDrop(hwnd, &drop_target);
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn install_unified_drop_target(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_dropfiles_payload_rejects_empty() {
        assert!(encode_dropfiles_payload(&[]).is_err());
        assert!(encode_dropfiles_payload(&["   ".to_string()]).is_err());
    }

    #[test]
    fn test_encode_dropfiles_payload_encodes_utf16_double_null() {
        let payload = encode_dropfiles_payload(&[r"C:\test\a.txt".to_string()]).unwrap();
        let header_size = std::mem::size_of::<DropFilesHeader>();
        assert_eq!(header_size, 20);
        assert!(payload.len() > header_size + 4);
        assert_eq!(&payload[payload.len() - 4..], &[0, 0, 0, 0]);
        assert_eq!(u32::from_le_bytes(payload[0..4].try_into().unwrap()), 20);
        assert_eq!(u32::from_le_bytes(payload[16..20].try_into().unwrap()), 1);
    }

    #[test]
    fn test_classify_web_payload_variants() {
        let img = classify_web_payload(
            Some(r#"<!--StartFragment--><img src="https://cdn.example.com/pic.jpg?w=400"><!--EndFragment-->"#),
            Some("https://example.com/page"),
            None,
        )
        .unwrap();
        assert_eq!(img.kind, "image");
        assert_eq!(img.value, "https://cdn.example.com/pic.jpg?w=400");

        let link = classify_web_payload(None, Some("https://github.com/tauri-apps/tauri"), None).unwrap();
        assert_eq!(link.kind, "link");

        let vid = classify_web_payload(None, Some("https://cdn.example.com/clip.mp4"), None).unwrap();
        assert_eq!(vid.kind, "video");

        let txt = classify_web_payload(None, None, Some("hello orbit")).unwrap();
        assert_eq!(txt.kind, "text");
    }
}
