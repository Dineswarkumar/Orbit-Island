import { invoke } from "@tauri-apps/api/core";
import { AppConfig, AppConfigSchema } from "../types/config";
import { MemoryReport } from "../types/telemetry";
import { MediaSessionSnapshot, MediaSourceInfo } from "../types/media";
import { ActivationOutcome, NotificationSnapshot, PrivacyState } from "../types/notifications";

const notificationIconCache = new Map<string, Promise<string | null>>();
import { ReminderItem } from "../types/reminders";
import { HardwareMetrics, MemoryCleanResult } from "../types/hardware";
import { ShelfItem } from "../types/shelf";

export interface LiveBackdropSnapshot {
  dataUrl: string;
  avgLuminance: number;
  hash: string;
}

export interface LanShareSession {
  url: string;
  qrSvg: string;
  fileCount: number;
  primaryName: string;
  expiresInSecs: number;
}

// Latest rendered compact pill width (logical px). Updated by the island UI; consumed by setIslandState.
let compactWidthHint: number | null = null;
export function setCompactWidthHint(width: number | null): void {
  compactWidthHint = width;
}

export const ipc = {
  getConfig: async (): Promise<AppConfig> => {
    const raw = await invoke<unknown>("get_config");
    return AppConfigSchema.parse(raw);
  },

  saveConfig: async (config: AppConfig): Promise<AppConfig> => {
    const validated = AppConfigSchema.parse(config);
    const raw = await invoke<unknown>("save_config", { config: validated });
    return AppConfigSchema.parse(raw);
  },

  openSettingsWindow: async (): Promise<void> => {
    return invoke<void>("open_settings_window");
  },

  closeSettingsWindow: async (): Promise<void> => {
    return invoke<void>("close_settings_window");
  },

  hideIslandWindow: async (): Promise<void> => {
    return invoke<void>("hide_island_window");
  },

  getMemoryMetrics: async (): Promise<MemoryReport> => {
    return invoke<MemoryReport>("get_memory_metrics");
  },

  setIslandState: async (
    state:
      | "autohide_line"
      | "compact"
      | "compact_alert"
      | "compact_dual"
      | "notification"
      | "notification_hover"
      | "expanded"
      | "drag_targets"
      | "suppressed",
    widthOverride?: number | null,
    heightOverride?: number | null
  ): Promise<void> => {
    // Compact-family states carry the live pill width so the native hit region hugs the capsule.
    const isCompactFamily =
      state === "compact" || state === "compact_alert" || state === "compact_dual";
    return invoke<void>("set_island_state", {
      state,
      width: widthOverride ?? (isCompactFamily ? compactWidthHint : null),
      height: heightOverride ?? null,
    });
  },

  updateIslandRegion: async (
    state:
      | "compact"
      | "compact_alert"
      | "compact_dual"
      | "notification"
      | "notification_hover"
      | "expanded",
    width?: number | null,
    height?: number | null
  ): Promise<void> => {
    return invoke<void>("update_island_region", {
      state,
      width: width ?? null,
      height: height ?? null,
    });
  },

  showContextMenu: async (): Promise<boolean> => {
    return invoke<boolean>("show_context_menu");
  },

  getMediaState: async (pinnedSource?: string | null): Promise<MediaSessionSnapshot | null> => {
    return invoke<MediaSessionSnapshot | null>("get_media_state", { pinnedSource: pinnedSource ?? null });
  },

  getMediaSources: async (pinnedSource?: string | null): Promise<MediaSourceInfo[]> => {
    return invoke<MediaSourceInfo[]>("get_media_sources", { pinnedSource: pinnedSource ?? null });
  },

  pinMediaSource: async (sourceId: string | null): Promise<MediaSessionSnapshot | null> => {
    return invoke<MediaSessionSnapshot | null>("pin_media_source", { sourceId: sourceId ?? null });
  },

  sendMediaCommand: async (command: string, pinnedSource?: string | null): Promise<MediaSessionSnapshot | null> => {
    return invoke<MediaSessionSnapshot | null>("media_send_command", { command, pinnedSource: pinnedSource ?? null });
  },

  seekMedia: async (positionSecs: number, pinnedSource?: string | null): Promise<MediaSessionSnapshot | null> => {
    return invoke<MediaSessionSnapshot | null>("media_seek", { positionSecs, pinnedSource: pinnedSource ?? null });
  },

  getNotificationState: async (): Promise<NotificationSnapshot> => {
    return invoke<NotificationSnapshot>("get_notification_state");
  },

  getNotificationIcon: async (key: string): Promise<string | null> => {
    const existing = notificationIconCache.get(key);
    if (existing) {
      return existing;
    }
    if (notificationIconCache.size >= 128) {
      const oldestKey = notificationIconCache.keys().next().value;
      if (oldestKey !== undefined) {
        notificationIconCache.delete(oldestKey);
      }
    }
    const pending = invoke<string | null>("get_notification_icon", { key }).catch(() => {
      notificationIconCache.delete(key);
      return null;
    });
    notificationIconCache.set(key, pending);
    return pending;
  },

  getNotificationAccessStatus: async (): Promise<string> => {
    return invoke<string>("get_notification_access_status");
  },

  requestNotificationAccess: async (): Promise<string> => {
    return invoke<string>("request_notification_access");
  },

  dismissNotification: async (id: number): Promise<void> => {
    return invoke<void>("dismiss_notification", { id });
  },

  dismissNotificationMessage: async (id: number): Promise<void> => {
    return invoke<void>("dismiss_notification_message", { id });
  },

  clearAllNotifications: async (): Promise<void> => {
    return invoke<void>("clear_all_notifications");
  },

  getPrivacyState: async (): Promise<PrivacyState> => {
    return invoke<PrivacyState>("get_privacy_state");
  },

  triggerPrivacyTest: async (): Promise<void> => {
    return invoke<void>("trigger_privacy_test");
  },

  // Reminders & Productivity Hub (SQLite persistence)
  getReminders: async (): Promise<ReminderItem[]> => {
    return invoke<ReminderItem[]>("get_reminders");
  },

  addReminder: async (
    title: string,
    dueTimestampMs: number,
    category = "task",
    source = "local"
  ): Promise<ReminderItem> => {
    return invoke<ReminderItem>("add_reminder", {
      title,
      dueTimestampMs,
      category,
      source,
    });
  },

  toggleReminder: async (id: string): Promise<boolean> => {
    return invoke<boolean>("toggle_reminder", { id });
  },

  deleteReminder: async (id: string): Promise<void> => {
    return invoke<void>("delete_reminder", { id });
  },

  pickAndImportCalendar: async (
    sourceTag: "academic" | "office" | "ics" | string = "ics"
  ): Promise<number> => {
    return invoke<number>("pick_and_import_calendar", { sourceTag });
  },

  clearImportedCalendar: async (
    sourceFilter?: string | null
  ): Promise<number> => {
    return invoke<number>("clear_imported_calendar", {
      sourceFilter: sourceFilter ?? null,
    });
  },

  // Hardware & System Monitor
  getHardwareMetrics: async (): Promise<HardwareMetrics> => {
    return invoke<HardwareMetrics>("get_hardware_metrics");
  },

  freeUpMemory: async (): Promise<MemoryCleanResult> => {
    return invoke<MemoryCleanResult>("free_up_memory");
  },

  // File Shelf (unbounded references, SQLite persistence)
  getShelfItems: async (): Promise<ShelfItem[]> => {
    return invoke<ShelfItem[]>("get_shelf_items");
  },

  addShelfItem: async (filePath: string): Promise<ShelfItem> => {
    return invoke<ShelfItem>("add_shelf_item", { filePath });
  },

  handleFileDrop: async (
    paths: string[],
    action: "shelf" | "open" | "open_with" | "reveal" | "print"
  ): Promise<Array<{ path: string; displayName: string; error: string | null; shelfItem: ShelfItem | null }>> => {
    return invoke("handle_file_drop", { paths, action });
  },

  shareFiles: async (paths: string[]): Promise<void> => {
    return invoke<void>("share_files", { paths });
  },

  startShelfFileDrag: async (path: string): Promise<void> => {
    return invoke<void>("start_shelf_file_drag", { path });
  },

  copyFilesToClipboard: async (paths: string[]): Promise<number> => {
    return invoke<number>("copy_files_to_clipboard", { paths });
  },

  sendFilesToOneDrive: async (paths: string[]): Promise<string> => {
    return invoke<string>("send_files_to_onedrive", { paths });
  },

  startLanShare: async (paths: string[]): Promise<LanShareSession> => {
    return invoke<LanShareSession>("start_lan_share", { paths });
  },

  stopLanShare: async (): Promise<void> => {
    return invoke<void>("stop_lan_share");
  },

  saveDroppedWebAsset: async (url: string, kind: "image" | "video"): Promise<ShelfItem> => {
    return invoke<ShelfItem>("save_dropped_web_asset", { url, kind });
  },

  removeShelfItem: async (id: string): Promise<void> => {
    return invoke<void>("remove_shelf_item", { id });
  },

  openShelfFile: async (id: string): Promise<void> => {
    return invoke<void>("open_shelf_file", { id });
  },

  showShelfFileInFolder: async (id: string): Promise<void> => {
    return invoke<void>("show_shelf_file_in_folder", { id });
  },

  pickShelfFile: async (): Promise<string | null> => {
    return invoke<string | null>("pick_shelf_file");
  },

  clearShelf: async (): Promise<void> => {
    return invoke<void>("clear_shelf");
  },

  openExternalUrl: async (url: string): Promise<void> => {
    return invoke<void>("open_external_url", { url });
  },

  clearLocalData: async (): Promise<void> => {
    return invoke<void>("clear_local_data");
  },

  activateAppSource: async (
    appId: string,
    appName: string,
    titleHint?: string | null,
    originHost?: string | null,
    sourceKind?: "native" | "web" | null
  ): Promise<boolean> => {
    return invoke<boolean>("activate_app_source", {
      appId,
      appName,
      titleHint: titleHint ?? null,
      originHost: originHost ?? null,
      sourceKind: sourceKind ?? null,
    });
  },

  activateNotification: async (id: number): Promise<ActivationOutcome> => {
    return invoke<ActivationOutcome>("activate_notification", { id });
  },

  revealDiagnosticLog: async (): Promise<string> => {
    return invoke<string>("reveal_diagnostic_log");
  },

  getLiveBackdrop: async (): Promise<LiveBackdropSnapshot | null> => {
    return invoke<LiveBackdropSnapshot | null>("get_live_backdrop");
  },

  getWeather: async (): Promise<{
    tempC: number;
    tempF: number;
    conditionCode: "clear" | "partly_cloudy" | "cloudy" | "rain" | "snow" | "storm";
    label: string;
  }> => {
    return invoke("get_weather");
  },
};
