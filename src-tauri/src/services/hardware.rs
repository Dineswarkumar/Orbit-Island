use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HardwareMetrics {
    pub cpu_usage: f32, // 0.0 to 100.0%
    pub cpu_cores: u32,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    pub ram_percentage: f32,
    pub disk_free_bytes: u64,
    pub disk_total_bytes: u64,
    pub disk_percentage: f32,
    pub battery_percentage: Option<u8>,
    pub battery_charging: Option<bool>,
    pub ac_power_connected: Option<bool>,
    pub wifi_connected: bool,
    pub bluetooth_enabled: bool,
    pub hotspot_active: bool,
    pub network_upload_speed_bps: u64,
    pub network_download_speed_bps: u64,
    pub gpu_name: String,
    pub gpu_usage: Option<f32>, // None when unsupported; never fabricated
    pub screen_recording_active: bool,
    pub active_download_count: u32,
    pub last_completed_download: Option<String>,
    pub battery_saver_active: bool,
    pub os_transparency_enabled: bool,
    pub airplane_mode_active: bool,
    pub location_active: bool,
}

impl Default for HardwareMetrics {
    fn default() -> Self {
        Self {
            cpu_usage: 0.0,
            cpu_cores: 1,
            ram_used_bytes: 0,
            ram_total_bytes: 0,
            ram_percentage: 0.0,
            disk_free_bytes: 0,
            disk_total_bytes: 0,
            disk_percentage: 0.0,
            battery_percentage: None,
            battery_charging: None,
            ac_power_connected: None,
            wifi_connected: false,
            bluetooth_enabled: false,
            hotspot_active: false,
            network_upload_speed_bps: 0,
            network_download_speed_bps: 0,
            gpu_name: "Graphics".to_string(),
            gpu_usage: Some(0.0),
            screen_recording_active: false,
            active_download_count: 0,
            last_completed_download: None,
            battery_saver_active: false,
            os_transparency_enabled: true,
            airplane_mode_active: false,
            location_active: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCleanResult {
    pub freed_bytes: u64,
    pub freed_mb: f32,
    pub ram_used_bytes: u64,
    pub ram_percentage: f32,
    pub trimmed_processes: u32,
}

pub struct HardwareManager {
    is_running: Arc<AtomicBool>,
    last_metrics: Arc<Mutex<HardwareMetrics>>,
}

impl HardwareManager {
    pub fn new() -> Self {
        Self {
            is_running: Arc::new(AtomicBool::new(false)),
            // Keep startup free of synchronous hardware queries. The monitor fills in live
            // values after launch; defaults are shown only during its first sampling interval.
            last_metrics: Arc::new(Mutex::new(HardwareMetrics::default())),
        }
    }

    pub fn get_metrics(&self) -> HardwareMetrics {
        self.last_metrics.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    pub fn free_up_memory(&self) -> MemoryCleanResult {
        let (before_used, _, _) = get_ram_metrics();
        let (trimmed_processes, reclaimed_ws_bytes) = clean_working_sets_detailed();
        std::thread::sleep(Duration::from_millis(220));
        let (ram_used_bytes, _, ram_percentage) = get_ram_metrics();
        let system_freed = system_memory_freed(before_used, ram_used_bytes);
        let freed_bytes = system_freed.max(reclaimed_ws_bytes);
        let mut metrics = self.last_metrics.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        metrics.ram_used_bytes = ram_used_bytes;
        metrics.ram_percentage = ram_percentage;

        MemoryCleanResult {
            freed_bytes,
            freed_mb: round_one_decimal(freed_bytes as f32 / (1024.0 * 1024.0)),
            ram_used_bytes,
            ram_percentage,
            trimmed_processes,
        }
    }

    pub fn start(&self, app: AppHandle) {
        if self.is_running.swap(true, Ordering::SeqCst) {
            return;
        }

        let is_running = self.is_running.clone();
        let last_metrics = self.last_metrics.clone();

        crate::spawn_supervised_loop("orbit-hardware", move || {
            #[cfg(target_os = "windows")]
            unsafe {
                windows_sys::Win32::System::Com::CoInitializeEx(
                    std::ptr::null_mut(),
                    windows_sys::Win32::System::Com::COINIT_MULTITHREADED as u32,
                );
            }

            let mut prev_cpu = get_cpu_times();
            let mut prev_net = get_network_octets();
            let mut prev_time = Instant::now();
            let mut gpu_tracker = PdhGpuTracker::new();
            let mut downloads_tracker = DownloadsTracker::new();
            let cpu_cores = get_cpu_cores();
            let gpu_name = get_gpu_name();

            let mut tick: u64 = 0;
            let mut cached_bt: Option<bool> = None;
            let mut cached_airplane = false;
            let mut cached_location = false;
            let mut cached_downloads: (u32, Option<String>) = (0, None);
            let mut cached_transparency = true;

            while is_running.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(1000));

                let now = Instant::now();
                let elapsed_secs = now.duration_since(prev_time).as_secs_f64().max(0.1);
                prev_time = now;

                let (cur_in, cur_out) = get_network_octets();
                let net_delta_in = cur_in.saturating_sub(prev_net.0);
                let net_delta_out = cur_out.saturating_sub(prev_net.1);
                prev_net = (cur_in, cur_out);

                let download_bps = (net_delta_in as f64 / elapsed_secs) as u64;
                let upload_bps = (net_delta_out as f64 / elapsed_secs) as u64;

                let cur_cpu = get_cpu_times();
                let cpu_usage = calculate_cpu_usage(prev_cpu, cur_cpu);
                prev_cpu = cur_cpu;

                let (ram_used, ram_total, ram_pct) = get_ram_metrics();
                let (disk_free, disk_total, disk_pct) = get_disk_metrics();
                let (battery_pct, ac_power_connected, battery_charging) = get_power_status();
                let (wifi_connected, if_bluetooth, hotspot_active) = get_connectivity_status();
                let gpu_usage = gpu_tracker.sample();
                let screen_recording_active = is_screen_recording_active();

                if tick % 2 == 0 {
                    cached_bt = query_bluetooth_radio_on();
                    cached_airplane = is_airplane_mode_active();
                    cached_location = is_location_active();
                    cached_downloads = downloads_tracker.sample();
                    cached_transparency = is_os_transparency_enabled();
                } else if cached_downloads.1.is_some() {
                    cached_downloads.1 = None;
                }
                tick = tick.wrapping_add(1);

                let bluetooth_enabled = cached_bt.unwrap_or(if_bluetooth);
                let (active_download_count, last_completed_download) = cached_downloads.clone();

                let metrics = HardwareMetrics {
                    cpu_usage,
                    cpu_cores,
                    ram_used_bytes: ram_used,
                    ram_total_bytes: ram_total,
                    ram_percentage: ram_pct,
                    disk_free_bytes: disk_free,
                    disk_total_bytes: disk_total,
                    disk_percentage: disk_pct,
                    battery_percentage: battery_pct,
                    battery_charging,
                    ac_power_connected,
                    wifi_connected,
                    bluetooth_enabled,
                    hotspot_active,
                    network_upload_speed_bps: upload_bps,
                    network_download_speed_bps: download_bps,
                    gpu_name: gpu_name.clone(),
                    gpu_usage,
                    screen_recording_active,
                    active_download_count,
                    last_completed_download,
                    battery_saver_active: is_battery_saver_active(),
                    os_transparency_enabled: cached_transparency,
                    airplane_mode_active: cached_airplane,
                    location_active: cached_location,
                };

                let changed = {
                    let mut guard = last_metrics
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if *guard != metrics {
                        *guard = metrics.clone();
                        true
                    } else {
                        false
                    }
                };

                if changed {
                    let _ = app.emit("hardware-metrics-changed", &metrics);
                }
            }

            #[cfg(target_os = "windows")]
            unsafe {
                windows_sys::Win32::System::Com::CoUninitialize();
            }
        });
    }
}

pub fn collect_metrics_once(
    _prev_cpu: Option<(u64, u64, u64)>,
    _prev_net: Option<(u64, u64)>,
) -> HardwareMetrics {
    let cpu_cores = get_cpu_cores();
    let (ram_used, ram_total, ram_pct) = get_ram_metrics();
    let (disk_free, disk_total, disk_pct) = get_disk_metrics();
    let (battery_pct, ac_power_connected, battery_charging) = get_power_status();
    let (wifi_connected, if_bluetooth, hotspot_active) = get_connectivity_status();
    let bluetooth_enabled = query_bluetooth_radio_on().unwrap_or(if_bluetooth);
    let gpu_name = get_gpu_name();

    HardwareMetrics {
        cpu_usage: 0.0,
        cpu_cores,
        ram_used_bytes: ram_used,
        ram_total_bytes: ram_total,
        ram_percentage: ram_pct,
        disk_free_bytes: disk_free,
        disk_total_bytes: disk_total,
        disk_percentage: disk_pct,
        battery_percentage: battery_pct,
        battery_charging,
        ac_power_connected,
        wifi_connected,
        bluetooth_enabled,
        hotspot_active,
        network_upload_speed_bps: 0,
        network_download_speed_bps: 0,
        gpu_name,
        gpu_usage: Some(0.0),
        screen_recording_active: is_screen_recording_active(),
        active_download_count: 0,
        last_completed_download: None,
        battery_saver_active: is_battery_saver_active(),
        os_transparency_enabled: is_os_transparency_enabled(),
        airplane_mode_active: is_airplane_mode_active(),
        location_active: is_location_active(),
    }
}

#[cfg(target_os = "windows")]
fn get_cpu_times() -> Option<(u64, u64, u64)> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetSystemTimes;
    let mut idle = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
    let mut kernel = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
    let mut user = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
    if unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } != 0 {
        let to_u64 = |ft: FILETIME| ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
        Some((to_u64(idle), to_u64(kernel), to_u64(user)))
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
fn get_cpu_times() -> Option<(u64, u64, u64)> {
    None
}

fn round_one_decimal(val: f32) -> f32 {
    (val * 10.0).round() / 10.0
}

fn system_memory_freed(before_used: u64, after_used: u64) -> u64 {
    before_used.saturating_sub(after_used)
}

#[cfg(target_os = "windows")]
fn trim_process_in_session_detailed(pid: u32, current_session: u32) -> Option<u64> {
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Memory::SetProcessWorkingSetSizeEx;
    use windows_sys::Win32::System::ProcessStatus::{
        K32EmptyWorkingSet, K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    };

    if pid <= 4 {
        return None;
    }

    unsafe {
        let mut process_session = 0u32;
        if ProcessIdToSessionId(pid, &mut process_session) == FALSE
            || process_session != current_session
        {
            return None;
        }

        // Request PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA first (works on far more
        // user-session processes on Windows 10/11 than PROCESS_QUERY_INFORMATION), falling back
        // to PROCESS_SET_QUOTA alone if query rights are denied.
        let mut can_query = true;
        let mut handle = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA,
            FALSE,
            pid,
        );
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            can_query = false;
            handle = OpenProcess(PROCESS_SET_QUOTA, FALSE, pid);
        }
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return None;
        }

        let query_ws = |h| -> u64 {
            let mut pmc: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
            pmc.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            if K32GetProcessMemoryInfo(h, &mut pmc, pmc.cb) != 0 {
                pmc.WorkingSetSize as u64
            } else {
                0
            }
        };

        let before_ws = if can_query { query_ws(handle) } else { 0 };
        let empty_ok = K32EmptyWorkingSet(handle) != 0;
        let quota_ok = SetProcessWorkingSetSizeEx(handle, usize::MAX, usize::MAX, 0) != 0;
        let trimmed = empty_ok || quota_ok;
        let after_ws = if trimmed && can_query { query_ws(handle) } else { 0 };

        CloseHandle(handle);

        if trimmed {
            Some(before_ws.saturating_sub(after_ws))
        } else {
            None
        }
    }
}

#[cfg(all(target_os = "windows", test))]
fn trim_process_in_session(pid: u32, current_session: u32) -> bool {
    trim_process_in_session_detailed(pid, current_session).is_some()
}

#[cfg(target_os = "windows")]
fn clean_working_sets_detailed() -> (u32, u64) {
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;

    let mut trimmed_count = 0u32;
    let mut reclaimed_bytes = 0u64;
    let current_pid = unsafe { GetCurrentProcessId() };
    let mut current_session = 0u32;

    unsafe {
        if ProcessIdToSessionId(current_pid, &mut current_session) == FALSE {
            return (0, 0);
        }

        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return (0, 0);
        }

        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != FALSE {
            loop {
                // Limit trimming to apps in ORBIT's sign-in session, not Windows services.
                if let Some(reclaimed) =
                    trim_process_in_session_detailed(entry.th32ProcessID, current_session)
                {
                    trimmed_count += 1;
                    reclaimed_bytes = reclaimed_bytes.saturating_add(reclaimed);
                }

                if Process32NextW(snapshot, &mut entry) == FALSE {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }

    (trimmed_count, reclaimed_bytes)
}

#[cfg(not(target_os = "windows"))]
fn clean_working_sets_detailed() -> (u32, u64) {
    (0, 0)
}

/// Trims working sets for ORBIT's main process and all descendant `msedgewebview2.exe`
/// processes without touching unrelated applications on the desktop.
#[cfg(target_os = "windows")]
pub fn trim_own_process_tree() -> u32 {
    use std::collections::HashSet;
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Memory::SetProcessWorkingSetSizeEx;
    use windows_sys::Win32::System::ProcessStatus::K32EmptyWorkingSet;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, OpenProcess, PROCESS_SET_QUOTA,
    };

    let mut trimmed = 0u32;
    let current_pid = unsafe { GetCurrentProcessId() };

    unsafe {
        let cur_handle = GetCurrentProcess();
        let empty_ok = K32EmptyWorkingSet(cur_handle) != 0;
        let quota_ok = SetProcessWorkingSetSizeEx(cur_handle, usize::MAX, usize::MAX, 0) != 0;
        if empty_ok || quota_ok {
            trimmed += 1;
        }

        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return trimmed;
        }

        let mut entries: Vec<(u32, u32, String)> = Vec::new();
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != FALSE {
            loop {
                let name_end = entry
                    .szExeFile
                    .iter()
                    .position(|&unit| unit == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..name_end]);
                entries.push((entry.th32ProcessID, entry.th32ParentProcessID, name));
                if Process32NextW(snapshot, &mut entry) == FALSE {
                    break;
                }
            }
        }
        CloseHandle(snapshot);

        // Breadth-first traversal of ORBIT's process tree
        let mut seen = HashSet::from([current_pid]);
        let mut queue = vec![current_pid];
        let mut targets = Vec::new();
        while let Some(parent_pid) = queue.pop() {
            for (pid, ppid, name) in &entries {
                if *ppid == parent_pid && seen.insert(*pid) {
                    queue.push(*pid);
                    if name.eq_ignore_ascii_case("msedgewebview2.exe") {
                        targets.push(*pid);
                    }
                }
            }
        }

        for pid in targets {
            let handle = OpenProcess(PROCESS_SET_QUOTA, FALSE, pid);
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                let empty_ok = K32EmptyWorkingSet(handle) != 0;
                let quota_ok = SetProcessWorkingSetSizeEx(handle, usize::MAX, usize::MAX, 0) != 0;
                if empty_ok || quota_ok {
                    trimmed += 1;
                }
                CloseHandle(handle);
            }
        }
    }

    trimmed
}

#[cfg(not(target_os = "windows"))]
pub fn trim_own_process_tree() -> u32 {
    0
}

fn calculate_cpu_usage(prev: Option<(u64, u64, u64)>, cur: Option<(u64, u64, u64)>) -> f32 {
    if let (Some((p_idle, p_kern, p_user)), Some((c_idle, c_kern, c_user))) = (prev, cur) {
        let idle_diff = c_idle.saturating_sub(p_idle);
        let kern_diff = c_kern.saturating_sub(p_kern);
        let user_diff = c_user.saturating_sub(p_user);
        let total_diff = kern_diff + user_diff;

        if total_diff > 0 {
            let busy_diff = total_diff.saturating_sub(idle_diff);
            let pct = (busy_diff as f64 / total_diff as f64 * 100.0) as f32;
            round_one_decimal(pct.clamp(0.0, 100.0))
        } else {
            0.0
        }
    } else {
        0.0
    }
}

#[cfg(target_os = "windows")]
fn get_cpu_cores() -> u32 {
    use windows_sys::Win32::System::SystemInformation::{GetSystemInfo, SYSTEM_INFO};
    let mut info = unsafe { std::mem::zeroed::<SYSTEM_INFO>() };
    unsafe { GetSystemInfo(&mut info) };
    info.dwNumberOfProcessors.max(1)
}

#[cfg(not(target_os = "windows"))]
fn get_cpu_cores() -> u32 {
    1
}

#[cfg(target_os = "windows")]
fn get_ram_metrics() -> (u64, u64, f32) {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut stat = unsafe { std::mem::zeroed::<MEMORYSTATUSEX>() };
    stat.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    if unsafe { GlobalMemoryStatusEx(&mut stat) } != 0 {
        let total = stat.ullTotalPhys;
        let free = stat.ullAvailPhys;
        let used = total.saturating_sub(free);
        let pct = if total > 0 { round_one_decimal((used as f64 / total as f64 * 100.0) as f32) } else { 0.0 };
        (used, total, pct)
    } else {
        (0, 0, 0.0)
    }
}

#[cfg(not(target_os = "windows"))]
fn get_ram_metrics() -> (u64, u64, f32) {
    (0, 0, 0.0)
}

#[cfg(target_os = "windows")]
fn get_disk_metrics() -> (u64, u64, f32) {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let drive: Vec<u16> = "C:\\".encode_utf16().chain(std::iter::once(0)).collect();
    let mut free_bytes_avail = 0u64;
    let mut total_bytes = 0u64;
    let mut total_free = 0u64;
    if unsafe {
        GetDiskFreeSpaceExW(
            drive.as_ptr(),
            &mut free_bytes_avail,
            &mut total_bytes,
            &mut total_free,
        )
    } != 0 {
        let used = total_bytes.saturating_sub(total_free);
        let pct = if total_bytes > 0 { round_one_decimal((used as f64 / total_bytes as f64 * 100.0) as f32) } else { 0.0 };
        (total_free, total_bytes, pct)
    } else {
        (0, 0, 0.0)
    }
}

#[cfg(not(target_os = "windows"))]
fn get_disk_metrics() -> (u64, u64, f32) {
    (0, 0, 0.0)
}

#[cfg(target_os = "windows")]
fn get_power_status() -> (Option<u8>, Option<bool>, Option<bool>) {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut status = unsafe { std::mem::zeroed::<SYSTEM_POWER_STATUS>() };
    if unsafe { GetSystemPowerStatus(&mut status) } != 0 {
        let pct = if status.BatteryLifePercent <= 100 {
            Some(status.BatteryLifePercent)
        } else {
            None // Desktop or no battery detected
        };
        let ac_power_connected = match status.ACLineStatus {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        };
        let battery_charging = if pct.is_some() && status.BatteryFlag != 255 {
            Some(status.BatteryFlag & 8 != 0)
        } else {
            None
        };
        (pct, ac_power_connected, battery_charging)
    } else {
        (None, None, None)
    }
}

#[cfg(not(target_os = "windows"))]
fn get_power_status() -> (Option<u8>, Option<bool>, Option<bool>) {
    (None, None, None)
}

#[cfg(target_os = "windows")]
fn is_battery_saver_active() -> bool {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut status = unsafe { std::mem::zeroed::<SYSTEM_POWER_STATUS>() };
    if unsafe { GetSystemPowerStatus(&mut status) } != 0 {
        status.SystemStatusFlag == 1
    } else {
        false
    }
}

#[cfg(not(target_os = "windows"))]
fn is_battery_saver_active() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn is_os_transparency_enabled() -> bool {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_READ,
    };
    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let val_name: Vec<u16> = "EnableTransparency"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    let mut hkey = std::ptr::null_mut();
    if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) } == 0 {
        let mut val: u32 = 1;
        let mut val_len = std::mem::size_of::<u32>() as u32;
        let mut val_type = 0u32;
        let query_res = unsafe {
            RegQueryValueExW(
                hkey,
                val_name.as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                &mut val as *mut u32 as *mut u8,
                &mut val_len,
            )
        };
        unsafe { RegCloseKey(hkey) };
        if query_res == 0 {
            return val != 0;
        }
    }
    true
}

#[cfg(not(target_os = "windows"))]
fn is_os_transparency_enabled() -> bool {
    true
}

#[cfg(target_os = "windows")]
fn get_network_octets() -> (u64, u64) {
    use windows_sys::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_TABLE2};
    let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
    if unsafe { GetIfTable2(&mut table) } == 0 && !table.is_null() {
        let num_entries = unsafe { (*table).NumEntries };
        let mut in_octets = 0u64;
        let mut out_octets = 0u64;
        for i in 0..num_entries {
            let row = unsafe { (*table).Table.as_ptr().add(i as usize) };
            unsafe {
                in_octets += (*row).InOctets;
                out_octets += (*row).OutOctets;
            }
        }
        unsafe { FreeMibTable(table as *const std::ffi::c_void) };
        (in_octets, out_octets)
    } else {
        (0, 0)
    }
}

#[cfg(not(target_os = "windows"))]
fn get_network_octets() -> (u64, u64) {
    (0, 0)
}

#[cfg(target_os = "windows")]
fn query_bluetooth_radio_on() -> Option<bool> {
    use windows::Devices::Radios::{Radio, RadioKind, RadioState};

    let radios = Radio::GetRadiosAsync().ok()?.join().ok()?;
    let count = radios.Size().ok()?;
    let mut saw_bluetooth_radio = false;
    for i in 0..count {
        if let Ok(radio) = radios.GetAt(i)
            && radio.Kind() == Ok(RadioKind::Bluetooth)
        {
            saw_bluetooth_radio = true;
            if radio.State() == Ok(RadioState::On) {
                return Some(true);
            }
        }
    }
    if saw_bluetooth_radio {
        Some(false)
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
fn query_bluetooth_radio_on() -> Option<bool> {
    None
}

#[cfg(target_os = "windows")]
fn is_airplane_mode_active() -> bool {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_LOCAL_MACHINE, KEY_READ,
    };

    let subkey: Vec<u16> = "SYSTEM\\CurrentControlSet\\Control\\RadioManagement\\SystemRadioState"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let empty_val: [u16; 1] = [0];
    let mut hkey = std::ptr::null_mut();
    if unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey.as_ptr(), 0, KEY_READ, &mut hkey) } == 0 {
        let mut val: u32 = 0;
        let mut val_len = std::mem::size_of::<u32>() as u32;
        let mut val_type = 0u32;
        let query_res = unsafe {
            RegQueryValueExW(
                hkey,
                empty_val.as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                &mut val as *mut u32 as *mut u8,
                &mut val_len,
            )
        };
        unsafe { RegCloseKey(hkey) };
        if query_res == 0 {
            return val == 1;
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
fn is_airplane_mode_active() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn is_location_active() -> bool {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ,
    };

    unsafe fn key_has_active_usage(hkey: HKEY) -> bool {
        unsafe {
            let start_name: Vec<u16> = "LastUsedTimeStart\0".encode_utf16().collect();
            let stop_name: Vec<u16> = "LastUsedTimeStop\0".encode_utf16().collect();

            let mut start_val = 0u64;
            let mut len = std::mem::size_of::<u64>() as u32;
            let mut ty = 0u32;
            if RegQueryValueExW(
                hkey,
                start_name.as_ptr(),
                std::ptr::null_mut(),
                &mut ty,
                &mut start_val as *mut u64 as *mut u8,
                &mut len,
            ) != 0
                || start_val == 0
            {
                return false;
            }

            let mut stop_val = 0u64;
            let mut stop_len = std::mem::size_of::<u64>() as u32;
            let mut stop_ty = 0u32;
            let stop_res = RegQueryValueExW(
                hkey,
                stop_name.as_ptr(),
                std::ptr::null_mut(),
                &mut stop_ty,
                &mut stop_val as *mut u64 as *mut u8,
                &mut stop_len,
            );
            stop_res != 0 || stop_val == 0
        }
    }

    unsafe fn scan_consent_subkey(subkey_path: &str) -> bool {
        unsafe {
            let wide: Vec<u16> = subkey_path.encode_utf16().chain(std::iter::once(0)).collect();
            let mut root_hkey: HKEY = std::ptr::null_mut();
            if RegOpenKeyExW(HKEY_CURRENT_USER, wide.as_ptr(), 0, KEY_READ, &mut root_hkey) != 0 {
                return false;
            }

            let mut index = 0u32;
            let mut found = false;
            loop {
                let mut name_buf = [0u16; 256];
                let mut name_len = name_buf.len() as u32;
                let res = RegEnumKeyExW(
                    root_hkey,
                    index,
                    name_buf.as_mut_ptr(),
                    &mut name_len,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                );
                if res != 0 {
                    break;
                }
                index += 1;

                let sub_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
                if sub_name.eq_ignore_ascii_case("NonPackaged") {
                    continue;
                }
                let child_wide: Vec<u16> = sub_name.encode_utf16().chain(std::iter::once(0)).collect();
                let mut child_hkey: HKEY = std::ptr::null_mut();
                if RegOpenKeyExW(root_hkey, child_wide.as_ptr(), 0, KEY_READ, &mut child_hkey) == 0 {
                    let active = key_has_active_usage(child_hkey);
                    RegCloseKey(child_hkey);
                    if active {
                        found = true;
                        break;
                    }
                }
            }
            RegCloseKey(root_hkey);
            found
        }
    }

    unsafe {
        scan_consent_subkey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location")
            || scan_consent_subkey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location\\NonPackaged")
    }
}

#[cfg(not(target_os = "windows"))]
fn is_location_active() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn get_connectivity_status() -> (bool, bool, bool) {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetIfTable, MIB_IFROW, MIB_IFTABLE};

    let mut wifi_connected = false;
    let mut bluetooth_enabled = false;
    let mut hotspot_active = false;

    let mut size = 0u32;
    unsafe {
        let _ = GetIfTable(std::ptr::null_mut(), &mut size, 0);
        if size > 0 {
            let mut buffer = vec![0u8; size as usize];
            let p_table = buffer.as_mut_ptr() as *mut MIB_IFTABLE;
            if GetIfTable(p_table, &mut size, 0) == 0 && !p_table.is_null() {
                let num_entries = (*p_table).dwNumEntries;
                for i in 0..num_entries {
                    let row: &MIB_IFROW = &*(*p_table).table.as_ptr().add(i as usize);
                    let desc_len = (row.dwDescrLen as usize).min(row.bDescr.len());
                    let desc = String::from_utf8_lossy(&row.bDescr[..desc_len]).to_lowercase();

                    if row.dwType == 71 {
                        let is_virtual_hotspot = desc.contains("wi-fi direct virtual adapter")
                            || desc.contains("hosted network")
                            || desc.contains("local area connection*");
                        if is_virtual_hotspot {
                            if row.dwOperStatus == 4 || row.dwOperStatus == 5 {
                                hotspot_active = true;
                            }
                        } else if row.dwOperStatus == 5 {
                            wifi_connected = true;
                        }
                    }

                    if desc.contains("bluetooth") && (row.dwOperStatus == 4 || row.dwOperStatus == 5) {
                        bluetooth_enabled = true;
                    }
                }
            }
        }
    }

    (wifi_connected, bluetooth_enabled, hotspot_active)
}

#[cfg(not(target_os = "windows"))]
fn get_connectivity_status() -> (bool, bool, bool) {
    (false, false, false)
}

#[cfg(target_os = "windows")]
fn get_gpu_name() -> String {
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_LOCAL_MACHINE, KEY_READ};
    // Primary display adapter key in Windows registry
    let subkey: Vec<u16> = "SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let val_name: Vec<u16> = "DriverDesc".encode_utf16().chain(std::iter::once(0)).collect();

    let mut hkey = std::ptr::null_mut();
    if unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey.as_ptr(), 0, KEY_READ, &mut hkey) } == 0 {
        let mut buf = [0u8; 512];
        let mut buf_len = 512u32;
        let mut val_type = 0u32;
        let query_res = unsafe {
            RegQueryValueExW(
                hkey,
                val_name.as_ptr(),
                std::ptr::null_mut(),
                &mut val_type,
                buf.as_mut_ptr(),
                &mut buf_len,
            )
        };
        unsafe { RegCloseKey(hkey) };

        if query_res == 0 && buf_len > 1 {
            let u16_slice: &[u16] = unsafe {
                std::slice::from_raw_parts(buf.as_ptr() as *const u16, (buf_len / 2) as usize)
            };
            let mut name = String::from_utf16_lossy(u16_slice);
            if let Some(nul) = name.find('\0') {
                name.truncate(nul);
            }
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "Integrated Graphics".to_string()
}

#[cfg(not(target_os = "windows"))]
fn get_gpu_name() -> String {
    "Unavailable".to_string()
}

#[cfg(target_os = "windows")]
struct PdhGpuTracker {
    query: isize,
    counter: isize,
}

#[cfg(target_os = "windows")]
#[repr(C)]
#[derive(Copy, Clone)]
struct PdhFmtCounterValue {
    c_status: u32,
    padding: u32,
    double_value: f64,
}

#[cfg(target_os = "windows")]
#[repr(C)]
#[derive(Copy, Clone)]
struct PdhFmtCounterValueItemW {
    sz_name: *mut u16,
    fmt_value: PdhFmtCounterValue,
}

#[cfg(target_os = "windows")]
#[link(name = "pdh")]
unsafe extern "system" {
    fn PdhOpenQueryW(sz_data_source: *const u16, dw_user_data: usize, ph_query: *mut isize) -> u32;
    fn PdhAddEnglishCounterW(
        h_query: isize,
        sz_full_counter_path: *const u16,
        dw_user_data: usize,
        ph_counter: *mut isize,
    ) -> u32;
    fn PdhCollectQueryData(h_query: isize) -> u32;
    fn PdhGetFormattedCounterArrayW(
        h_counter: isize,
        dw_format: u32,
        lpdw_buffer_size: *mut u32,
        lpdw_item_count: *mut u32,
        item_buffer: *mut PdhFmtCounterValueItemW,
    ) -> u32;
    fn PdhCloseQuery(h_query: isize) -> u32;
}

#[cfg(target_os = "windows")]
impl PdhGpuTracker {
    fn new() -> Self {
        let mut query: isize = 0;
        let mut counter: isize = 0;
        unsafe {
            if PdhOpenQueryW(std::ptr::null(), 0, &mut query) == 0 && query != 0 {
                let path: Vec<u16> = "\\GPU Engine(*engtype_3D)\\Utilization Percentage\0"
                    .encode_utf16()
                    .collect();
                if PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) == 0 {
                    let _ = PdhCollectQueryData(query);
                }
            }
        }
        Self { query, counter }
    }

    fn sample(&mut self) -> Option<f32> {
        if self.query == 0 || self.counter == 0 {
            return Some(0.0);
        }
        unsafe {
            if PdhCollectQueryData(self.query) != 0 {
                return Some(0.0);
            }
            const PDH_FMT_DOUBLE: u32 = 0x0000_0200;
            const PDH_MORE_DATA: u32 = 0x8000_07D2;

            let mut buf_size: u32 = 0;
            let mut item_count: u32 = 0;
            let status = PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut buf_size,
                &mut item_count,
                std::ptr::null_mut(),
            );
            if status != PDH_MORE_DATA || buf_size == 0 {
                return Some(0.0);
            }

            let mut raw_buf = vec![0u8; buf_size as usize];
            let items_ptr = raw_buf.as_mut_ptr() as *mut PdhFmtCounterValueItemW;
            let status2 = PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut buf_size,
                &mut item_count,
                items_ptr,
            );
            if status2 != 0 || item_count == 0 {
                return Some(0.0);
            }

            let slice = std::slice::from_raw_parts(items_ptr, item_count as usize);
            let mut total = 0.0f64;
            for item in slice {
                if item.fmt_value.c_status == 0 && item.fmt_value.double_value.is_finite() {
                    total += item.fmt_value.double_value;
                }
            }
            Some(round_one_decimal((total as f32).clamp(0.0, 100.0)))
        }
    }
}

#[cfg(target_os = "windows")]
impl Drop for PdhGpuTracker {
    fn drop(&mut self) {
        if self.query != 0 {
            unsafe {
                let _ = PdhCloseQuery(self.query);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
struct PdhGpuTracker;

#[cfg(not(target_os = "windows"))]
impl PdhGpuTracker {
    fn new() -> Self {
        Self
    }
    fn sample(&mut self) -> Option<f32> {
        None
    }
}

#[cfg(target_os = "windows")]
fn is_screen_recording_active() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    const RECORDERS: &[&str] = &[
        "bcastdvr.exe",
        "captureservice.exe",
        "obs64.exe",
        "obs32.exe",
        "bdcam.exe",
        "action.exe",
        "camtasia.exe",
        "screenrec.exe",
        "loom.exe",
    ];

    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return false;
        }

        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut active = false;

        if Process32FirstW(snapshot, &mut entry) != FALSE {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let exe_name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
                if RECORDERS.iter().any(|&rec| exe_name == rec) {
                    active = true;
                    break;
                }
                if Process32NextW(snapshot, &mut entry) == FALSE {
                    break;
                }
            }
        }

        CloseHandle(snapshot);
        active
    }
}

#[cfg(not(target_os = "windows"))]
fn is_screen_recording_active() -> bool {
    false
}

struct DownloadsTracker {
    downloads_dir: Option<std::path::PathBuf>,
    prev_temp_files: std::collections::HashSet<String>,
    prev_regular_files: std::collections::HashSet<String>,
    initialized: bool,
}

impl DownloadsTracker {
    fn new() -> Self {
        let downloads_dir = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(|p| std::path::PathBuf::from(p).join("Downloads"));
        Self {
            downloads_dir,
            prev_temp_files: std::collections::HashSet::new(),
            prev_regular_files: std::collections::HashSet::new(),
            initialized: false,
        }
    }

    fn sample(&mut self) -> (u32, Option<String>) {
        let Some(dir) = self.downloads_dir.clone() else {
            return (0, None);
        };
        self.sample_dir(&dir)
    }

    fn sample_dir(&mut self, dir: &std::path::Path) -> (u32, Option<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return (0, None);
        };

        let mut cur_temp = std::collections::HashSet::new();
        let mut cur_regular = std::collections::HashSet::new();

        for entry in entries.flatten() {
            let file_name = entry.file_name().to_string_lossy().to_string();
            let lower = file_name.to_lowercase();
            if lower.ends_with(".crdownload")
                || lower.ends_with(".part")
                || lower.ends_with(".opdownload")
                || lower.ends_with(".download")
            {
                cur_temp.insert(file_name);
            } else if !lower.ends_with(".tmp") && !lower.starts_with('.') {
                cur_regular.insert(file_name);
            }
        }

        let active_count = cur_temp.len() as u32;
        let mut completed: Option<String> = None;

        if self.initialized {
            // If an in-progress download file disappeared and a new regular file appeared
            let temp_finished = self.prev_temp_files.iter().any(|t| !cur_temp.contains(t));
            if temp_finished {
                if let Some(new_file) = cur_regular
                    .iter()
                    .find(|f| !self.prev_regular_files.contains(*f))
                {
                    completed = Some(new_file.clone());
                } else if let Some(finished_temp) =
                    self.prev_temp_files.iter().find(|t| !cur_temp.contains(*t))
                {
                    // Fallback: strip the temporary extension
                    let stripped = finished_temp
                        .trim_end_matches(".crdownload")
                        .trim_end_matches(".part")
                        .trim_end_matches(".opdownload")
                        .trim_end_matches(".download")
                        .to_string();
                    if !stripped.is_empty() {
                        completed = Some(stripped);
                    }
                }
            }
        }

        self.prev_temp_files = cur_temp;
        self.prev_regular_files = cur_regular;
        self.initialized = true;

        (active_count, completed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metrics_collection_produces_realistic_hardware_values() {
        let metrics = collect_metrics_once(None, None);
        assert!(metrics.cpu_cores >= 1, "CPU cores must be >= 1");
        assert!(metrics.ram_total_bytes > 0, "Total RAM must be > 0 bytes");
        assert!(metrics.ram_percentage >= 0.0 && metrics.ram_percentage <= 100.0, "RAM pct must be 0-100");
        assert!(metrics.disk_total_bytes > 0, "Total Disk must be > 0 bytes");
        assert!(!metrics.gpu_name.is_empty(), "GPU name must be populated");
        assert!(metrics.gpu_usage.is_some(), "GPU usage must be populated on Windows");
    }

    #[test]
    fn cpu_usage_calculation_bounds() {
        assert_eq!(calculate_cpu_usage(None, None), 0.0);
        let prev = Some((100, 200, 300));
        let cur = Some((150, 300, 450));
        let usage = calculate_cpu_usage(prev, cur);
        assert!(usage >= 0.0 && usage <= 100.0);
    }

    #[test]
    fn system_memory_delta_never_reports_more_freed_than_observed() {
        assert_eq!(system_memory_freed(800, 500), 300);
        assert_eq!(system_memory_freed(500, 800), 0);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn working_set_trim_can_target_only_the_current_session_process() {
        use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
        use windows_sys::Win32::System::Threading::GetCurrentProcessId;

        let current_pid = unsafe { GetCurrentProcessId() };
        let mut current_session = 0u32;
        assert_ne!(unsafe { ProcessIdToSessionId(current_pid, &mut current_session) }, 0);
        assert!(!trim_process_in_session(4, current_session));
        assert!(trim_process_in_session(current_pid, current_session));
    }

    #[test]
    fn downloads_tracker_detects_in_progress_and_completed_downloads() {
        let temp_dir = std::env::temp_dir().join(format!("orbit-dl-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        let mut tracker = DownloadsTracker {
            downloads_dir: Some(temp_dir.clone()),
            prev_temp_files: std::collections::HashSet::new(),
            prev_regular_files: std::collections::HashSet::new(),
            initialized: false,
        };

        // Tick 1: initial empty dir
        let (active1, done1) = tracker.sample_dir(&temp_dir);
        assert_eq!(active1, 0);
        assert_eq!(done1, None);

        // Tick 2: browser starts downloading report.pdf.crdownload
        let part_path = temp_dir.join("report.pdf.crdownload");
        std::fs::write(&part_path, b"partial").unwrap();
        let (active2, done2) = tracker.sample_dir(&temp_dir);
        assert_eq!(active2, 1);
        assert_eq!(done2, None);

        // Tick 3: browser renames report.pdf.crdownload -> report.pdf
        let final_path = temp_dir.join("report.pdf");
        std::fs::rename(&part_path, &final_path).unwrap();
        let (active3, done3) = tracker.sample_dir(&temp_dir);
        assert_eq!(active3, 0);
        assert_eq!(done3, Some("report.pdf".to_string()));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
