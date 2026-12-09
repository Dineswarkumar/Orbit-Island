import React, { useEffect, useState, useRef, useMemo } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ipc, LanShareSession, setCompactWidthHint } from "../core/ipc/client";
import { useConfigStore } from "../core/stores/useConfigStore";
import { AppConfig, normalizeGlassPreset } from "../core/types/config";
import { getThemeMeta } from "../core/theme";
import { MediaSessionSnapshot, AudioSpectrumState } from "../core/types/media";
import {
  NotificationItem,
  NotificationSnapshot,
  PrivacyState,
} from "../core/types/notifications";
import { ReminderItem } from "../core/types/reminders";
import { HardwareMetrics } from "../core/types/hardware";
import { ShelfItem } from "../core/types/shelf";
import { CompactCapsule, SystemUtilityAlert, WeatherGlance } from "./island/CompactCapsule";
import { OnboardingOverlay } from "./island/OnboardingOverlay";
import { HomeSection } from "./island/HomeSection";
import { CalendarSection } from "./island/CalendarSection";
import { HardwareSection } from "./island/HardwareSection";
import { MultiTaskSection } from "./island/MultiTaskSection";
import { GlassLayers, GlassTone, nextGlassTone } from "./island/GlassLayers";
import { FileDropAction, FileDropTray } from "./island/FileDropTray";
import { resolveCompactRightSlot } from "../core/utils/compactSlot";

const formatSeconds = (totalSecs: number) => {
  if (isNaN(totalSecs) || totalSecs < 0) return "0:00";
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = Math.floor(totalSecs % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
};

const formatNetworkSpeed = (bps: number): string => {
  const mbps = (bps * 8) / 1_000_000;
  if (mbps >= 0.1) return `${mbps.toFixed(1)} Mbps`;
  if (bps < 1024) return `0.0 Mbps`;
  return `${(bps / 1024).toFixed(0)} KB/s`;
};

export function estimateCompactWidth({
  config,
  weatherInfo,
  timeDisplay,
  isMediaActive,
  hasMediaSession,
  timerRemainingSecs,
  utilityAlert,
  callDurationSecs,
  hardwareMetrics,
  hasPrivacyLight,
  hasBothPrivacyLights = false,
}: {
  config: AppConfig;
  weatherInfo: WeatherGlance | null;
  timeDisplay: { timeStr: string; ampm: string };
  isMediaActive: boolean;
  hasMediaSession: boolean;
  timerRemainingSecs: number;
  utilityAlert: SystemUtilityAlert | null;
  callDurationSecs: number | null;
  hardwareMetrics: HardwareMetrics | null;
  hasPrivacyLight: boolean;
  hasBothPrivacyLights?: boolean;
}): number {
  const isRec = Boolean(hardwareMetrics?.screenRecordingActive);
  const privacyWidth = hasBothPrivacyLights ? 36 : hasPrivacyLight ? 18 : 0;
  const indicatorExtra = privacyWidth + (isRec ? 14 : 0);

  if (utilityAlert) {
    if (utilityAlert.kind === "timer_done") return 316;
    const textLen = Math.max(utilityAlert.label.length, utilityAlert.detail.length);
    return Math.min(235, Math.max(158, Math.round(92 + textLen * 7.2 + indicatorExtra)));
  }

  const isDual = timerRemainingSecs > 0 && isMediaActive && hasMediaSession;
  if (isDual) {
    return 242 + indicatorExtra;
  }

  if (timerRemainingSecs > 0) {
    return 132 + indicatorExtra;
  }

  // Active call: show duration on right slot → wider pill
  if (callDurationSecs !== null && callDurationSecs >= 0) {
    return 148 + indicatorExtra;
  }

  if (isMediaActive && hasMediaSession) {
    return (timeDisplay.ampm ? 186 : 172) + indicatorExtra;
  }

  const isDownloading =
    config.networkActivityMode !== "off" &&
    (hardwareMetrics?.networkDownloadSpeedBps ?? 0) >= 250 * 1024;
  const isUploading =
    config.networkActivityMode !== "off" &&
    (hardwareMetrics?.networkUploadSpeedBps ?? 0) >= 150 * 1024;

  if (isDownloading && isUploading) {
    return hasPrivacyLight ? 178 + (hasBothPrivacyLights ? 18 : 0) : 164;
  }

  // Base clock width: 12h clock with AM/PM ~ 70px, 24h clock ~ 56px (for 16px compact clock)
  let contentWidth = timeDisplay.ampm ? 70 : 56;

  // Add right slot
  if (isDownloading || isUploading) {
    contentWidth += 54;
  } else {
    const effectiveMode = resolveCompactRightSlot(config, Boolean(weatherInfo));

    switch (effectiveMode) {
      case "weather":
        if (
          (config.showWeather ||
            config.compactRightSlot === "weather" ||
            config.compactRightSlot === "smart") &&
          weatherInfo
        ) {
          contentWidth += 38;
        }
        break;
      case "orbit_logo":
      case "windows_logo":
      case "apple_logo":
      case "linux_logo":
      case "custom_image":
        contentWidth += 24;
        break;
      case "custom_text": {
        const textLen = Math.min(5, (config.customRightText?.trim().length) || 4);
        contentWidth += textLen * 7.5 + 8;
        break;
      }
      default:
        break;
    }
  }

  let totalPadding = 26; // 13px left + 13px right
  if (hardwareMetrics?.screenRecordingActive) {
    totalPadding += 16;
  }
  if (hasPrivacyLight) {
    totalPadding += hasBothPrivacyLights ? 38 : 20;
  }

  return Math.max(82, Math.min(240, Math.round(contentWidth + totalPadding)));
}

export const IslandApp: React.FC = () => {
  const { config, loadConfig } = useConfigStore();

  const islandRef = useRef<HTMLDivElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [dropTrayOpen, setDropTrayOpen] = useState(false);
  const [dropTarget, setDropTarget] = useState<FileDropAction>("shelf");
  const [dropCount, setDropCount] = useState(0);
  const [dropMessage, setDropMessage] = useState<string | null>(null);
  const [dropError, setDropError] = useState(false);
  const [dropBusy, setDropBusy] = useState(false);
  const [webDropSummary, setWebDropSummary] = useState<string | null>(null);
  const [lanShareSession, setLanShareSession] = useState<LanShareSession | null>(null);
  const lanShareSessionRef = useRef<LanShareSession | null>(null);
  lanShareSessionRef.current = lanShareSession;
  const dropTargetRef = useRef<FileDropAction>("shelf");
  const dropTrayOpenRef = useRef(false);
  const dropCountRef = useRef(0);
  const dropBusyRef = useRef(false);
  const lastShareLaunchAtRef = useRef(0);
  const dropScrollRef = useRef<HTMLDivElement>(null);
  const dragScaleRef = useRef(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
  const dragPathsRef = useRef<string[]>([]);
  const dragFrameRef = useRef<number | null>(null);
  const pendingDragPositionRef = useRef<{ x: number; y: number } | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const [measuredCompactWidth, setMeasuredCompactWidth] = useState<number | null>(null);
  const [activeSection, setActiveSection] = useState(0);
  const sectionNavDirRef = useRef<1 | -1>(1);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [liveBackdropUrl, setLiveBackdropUrl] = useState<string | null>(null);
  const lastBackdropHashRef = useRef<string | null>(null);
  const [glassTone, setGlassTone] = useState<GlassTone>("dark");

  // Notification and Privacy state
  const [notificationSnapshot, setNotificationSnapshot] =
    useState<NotificationSnapshot | null>(null);
  const [privacyState, setPrivacyState] = useState<PrivacyState | null>(null);
  const [transientNotif, setTransientNotif] = useState<NotificationItem | null>(
    null
  );
  const [isNotifHovered, setIsNotifHovered] = useState(false);
  const [measuredNotifHeight, setMeasuredNotifHeight] = useState<number | null>(null);
  const [measuredExpandedHeight, setMeasuredExpandedHeight] = useState<number | null>(null);
  const [measuredShelfHeight, setMeasuredShelfHeight] = useState<number | null>(null);
  const [showHomeNotifications, setShowHomeNotifications] = useState(false);
  const [showFileShelf, setShowFileShelf] = useState(false);
  const [showTimerOverlay, setShowTimerOverlay] = useState(false);
  const [homeSubView, setHomeSubView] = useState<"auto" | "media" | "call" | "clock">("auto");
  const [selectedNotifId, setSelectedNotifId] = useState<number | null>(null);
  const [isNotifEntering, setIsNotifEntering] = useState(false);
  const notifEntranceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const notifQueueRef = useRef<NotificationItem[]>([]);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notificationRemainingMsRef = useRef(0);
  const notificationDeadlineMsRef = useRef<number | null>(null);
  const seenNotifIdsRef = useRef<Set<number>>(new Set());

  // Media session state
  const [mediaSession, setMediaSession] = useState<MediaSessionSnapshot | null>(
    null
  );
  const mediaClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [audioSpectrum, setAudioSpectrum] = useState<AudioSpectrumState | null>(
    null
  );
  const lastSpectrumRenderMsRef = useRef(0);
  const [pinnedSource, setPinnedSource] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dragPos, setDragPos] = useState(0);
  const isDraggingRef = useRef(false);
  const dragPosRef = useRef(0);
  const [pendingSeekPos, setPendingSeekPos] = useState<number | null>(null);
  const pendingSeekPosRef = useRef<number | null>(null);
  const seekTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isMediaCommandPending, setIsMediaCommandPending] = useState(false);
  const isMediaCommandPendingRef = useRef(false);
  const [, setLocalTick] = useState(0);
  const lastServerPosRef = useRef(0);
  const lastServerTsRef = useRef(0);

  // Reminders & Calendar state
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [calendarMonth, setCalendarMonth] = useState<Date>(new Date());
  const [selectedCalendarDate, setSelectedCalendarDate] = useState<Date>(
    new Date()
  );
  const [newReminderTitle, setNewReminderTitle] = useState("");
  const [newReminderCategory] = useState("task");
  const notifiedReminderIdsRef = useRef<Set<string>>(new Set());

  const todayNextEvent = useMemo(() => {
    const todayStr = currentTime.toDateString();
    const todayEvents = reminders.filter(
      (r) => !r.isCompleted && new Date(r.dueTimestampMs).toDateString() === todayStr
    );
    if (todayEvents.length === 0) return null;
    todayEvents.sort((a, b) => a.dueTimestampMs - b.dueTimestampMs);
    return todayEvents[0];
  }, [reminders, currentTime]);

  // Hardware monitor state
  const [hardwareMetrics, setHardwareMetrics] =
    useState<HardwareMetrics | null>(null);

  // Call duration tracking (Sub-Phase 9.3)
  const callStartMsRef = useRef<number | null>(null);
  const [callDurationSecs, setCallDurationSecs] = useState<number | null>(null);
  const prevCallActivityRef = useRef<boolean | null>(null);
  const pointerInsideRef = useRef(false);
  const privacyTestUntilRef = useRef(0);
  const [isAutoHidden, setIsAutoHidden] = useState(false);
  const isAutoHiddenRef = useRef(false);
  isAutoHiddenRef.current = isAutoHidden;
  const autoHideShowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoHideRetractTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoHideExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nativeStateRef = useRef<
    "autohide_line" | "compact" | "compact_dual" | "notification" | "notification_hover" | "expanded" | "drag_targets" | "suppressed"
  >("compact");

  // 2-second compact utility alert state
  const [utilityAlert, setUtilityAlert] = useState<SystemUtilityAlert | null>(null);
  const utilityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevUtilityRef = useRef<{
    acPowerConnected: boolean | null;
    batteryPercentage: number | null;
    batterySaverActive: boolean;
    wifiConnected: boolean;
    bluetoothEnabled: boolean;
    hotspotActive: boolean;
    airplaneModeActive: boolean;
    locationActive: boolean;
  } | null>(null);
  const prevDownloadRef = useRef<string | null>(null);
  const utilityAlertQueueRef = useRef<SystemUtilityAlert[]>([]);
  const dismissUtilityAlertRef = useRef<() => void>(() => {});

  const playTimerCompleteChime = () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [587.33, 880.0]; // D5 -> A5 pleasant bell fifth
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.16);
        gain.gain.setValueAtTime(0.001, now + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.16 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.16 + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.16);
        osc.stop(now + idx * 0.16 + 0.6);
      });
      window.setTimeout(() => {
        if (ctx.state !== "closed") void ctx.close().catch(() => {});
      }, 1000);
    } catch {
      // Ignore audio errors
    }
  };

  const utilityAlertRef = useRef<SystemUtilityAlert | null>(null);
  utilityAlertRef.current = utilityAlert;

  const displayUtilityAlert = (alert: SystemUtilityAlert) => {
    const isTimerDone = alert.kind === "timer_done";
    utilityAlertRef.current = alert;
    setUtilityAlert(alert);
    if (isTimerDone) playTimerCompleteChime();
    if (!isExpandedRef.current && !transientNotifRef.current) {
      const stateForAlert = isTimerDone ? "notification" : "compact_alert";
      nativeStateRef.current = isTimerDone ? "notification" : "compact";
      ipc.setIslandState(stateForAlert).catch(() => {});
    } else if (isTimerDone && isExpandedRef.current) {
      ipc.setIslandState("expanded").catch(() => {});
    }
    if (utilityTimerRef.current) clearTimeout(utilityTimerRef.current);
    utilityTimerRef.current = setTimeout(
      () => dismissUtilityAlertRef.current(),
      isTimerDone ? 6000 : 2000
    );
  };

  const dismissUtilityAlert = () => {
    if (utilityTimerRef.current) {
      clearTimeout(utilityTimerRef.current);
      utilityTimerRef.current = null;
    }
    const nextAlert = utilityAlertQueueRef.current.shift();
    if (nextAlert) {
      displayUtilityAlert(nextAlert);
      return;
    }
    utilityAlertRef.current = null;
    setUtilityAlert(null);
    if (!isExpandedRef.current && !transientNotifRef.current) {
      setTimeout(() => {
        if (!isExpandedRef.current && !transientNotifRef.current && !utilityAlertRef.current) {
          const targetState = isDualCompactRef.current ? "compact_dual" : "compact";
          nativeStateRef.current = targetState;
          ipc.setIslandState(targetState).catch(() => {});
        }
      }, 280);
    }
  };
  dismissUtilityAlertRef.current = dismissUtilityAlert;

  const triggerUtilityAlert = (alert: SystemUtilityAlert) => {
    const isTimerDone = alert.kind === "timer_done";
    if (!isTimerDone && isFullscreenSuppressedRef.current) return;
    const current = utilityAlertRef.current;
    if (alert.kind === "timer_done" && current && current.kind !== "timer_done") {
      utilityAlertQueueRef.current.unshift(current);
      displayUtilityAlert(alert);
    } else if (current) {
      utilityAlertQueueRef.current.push(alert);
    } else {
      displayUtilityAlert(alert);
    }
  };
  const triggerUtilityAlertRef = useRef(triggerUtilityAlert);
  triggerUtilityAlertRef.current = triggerUtilityAlert;

  // Media active calculation
  const isMediaActive = Boolean(
    mediaSession &&
      (mediaSession.playback_status === "playing" ||
        (mediaSession.playback_status === "paused" &&
          mediaSession.track.title.trim().length > 0))
  );

  const isMediaBackdropActive = config.mediaBackgroundMode === "cover" && (
    (isExpanded &&
      activeSection === 0 &&
      isMediaActive &&
      Boolean(mediaSession) &&
      !showTimerOverlay &&
      homeSubView !== "clock" &&
      !showHomeNotifications &&
      homeSubView !== "call") ||
    (!isExpanded && !transientNotif && !utilityAlert && isMediaActive && Boolean(mediaSession))
  );

  // Weather state (stale-while-revalidate cache + instant fallback so right slot never flickers blank)
  const [weatherInfo, setWeatherInfo] = useState<WeatherGlance | null>(() => {
    try {
      const cached = localStorage.getItem("orbit_weather_cache");
      if (cached) {
        const parsed = JSON.parse(cached);
        const cacheIsFresh = typeof parsed.timestamp === "number" && Date.now() - parsed.timestamp <= 10 * 60 * 1000;
        if (cacheIsFresh && parsed.data && typeof parsed.data.tempC === "number") {
          return parsed.data;
        }
      }
    } catch {}
    return null;
  });

  const shouldFetchWeather =
    config.onlineWeatherEnabled && (
      config.showWeather ||
      config.compactRightSlot === "weather" ||
      config.compactRightSlot === "smart"
    );

  useEffect(() => {
    if (!shouldFetchWeather) {
      setWeatherInfo(null);
      return;
    }

    let isMounted = true;
    let activeController: AbortController | null = null;

    const fetchWeather = async () => {
      if (activeController) {
        activeController.abort();
      }
      const controller = new AbortController();
      activeController = controller;
      const timeoutId = setTimeout(() => controller.abort(), 6500);

      try {
        const glance = await ipc.getWeather();
        if (isMounted && glance) {
          setWeatherInfo(glance);
          localStorage.setItem(
            "orbit_weather_cache",
            JSON.stringify({ data: glance, timestamp: Date.now() })
          );
        }
      } catch {
        // Keep existing cached/fallback weatherInfo so right slot never disappears
      } finally {
        clearTimeout(timeoutId);
      }
    };

    fetchWeather();
    const interval = setInterval(fetchWeather, 1800000);

    return () => {
      isMounted = false;
      if (activeController) {
        activeController.abort();
      }
      clearInterval(interval);
    };
  }, [shouldFetchWeather]);

  // Enhanced Timer state (persisted in localStorage per PRD Section 5.3)
  const [timerDeadlineMs, setTimerDeadlineMs] = useState<number | null>(() => {
    try {
      const saved = localStorage.getItem("orbit_timer_state");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.deadlineMs && parsed.deadlineMs > Date.now()) {
          return parsed.deadlineMs;
        }
      }
    } catch {}
    return null;
  });
  const [timerPausedRemainingSecs, setTimerPausedRemainingSecs] = useState<number | null>(() => {
    try {
      const saved = localStorage.getItem("orbit_timer_state");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed.pausedRemainingSecs === "number" && parsed.pausedRemainingSecs > 0) {
          return parsed.pausedRemainingSecs;
        }
      }
    } catch {}
    return null;
  });
  const [timerTotalSecs, setTimerTotalSecs] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("orbit_timer_state");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.totalSecs) return parsed.totalSecs;
      }
    } catch {}
    return 0;
  });
  const [timerLabel, setTimerLabel] = useState<string>(() => {
    try {
      const saved = localStorage.getItem("orbit_timer_state");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.label) return parsed.label;
      }
    } catch {}
    return "Focus";
  });

  const isTimerPaused = timerPausedRemainingSecs !== null && timerPausedRemainingSecs > 0;
  const timerRemainingSecs = isTimerPaused
    ? (timerPausedRemainingSecs || 0)
    : timerDeadlineMs
    ? Math.max(0, Math.ceil((timerDeadlineMs - currentTime.getTime()) / 1000))
    : 0;

  const startTimer = (durationSecs: number, label = timerLabel) => {
    const deadline = Date.now() + durationSecs * 1000;
    setTimerDeadlineMs(deadline);
    setTimerTotalSecs(durationSecs);
    setTimerPausedRemainingSecs(null);
    setTimerLabel(label);
    localStorage.setItem(
      "orbit_timer_state",
      JSON.stringify({ deadlineMs: deadline, totalSecs: durationSecs, label })
    );
  };

  const pauseTimer = () => {
    if (timerDeadlineMs && !isTimerPaused) {
      const rem = Math.max(0, Math.ceil((timerDeadlineMs - Date.now()) / 1000));
      setTimerPausedRemainingSecs(rem);
      setTimerDeadlineMs(null);
      localStorage.setItem(
        "orbit_timer_state",
        JSON.stringify({ pausedRemainingSecs: rem, totalSecs: timerTotalSecs, label: timerLabel })
      );
    }
  };

  const resumeTimer = () => {
    if (timerPausedRemainingSecs && timerPausedRemainingSecs > 0) {
      const deadline = Date.now() + timerPausedRemainingSecs * 1000;
      setTimerDeadlineMs(deadline);
      setTimerPausedRemainingSecs(null);
      localStorage.setItem(
        "orbit_timer_state",
        JSON.stringify({ deadlineMs: deadline, totalSecs: timerTotalSecs, label: timerLabel })
      );
    }
  };

  const togglePauseTimer = () => {
    if (isTimerPaused) {
      resumeTimer();
    } else if (timerDeadlineMs) {
      pauseTimer();
    }
  };

  const resetTimer = () => {
    if (timerTotalSecs > 0) {
      startTimer(timerTotalSecs, timerLabel);
    }
  };

  const stopTimer = () => {
    setTimerDeadlineMs(null);
    setTimerPausedRemainingSecs(null);
    setTimerTotalSecs(0);
    localStorage.removeItem("orbit_timer_state");
  };

  // Timer completion notification
  useEffect(() => {
    if (timerDeadlineMs !== null && currentTime.getTime() >= timerDeadlineMs) {
      stopTimer();
      triggerUtilityAlertRef.current({
        kind: "timer_done",
        label: `${timerLabel} Timer`,
        detail: "Time's Up!",
        color: "#f59e0b",
      });
    }
  }, [currentTime, timerDeadlineMs, timerLabel]);

  // Upcoming Event / Exam / Meeting countdown alert (within 15 minutes)
  useEffect(() => {
    const now = Date.now();
    const alertWindowMs = 15 * 60 * 1000;
    for (const r of reminders) {
      if (r.isCompleted) continue;
      const timeDiff = r.dueTimestampMs - now;
      if (timeDiff > 0 && timeDiff <= alertWindowMs && !notifiedReminderIdsRef.current.has(r.id)) {
        notifiedReminderIdsRef.current.add(r.id);
        const minsLeft = Math.max(1, Math.round(timeDiff / 60000));
        const cat = (r.category || "event").toLowerCase();
        let catColor = "#38bdf8";
        let catLabel = "Upcoming Event";
        if (cat === "exam" || cat === "deadline") {
          catColor = "#fb7185";
          catLabel = cat === "exam" ? "Exam Starting Soon" : "Deadline Approaching";
        } else if (cat === "meeting") {
          catColor = "#fbbf24";
          catLabel = "Meeting Starting Soon";
        } else if (cat === "class") {
          catColor = "#38bdf8";
          catLabel = "Class Starting Soon";
        } else if (cat === "holiday") {
          catColor = "#34d399";
          catLabel = "Holiday Today";
        }
        triggerUtilityAlertRef.current({
          kind: "event_due",
          label: `${catLabel} (${minsLeft}m)`,
          detail: r.title,
          color: catColor,
        });
        break;
      }
    }
  }, [reminders, currentTime]);

  // Dual compact mode (Simultaneous Timer + Media)
  const isDualCompact =
    !isExpanded && !transientNotif && !utilityAlert && timerRemainingSecs > 0 && isMediaActive;

  const isDualCompactRef = useRef(false);
  isDualCompactRef.current = isDualCompact;

  // Single source of truth for the compact pill width: drives both the CSS width and the
  // native hit region, so the visible capsule and the clickable area can never disagree.
  const compactPillWidth =
    measuredCompactWidth !== null
      ? isDualCompact
        ? Math.max(measuredCompactWidth, 242)
        : measuredCompactWidth
      : isDualCompact
      ? 256
      : estimateCompactWidth({
          config,
          weatherInfo,
          timeDisplay: {
            timeStr: "",
            ampm: config.timeFormat === "12h" ? "PM" : "",
          },
          isMediaActive,
          hasMediaSession: Boolean(mediaSession),
          timerRemainingSecs,
          utilityAlert,
          callDurationSecs,
          hardwareMetrics,
          hasPrivacyLight: Boolean(
            privacyState?.cameraActive || privacyState?.microphoneActive
          ),
          hasBothPrivacyLights: Boolean(
            privacyState?.cameraActive && privacyState?.microphoneActive
          ),
        });

  // Keep the native region glued to the pill. Grow immediately (so the growing capsule is never
  // clipped); shrink after the CSS width transition so the shrinking capsule isn't cut mid-animation.
  const lastRegionWidthRef = useRef(0);
  useEffect(() => {
    if (isAutoHidden) return;
    setCompactWidthHint(compactPillWidth);
    if (dropTrayOpen || dropTrayOpenRef.current || dropBusyRef.current) return;
    const ns = nativeStateRef.current;
    if (ns !== "compact" && ns !== "compact_dual") return;
    if (isExpanded || transientNotif || utilityAlert?.kind === "timer_done") return;

    const apply = () => {
      lastRegionWidthRef.current = compactPillWidth;
      ipc.updateIslandRegion(ns, compactPillWidth, null).catch(() => {});
    };
    if (compactPillWidth >= lastRegionWidthRef.current) {
      apply();
      return;
    }
    const t = setTimeout(apply, 340);
    return () => clearTimeout(t);
  }, [compactPillWidth, isExpanded, transientNotif, utilityAlert?.kind, isAutoHidden]);

  // Keep native hit region synchronized when notification hover, expanded notifications, or shelf grow responsively
  useEffect(() => {
    if (isAutoHidden || dropTrayOpen) return;
    if (isExpanded && activeSection === 0 && showFileShelf) {
      const targetH = measuredShelfHeight ? measuredShelfHeight + 12 : 268;
      ipc.updateIslandRegion("expanded", 428, targetH).catch(() => {});
      return;
    }
    if (isExpanded && showHomeNotifications && activeSection === 0) {
      const targetH = measuredExpandedHeight ? measuredExpandedHeight + 12 : 212;
      ipc.updateIslandRegion("expanded", 428, targetH).catch(() => {});
      return;
    }
    if (isExpanded) {
      ipc.updateIslandRegion("expanded", 428, 198).catch(() => {});
      return;
    }
    if (!isExpanded && transientNotif && config.notificationsEnabled) {
      if (isNotifHovered) {
        const targetH = measuredNotifHeight ? measuredNotifHeight + 28 : 164;
        ipc.updateIslandRegion("notification_hover", 426, targetH).catch(() => {});
      } else {
        ipc.updateIslandRegion("notification", 352, 78).catch(() => {});
      }
    }
  }, [
    isAutoHidden,
    dropTrayOpen,
    isExpanded,
    showFileShelf,
    measuredShelfHeight,
    showHomeNotifications,
    activeSection,
    measuredExpandedHeight,
    transientNotif,
    isNotifHovered,
    measuredNotifHeight,
    config.notificationsEnabled,
  ]);

  const [isPinnedExpanded, setIsPinnedExpanded] = useState(false);
  const isPinnedExpandedRef = useRef(false);
  isPinnedExpandedRef.current = isPinnedExpanded;

  const [albumAccentColor, setAlbumAccentColor] = useState<string | null>(null);

  const [systemIsLight, setSystemIsLight] = useState(() => {
    if (typeof window !== "undefined" && window.matchMedia) {
      return window.matchMedia("(prefers-color-scheme: light)").matches;
    }
    return false;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const handler = (e: MediaQueryListEvent) => setSystemIsLight(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  // Adaptive Album Art Accent Extraction (Sub-Phase 6.1)
  useEffect(() => {
    if (!config.adaptiveAlbumAccent || !mediaSession?.track.thumbnail_base64) {
      setAlbumAccentColor(null);
      return;
    }

    let isMounted = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!isMounted) return;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 16;
        canvas.height = 16;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 16, 16);
        const imgData = ctx.getImageData(0, 0, 16, 16).data;

        let maxSat = 0;
        let bestR = 56,
          bestG = 189,
          bestB = 248;
        let rSum = 0,
          gSum = 0,
          bSum = 0,
          count = 0;

        for (let i = 0; i < imgData.length; i += 4) {
          const r = imgData[i];
          const g = imgData[i + 1];
          const b = imgData[i + 2];
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const lum = (max + min) / 2;
          if (lum > 25 && lum < 235) {
            const delta = max - min;
            const sat = delta / (1 - Math.abs((2 * lum) / 255 - 1));
            if (sat > maxSat) {
              maxSat = sat;
              bestR = r;
              bestG = g;
              bestB = b;
            }
            rSum += r;
            gSum += g;
            bSum += b;
            count++;
          }
        }

        if (maxSat > 0.15) {
          setAlbumAccentColor(`rgb(${bestR}, ${bestG}, ${bestB})`);
        } else if (count > 0) {
          setAlbumAccentColor(
            `rgb(${Math.round(rSum / count)}, ${Math.round(gSum / count)}, ${Math.round(bSum / count)})`
          );
        } else {
          setAlbumAccentColor(null);
        }
      } catch {
        setAlbumAccentColor(null);
      }
    };
    img.onerror = () => {
      if (isMounted) setAlbumAccentColor(null);
    };
    img.src = mediaSession.track.thumbnail_base64;

    return () => {
      isMounted = false;
    };
  }, [config.adaptiveAlbumAccent, mediaSession?.track.thumbnail_base64]);

  // Meeting Auto-Suppression (Sub-Phase 9.3)
  const isMeetingSuppressed = Boolean(
    config.autoHideInMeetings &&
      privacyState?.cameraActive &&
      privacyState?.microphoneActive &&
      !config.showPrivacyIndicators &&
      !isExpanded &&
      !transientNotif &&
      timerRemainingSecs <= 0 &&
      !utilityAlert &&
      !pointerInsideRef.current
  );

  useEffect(() => {
    if (isMeetingSuppressed) {
      if (nativeStateRef.current !== "suppressed") {
        nativeStateRef.current = "suppressed";
        ipc.setIslandState("suppressed").catch(() => {});
      }
    } else if (nativeStateRef.current === "suppressed") {
      const targetState = isDualCompactRef.current ? "compact_dual" : "compact";
      nativeStateRef.current = targetState;
      ipc.setIslandState(targetState).catch(() => {});
    }
  }, [isMeetingSuppressed]);

  // Call duration counter (Sub-Phase 9.3)
  useEffect(() => {
    const isCallActive = Boolean(
      privacyState && (privacyState.microphoneActive || privacyState.cameraActive)
    );
    if (isCallActive) {
      if (callStartMsRef.current === null) {
        callStartMsRef.current = Date.now();
      }
      setCallDurationSecs(
        Math.max(1, Math.floor((Date.now() - callStartMsRef.current) / 1000))
      );
      const timer = setInterval(() => {
        if (callStartMsRef.current !== null) {
          setCallDurationSecs(
            Math.max(1, Math.floor((Date.now() - callStartMsRef.current) / 1000))
          );
        }
      }, 1000);
      return () => clearInterval(timer);
    } else {
      callStartMsRef.current = null;
      setCallDurationSecs(null);
    }
  }, [privacyState?.microphoneActive, privacyState?.cameraActive]);

  // Fix 1: Only change native state when already in compact mode, NEVER while collapsing from expanded!
  useEffect(() => {
    if (dropTrayOpen || dropTrayOpenRef.current || dropBusyRef.current) return;
    if (
      !isExpanded &&
      !transientNotif &&
      !utilityAlert &&
      !isMeetingSuppressed &&
      (nativeStateRef.current === "compact" || nativeStateRef.current === "compact_dual")
    ) {
      const targetState = isDualCompact ? "compact_dual" : "compact";
      if (nativeStateRef.current !== targetState) {
        nativeStateRef.current = targetState;
        ipc.setIslandState(targetState).catch(() => {});
      }
    }
  }, [isDualCompact, isExpanded, transientNotif, utilityAlert, isMeetingSuppressed, dropTrayOpen]);

  // File Shelf state
  const [shelfItems, setShelfItems] = useState<ShelfItem[]>([]);

  useEffect(() => {
    let isMounted = true;
    let unlistenScale: (() => void) | undefined;
    const win = getCurrentWindow();
    win
      .scaleFactor()
      .then((scale) => {
        if (isMounted && Number.isFinite(scale) && scale > 0) dragScaleRef.current = scale;
      })
      .catch(() => {});
    win
      .onScaleChanged(({ payload }) => {
        if (isMounted) {
          dragScaleRef.current = payload.scaleFactor || window.devicePixelRatio || 1;
        }
      })
      .then((unlisten) => {
        if (isMounted) unlistenScale = unlisten;
        else unlisten();
      })
      .catch(() => {});

    return () => {
      isMounted = false;
      if (unlistenScale) unlistenScale();
    };
  }, []);

  useEffect(() => {
    if (!config.dragDropEnabled) {
      dropTrayOpenRef.current = false;
      setDropTrayOpen(false);
      if (nativeStateRef.current === "drag_targets") {
        nativeStateRef.current = "compact";
        ipc.setIslandState("compact").catch(() => {});
      }
      return;
    }

    let active = true;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    const openTray = (paths: string[], summary: string | null = null) => {
      dragPathsRef.current = paths;
      setWebDropSummary(summary);
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (collapseGraceTimerRef.current) {
        clearTimeout(collapseGraceTimerRef.current);
        collapseGraceTimerRef.current = null;
      }
      if (watchdogTimerRef.current) {
        clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
      if (autoExpandTimerRef.current) {
        clearTimeout(autoExpandTimerRef.current);
        autoExpandTimerRef.current = null;
      }
      if (notifHoverGraceTimerRef.current) {
        clearTimeout(notifHoverGraceTimerRef.current);
        notifHoverGraceTimerRef.current = null;
      }
      dropBusyRef.current = false;
      setDropBusy(false);
      dropCountRef.current = paths.length;
      setDropCount(paths.length);
      dropTargetRef.current = "shelf";
      setDropTarget("shelf");
      setDropMessage(null);
      setDropError(false);
      setLanShareSession(null);
      ipc.stopLanShare().catch(() => {});
      dropTrayOpenRef.current = true;
      setDropTrayOpen(true);
      setShowFileShelf(false);
      setIsExpanded(false);
      setIsClosing(false);
      pointerInsideRef.current = true;
      nativeStateRef.current = "drag_targets";
      ipc.setIslandState("drag_targets").catch((error) => console.error("Could not open file drop tray:", error));
    };

    const closeTrayDelayed = (delayMs: number) => {
      closeTimer = setTimeout(() => {
        if (!active) return;
        dropTrayOpenRef.current = false;
        setDropTrayOpen(false);
        setWebDropSummary(null);
        setLanShareSession(null);
        ipc.stopLanShare().catch(() => {});
        pointerInsideRef.current = false;
        nativeStateRef.current = "compact";
        ipc.setIslandState("compact").catch(() => {});
      }, delayMs);
    };

    const openShelfAfterDrop = () => {
      if (!active) return;
      setActiveSection(0);
      setShowFileShelf(true);
      setIsClosing(false);
      setIsExpanded(true);
      dropTrayOpenRef.current = false;
      setDropTrayOpen(false);
      setWebDropSummary(null);
      setLanShareSession(null);
      ipc.stopLanShare().catch(() => {});
      pointerInsideRef.current = true;
      nativeStateRef.current = "expanded";
      ipc.setIslandState("expanded").catch((error) => console.error("Could not show Shelf after drop:", error));
    };

    const saveSnippetToShelf = (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      try {
        const existing = JSON.parse(localStorage.getItem("orbit_shelf_snippets") || "[]");
        const list = Array.isArray(existing) ? existing : [];
        const next = [
          { id: crypto.randomUUID(), text: trimmed, keepAfterRestart: true, savedAt: Date.now() },
          ...list.filter((item: { text?: string }) => item?.text !== trimmed),
        ];
        localStorage.setItem("orbit_shelf_snippets", JSON.stringify(next));
        window.dispatchEvent(new Event("orbit-shelf-snippets-updated"));
      } catch {
        // Ignore storage quota errors
      }
    };

    const updateHoveredDropTarget = (cssX: number, cssY: number) => {
      const hovered = document.elementFromPoint(cssX, cssY)?.closest<HTMLElement>("[data-orbit-drop-action]");
      const action = hovered?.dataset.orbitDropAction as FileDropAction | undefined;
      if (action && action !== dropTargetRef.current) {
        dropTargetRef.current = action;
        setDropTarget(action);
      }
      const scrollArea = dropScrollRef.current;
      if (scrollArea) {
        const bounds = scrollArea.getBoundingClientRect();
        if (cssX > bounds.left - 36 && cssX < bounds.right + 36 && cssY > bounds.top - 12 && cssY < bounds.bottom + 12) {
          const edge = Math.min(56, bounds.width * 0.18);
          if (cssX < bounds.left + edge) {
            const ratio = Math.max(0, Math.min(1, (bounds.left + edge - cssX) / edge));
            scrollArea.scrollLeft = Math.max(0, scrollArea.scrollLeft - Math.round(3 + ratio * 10));
          } else if (cssX > bounds.right - edge) {
            const ratio = Math.max(0, Math.min(1, (cssX - (bounds.right - edge)) / edge));
            scrollArea.scrollLeft += Math.round(3 + ratio * 10);
          }
        }
      }
    };

    const unlistenEnter = listen<{ paths: string[]; position: { x: number; y: number } }>(
      "tauri://drag-enter",
      (event) => {
        if (!active || !event.payload?.paths?.length) return;
        openTray(event.payload.paths);
      }
    );
    const unlistenOver = listen<{ position: { x: number; y: number } }>(
      "tauri://drag-over",
      (event) => {
        if (!active) return;
        if (closeTimer !== null) {
          window.clearTimeout(closeTimer);
          closeTimer = null;
        }
        if (!dropTrayOpenRef.current) {
          openTray(dragPathsRef.current);
        }
        pendingDragPositionRef.current = event.payload?.position ?? null;
        if (dragFrameRef.current !== null) return;
        dragFrameRef.current = requestAnimationFrame(() => {
          dragFrameRef.current = null;
          const position = pendingDragPositionRef.current;
          if (!position) return;
          const scale = dragScaleRef.current || window.devicePixelRatio || 1;
          const x = position.x / scale;
          const y = position.y / scale;
          const hovered = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-orbit-drop-action]");
          const action = hovered?.dataset.orbitDropAction as FileDropAction | undefined;
          if (action && action !== dropTargetRef.current) {
            dropTargetRef.current = action;
            setDropTarget(action);
          }
          const scrollArea = dropScrollRef.current;
          if (scrollArea) {
            const bounds = scrollArea.getBoundingClientRect();
            if (x > bounds.left - 36 && x < bounds.right + 36 && y > bounds.top - 12 && y < bounds.bottom + 12) {
              const edge = Math.min(56, bounds.width * 0.18);
              if (x < bounds.left + edge) {
                const ratio = Math.max(0, Math.min(1, (bounds.left + edge - x) / edge));
                scrollArea.scrollLeft = Math.max(0, scrollArea.scrollLeft - Math.round(3 + ratio * 10));
              } else if (x > bounds.right - edge) {
                const ratio = Math.max(0, Math.min(1, (x - (bounds.right - edge)) / edge));
                scrollArea.scrollLeft += Math.round(3 + ratio * 10);
              }
            }
          }
        });
      }
    );
    const unlistenLeave = listen("tauri://drag-leave", () => {
      if (!active || !dropTrayOpenRef.current || lanShareSessionRef.current) return;
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!dropBusyRef.current && !lanShareSessionRef.current) {
          dropTrayOpenRef.current = false;
          setDropTrayOpen(false);
          pointerInsideRef.current = false;
          nativeStateRef.current = "compact";
          ipc.setIslandState("compact").catch(() => {});
        }
      }, 160);
    });
    const unlistenDrop = listen<{ paths: string[]; position?: { x: number; y: number } }>("tauri://drag-drop", async (event) => {
      if (!active || dropBusyRef.current) return;
      const paths = event.payload?.paths;
      if (!paths?.length) return;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (dragFrameRef.current !== null) {
        cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = null;
      }
      const dropPos = event.payload?.position ?? pendingDragPositionRef.current;
      if (dropPos && dropTrayOpenRef.current) {
        const scale = dragScaleRef.current || window.devicePixelRatio || 1;
        const x = dropPos.x / scale;
        const y = dropPos.y / scale;
        const hovered = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-orbit-drop-action]");
        const hoveredAction = hovered?.dataset.orbitDropAction as FileDropAction | undefined;
        if (hoveredAction && hoveredAction !== dropTargetRef.current) {
          dropTargetRef.current = hoveredAction;
          setDropTarget(hoveredAction);
        }
      }
      if (!dropTrayOpenRef.current) {
        openTray(paths);
      }
      dropBusyRef.current = true;
      setDropBusy(true);
      setDropMessage("Working on your files…");
      const action = dropTargetRef.current;
      try {
        if (action === "copy") {
          const count = await ipc.copyFilesToClipboard(paths);
          if (!active) return;
          setDropMessage(`Copied ${count} ${count === 1 ? "file" : "files"} · press Ctrl+V in WhatsApp or any app`);
          setDropError(false);
          closeTrayDelayed(1300);
          return;
        }
        if (action === "lan_share") {
          const session = await ipc.startLanShare(paths);
          if (!active) return;
          setLanShareSession(session);
          setDropMessage("Ready to scan · Keep Wi-Fi connected");
          setDropError(false);
          return;
        }
        if (action === "onedrive") {
          const msg = await ipc.sendFilesToOneDrive(paths);
          if (!active) return;
          setDropMessage(msg);
          setDropError(false);
          closeTrayDelayed(1400);
          return;
        }
        if (action === "share") {
          const now = Date.now();
          if (now - lastShareLaunchAtRef.current < 1500) {
            setDropMessage("Windows Share is already opening");
            setDropError(false);
            return;
          }
          lastShareLaunchAtRef.current = now;
          await ipc.shareFiles(paths);
          if (!active) return;
          setDropMessage("Windows Share opened · choose an app and recipient");
          setDropError(false);
          closeTrayDelayed(450);
          return;
        }
        // This listener is installed when drag-and-drop is enabled. Read the current pins
        // here instead of its initial React closure, which can otherwise reject valid pins.
        const pinnedDestinations = useConfigStore.getState().config.pinnedDestinations;
        const pinnedDestination = action.startsWith("website:")
          ? pinnedDestinations.find((destination) => `website:${destination.id}` === action)
          : undefined;
        const backendAction = "shelf" as const;
        const results = await ipc.handleFileDrop(paths, backendAction);
        let destinationMessage: string | null = null;
        let destinationError = false;
        if (pinnedDestination && results.some((result) => !result.error)) {
          try {
            await ipc.openExternalUrl(pinnedDestination.url);
            destinationMessage = `Saved to Shelf · opening ${pinnedDestination.name}; attach the saved files there.`;
          } catch (openError) {
            destinationMessage = `Saved to Shelf, but could not open ${pinnedDestination.name}: ${String(openError)}`;
            destinationError = true;
          }
        }
        if (!active) return;
        const succeeded = results.filter((result) => !result.error);
        const failures = results.filter((result) => result.error);
        const summary = failures.length
          ? `${succeeded.length} complete · ${failures.length} failed: ${failures[0].displayName} — ${failures[0].error}`
          : `${succeeded.length} ${succeeded.length === 1 ? "file" : "files"} complete`;
        setDropMessage(destinationMessage ?? summary);
        setDropError(failures.length > 0 || destinationError);
        if (action === "shelf" || pinnedDestination) {
          const current = await ipc.getShelfItems();
          if (!active) return;
          setShelfItems(current);
          if (failures.length) closeTimer = setTimeout(openShelfAfterDrop, 3200);
          else openShelfAfterDrop();
        } else {
          closeTrayDelayed(failures.length ? 3200 : 900);
        }
      } catch (error) {
        console.error("File drop failed:", error);
        setDropMessage(String(error));
        setDropError(true);
        closeTrayDelayed(3200);
      } finally {
        dropBusyRef.current = false;
        setDropBusy(false);
      }
    });

    // Browser drag detection (links, images, direct videos, selected text dragged from Chrome/Edge/Firefox)
    const extractWebDropPayload = (dt: DataTransfer | null): { kind: "image" | "video" | "link" | "text"; value: string } | null => {
      if (!dt) return null;
      const html = dt.getData("text/html") || "";
      const imgMatch = html.match(/<img[^>]+src=["']([^"']+)["']/i);
      if (imgMatch?.[1] && /^https?:\/\//i.test(imgMatch[1])) {
        return { kind: "image", value: imgMatch[1] };
      }
      const videoMatch = html.match(/<video[^>]+src=["']([^"']+)["']/i) || html.match(/<source[^>]+src=["']([^"']+)["']/i);
      if (videoMatch?.[1] && /^https?:\/\//i.test(videoMatch[1])) {
        return { kind: "video", value: videoMatch[1] };
      }
      const uriList = (dt.getData("text/uri-list") || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith("#"));
      if (uriList && /^https?:\/\//i.test(uriList)) {
        const lowerPath = uriList.split("?")[0].toLowerCase();
        if (/\.(png|jpe?g|webp|gif|bmp|avif|svg)$/.test(lowerPath)) {
          return { kind: "image", value: uriList };
        }
        if (/\.(mp4|webm|mov|m4v)$/.test(lowerPath)) {
          return { kind: "video", value: uriList };
        }
        return { kind: "link", value: uriList };
      }
      const plain = (dt.getData("text/plain") || "").trim();
      if (plain) {
        if (/^https?:\/\/\S+$/i.test(plain)) {
          return { kind: "link", value: plain };
        }
        return { kind: "text", value: plain };
      }
      return null;
    };

    const hasWebPayloadTypes = (dt: DataTransfer | null): boolean => {
      if (!dt?.types) return false;
      const types = Array.from(dt.types);
      return (
        !types.includes("Files") &&
        (types.includes("text/uri-list") || types.includes("text/html") || types.includes("text/plain"))
      );
    };

    const handleDomDragEnter = (e: DragEvent) => {
      if (!active || dropBusyRef.current || !hasWebPayloadTypes(e.dataTransfer)) return;
      e.preventDefault();
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (!dropTrayOpenRef.current) {
        openTray([], "Web link · image · text");
      }
    };

    const handleDomDragOver = (e: DragEvent) => {
      if (!active || dropBusyRef.current || !hasWebPayloadTypes(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (!dropTrayOpenRef.current) {
        openTray([], "Web link · image · text");
      }
      updateHoveredDropTarget(e.clientX, e.clientY);
    };

    const handleDomDragLeave = (e: DragEvent) => {
      if (!active || !dropTrayOpenRef.current || dragPathsRef.current.length > 0) return;
      if (e.relatedTarget !== null) return;
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!dropBusyRef.current && dragPathsRef.current.length === 0) {
          dropTrayOpenRef.current = false;
          setDropTrayOpen(false);
          setWebDropSummary(null);
          pointerInsideRef.current = false;
          nativeStateRef.current = "compact";
          ipc.setIslandState("compact").catch(() => {});
        }
      }, 160);
    };

    const executeWebDropPayload = async (payload: {
      kind: "image" | "video" | "link" | "text";
      value: string;
    }) => {
      const action = dropTargetRef.current;
      dropBusyRef.current = true;
      setDropBusy(true);
      setDropMessage(
        payload.kind === "image" || payload.kind === "video"
          ? "Saving web media…"
          : "Saving to Shelf…"
      );
      try {
        if (payload.kind === "image" || payload.kind === "video") {
          const item = await ipc.saveDroppedWebAsset(payload.value, payload.kind);
          if (!active) return;
          if (action === "copy") {
            await ipc.copyFilesToClipboard([item.filePath]);
            setDropMessage("Saved & copied media · press Ctrl+V in any app");
            setDropError(false);
            const current = await ipc.getShelfItems();
            if (active) setShelfItems(current);
            closeTrayDelayed(1400);
          } else if (action === "lan_share") {
            const session = await ipc.startLanShare([item.filePath]);
            if (!active) return;
            setLanShareSession(session);
            setDropMessage("Ready to scan · Keep Wi-Fi connected");
            setDropError(false);
            const current = await ipc.getShelfItems();
            if (active) setShelfItems(current);
          } else if (action === "onedrive") {
            const msg = await ipc.sendFilesToOneDrive([item.filePath]);
            setDropMessage(msg);
            setDropError(false);
            const current = await ipc.getShelfItems();
            if (active) setShelfItems(current);
            closeTrayDelayed(1400);
          } else if (action === "share") {
            await ipc.shareFiles([item.filePath]);
            setDropMessage("Windows Share opened");
            setDropError(false);
            const current = await ipc.getShelfItems();
            if (active) setShelfItems(current);
            closeTrayDelayed(450);
          } else {
            const current = await ipc.getShelfItems();
            if (!active) return;
            setShelfItems(current);
            setDropMessage(`Saved ${item.displayName} to Shelf`);
            setDropError(false);
            openShelfAfterDrop();
          }
        } else if (action === "copy") {
          await navigator.clipboard.writeText(payload.value);
          setDropMessage(`Copied ${payload.kind} to clipboard`);
          setDropError(false);
          closeTrayDelayed(1200);
        } else {
          saveSnippetToShelf(payload.value);
          setDropMessage(payload.kind === "link" ? "Saved link to Shelf" : "Saved text to Shelf");
          setDropError(false);
          openShelfAfterDrop();
        }
      } catch (error) {
        setDropMessage(String(error));
        setDropError(true);
        closeTrayDelayed(2800);
      } finally {
        dropBusyRef.current = false;
        setDropBusy(false);
      }
    };

    const handleDomDrop = async (e: DragEvent) => {
      if (!active || dropBusyRef.current || !hasWebPayloadTypes(e.dataTransfer)) return;
      e.preventDefault();
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      updateHoveredDropTarget(e.clientX, e.clientY);
      const payload = extractWebDropPayload(e.dataTransfer);
      if (!payload) {
        closeTrayDelayed(250);
        return;
      }
      await executeWebDropPayload(payload);
    };

    const unlistenWebEnter = listen<{
      kind: "image" | "video" | "link" | "text";
      value: string;
      position: { x: number; y: number };
    }>("orbit://web-drag-enter", (event) => {
      if (!active || dropBusyRef.current || !event.payload?.value) return;
      const summary =
        event.payload.kind === "image"
          ? "Web image · save or copy"
          : event.payload.kind === "video"
          ? "Web video · save or copy"
          : event.payload.kind === "link"
          ? "Web link · save to Shelf or copy"
          : "Web text · save to Shelf or copy";
      openTray([], summary);
    });

    const unlistenWebOver = listen<{ position: { x: number; y: number } }>(
      "orbit://web-drag-over",
      (event) => {
        if (!active || dropBusyRef.current) return;
        if (closeTimer !== null) {
          window.clearTimeout(closeTimer);
          closeTimer = null;
        }
        if (!dropTrayOpenRef.current) {
          openTray([], "Web link · image · text");
        }
        pendingDragPositionRef.current = event.payload?.position ?? null;
        if (dragFrameRef.current !== null) return;
        dragFrameRef.current = requestAnimationFrame(() => {
          dragFrameRef.current = null;
          const pos = pendingDragPositionRef.current;
          if (!pos) return;
          const scale = dragScaleRef.current || window.devicePixelRatio || 1;
          updateHoveredDropTarget(pos.x / scale, pos.y / scale);
        });
      }
    );

    const unlistenWebLeave = listen("orbit://web-drag-leave", () => {
      if (!active || !dropTrayOpenRef.current || dragPathsRef.current.length > 0) return;
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!dropBusyRef.current && dragPathsRef.current.length === 0) {
          dropTrayOpenRef.current = false;
          setDropTrayOpen(false);
          setWebDropSummary(null);
          pointerInsideRef.current = false;
          nativeStateRef.current = "compact";
          ipc.setIslandState("compact").catch(() => {});
        }
      }, 160);
    });

    const unlistenWebDrop = listen<{
      kind: "image" | "video" | "link" | "text";
      value: string;
      position?: { x: number; y: number };
    }>("orbit://web-drag-drop", async (event) => {
      if (!active || dropBusyRef.current || !event.payload?.value) return;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (dragFrameRef.current !== null) {
        cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = null;
      }
      const dropPos = event.payload?.position ?? pendingDragPositionRef.current;
      if (dropPos && dropTrayOpenRef.current) {
        const scale = dragScaleRef.current || window.devicePixelRatio || 1;
        updateHoveredDropTarget(dropPos.x / scale, dropPos.y / scale);
      }
      if (!dropTrayOpenRef.current) {
        openTray([], "Web link · image · text");
      }
      await executeWebDropPayload({
        kind: event.payload.kind,
        value: event.payload.value,
      });
    });

    window.addEventListener("dragenter", handleDomDragEnter);
    window.addEventListener("dragover", handleDomDragOver);
    window.addEventListener("dragleave", handleDomDragLeave);
    window.addEventListener("drop", handleDomDrop);

    return () => {
      active = false;
      if (closeTimer) clearTimeout(closeTimer);
      if (dragFrameRef.current !== null) cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = null;
      window.removeEventListener("dragenter", handleDomDragEnter);
      window.removeEventListener("dragover", handleDomDragOver);
      window.removeEventListener("dragleave", handleDomDragLeave);
      window.removeEventListener("drop", handleDomDrop);
      unlistenEnter.then((unlisten) => unlisten());
      unlistenOver.then((unlisten) => unlisten());
      unlistenLeave.then((unlisten) => unlisten());
      unlistenDrop.then((unlisten) => unlisten());
      unlistenWebEnter.then((unlisten) => unlisten());
      unlistenWebOver.then((unlisten) => unlisten());
      unlistenWebLeave.then((unlisten) => unlisten());
      unlistenWebDrop.then((unlisten) => unlisten());
    };
  }, [config.dragDropEnabled]);

  // Dynamic Section 2 (Option A: Multi-Task Hub appears at Dot 2 when 2+ activities are active)
  const hasMultiTaskSection = useMemo(() => {
    const activeCount = [
      Boolean(
        mediaSession &&
          (mediaSession.playback_status === "playing" ||
            (mediaSession.playback_status === "paused" &&
              mediaSession.track.title.trim().length > 0))
      ),
      Boolean(privacyState?.cameraActive || privacyState?.microphoneActive),
      Boolean(timerDeadlineMs !== null || isTimerPaused),
      shelfItems.length > 0,
      Boolean(todayNextEvent),
    ].filter(Boolean).length;
    return activeCount >= 2;
  }, [mediaSession, privacyState, timerDeadlineMs, isTimerPaused, shelfItems.length, todayNextEvent]);

  const dynamicSections = useMemo(() => {
    const list: { id: "home" | "multitask" | "calendar" | "hardware"; label: string }[] = [
      { id: "home", label: "Home" },
    ];
    if (hasMultiTaskSection) {
      list.push({ id: "multitask", label: "Live Multi-Task Hub" });
    }
    list.push({ id: "calendar", label: "Calendar" });
    list.push({ id: "hardware", label: "Hardware Monitor" });
    return list;
  }, [hasMultiTaskSection]);

  useEffect(() => {
    if (activeSection >= dynamicSections.length) {
      setActiveSection(Math.max(0, dynamicSections.length - 1));
    }
  }, [activeSection, dynamicSections.length]);

  // Onboarding Guided Tour state (Sub-Phase 8.1)
  const [showOnboarding, setShowOnboarding] = useState<boolean>(
    () => {
      try {
        if (localStorage.getItem("orbit_onboarding_seen") === "true") return false;
      } catch (_) {}
      return false;
    }
  );
  const showOnboardingRef = useRef<boolean>(showOnboarding);
  showOnboardingRef.current = showOnboarding;

  // Automatically expand the island whenever the Onboarding Guide is active so first-time users see it immediately
  useEffect(() => {
    if (showOnboarding) {
      setIsClosing(false);
      setIsExpanded(true);
      if (nativeStateRef.current !== "expanded") {
        nativeStateRef.current = "expanded";
        ipc.setIslandState("expanded").catch(() => {});
      }
    }
  }, [showOnboarding]);

  // Sync onboarding state once config is loaded from disk
  useEffect(() => {
    try {
      const seenLocally = localStorage.getItem("orbit_onboarding_seen") === "true";
      if (config.onboardingCompleted || seenLocally) {
        if (showOnboarding) {
          setShowOnboarding(false);
          showOnboardingRef.current = false;
        }
        if (!seenLocally && config.onboardingCompleted) {
          localStorage.setItem("orbit_onboarding_seen", "true");
        }
      } else if (!config.onboardingCompleted && !seenLocally) {
        setShowOnboarding(true);
        showOnboardingRef.current = true;
      }
    } catch (_) {}
  }, [config.onboardingCompleted]);

  // Reset calendar month and selected date to today whenever the island compacts
  useEffect(() => {
    if (!isExpanded) {
      const now = new Date();
      setCalendarMonth(now);
      setSelectedCalendarDate(now);
    }
  }, [isExpanded]);

  const handleCompleteOnboarding = async (openSettings = false, onlineWeatherEnabled?: boolean) => {
    try {
      localStorage.setItem("orbit_onboarding_seen", "true");
      showOnboardingRef.current = false;
      setShowOnboarding(false);
      await useConfigStore.getState().updateConfig({
        onboardingCompleted: true,
        ...(onlineWeatherEnabled === undefined ? {} : { onlineWeatherEnabled }),
      });
      if (onlineWeatherEnabled === false) {
        setWeatherInfo(null);
        localStorage.removeItem("orbit_weather_cache");
      }
      if (openSettings) {
        await ipc.openSettingsWindow();
      }
    } catch (err) {
      console.error("Failed to mark onboarding completed:", err);
    }
  };

  // Live refs to avoid stale closures in long-lived Tauri event listeners
  const configRef = useRef<AppConfig>(config);
  configRef.current = config;
  const isExpandedRef = useRef<boolean>(isExpanded);
  isExpandedRef.current = isExpanded;
  const transientNotifRef = useRef<NotificationItem | null>(transientNotif);
  transientNotifRef.current = transientNotif;
  const isNotifHoveredRef = useRef<boolean>(isNotifHovered);
  isNotifHoveredRef.current = isNotifHovered;
  const notifHoverGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  // Transition tracking and coordination refs
  const transitionIdRef = useRef<number>(0);
  const contextMenuOpenRef = useRef(false);
  const collapseGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const watchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrollTimeRef = useRef<number>(0);
  const lastPlayingTrackRef = useRef<string>("");
  const autoExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isFullscreenSuppressedRef = useRef<boolean>(false);

  const reset3DTilt = () => {
    // Cursor-move 3D tilt removed to keep small island text razor-sharp at all times
  };

  // Playback engine for sequential notification previews in transient intermediate capsule
  const playNextNotification = () => {
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    notificationDeadlineMsRef.current = null;

    if (isFullscreenSuppressedRef.current) {
      notifQueueRef.current = [];
      notificationRemainingMsRef.current = 0;
      setTransientNotif(null);
      return;
    }

    const next = notifQueueRef.current.shift();
    if (next) {
      transientNotifRef.current = next;
      setTransientNotif(next);
      setIsNotifEntering(true);
      if (notifEntranceTimerRef.current)
        clearTimeout(notifEntranceTimerRef.current);
      notifEntranceTimerRef.current = setTimeout(() => {
        setIsNotifEntering(false);
      }, 35);

      const staysHovered = pointerInsideRef.current && !isExpandedRef.current;
      isNotifHoveredRef.current = staysHovered;
      setIsNotifHovered(staysHovered);

      if (!isExpandedRef.current) {
        const targetRegion = staysHovered ? "notification_hover" : "notification";
        if (nativeStateRef.current !== targetRegion) {
          nativeStateRef.current = targetRegion;
          ipc.setIslandState(targetRegion).catch((e) => console.error(e));
        }
      }
      if (!staysHovered) {
        const dur = (configRef.current.notificationPreviewDurationSec || 4) * 1000;
        scheduleNotificationExpiry(dur);
      } else {
        notificationRemainingMsRef.current =
          (configRef.current.notificationPreviewDurationSec || 4) * 1000;
        notificationDeadlineMsRef.current = null;
      }
    } else {
      transientNotifRef.current = null;
      setTransientNotif(null);
      isNotifHoveredRef.current = false;
      setIsNotifHovered(false);
      setMeasuredNotifHeight(null);
      setIsNotifEntering(false);
      notificationRemainingMsRef.current = 0;
      notificationDeadlineMsRef.current = null;
      if (!isExpandedRef.current) {
        pointerInsideRef.current = false;
        const target = isDualCompactRef.current ? "compact_dual" : "compact";
        if (nativeStateRef.current !== target) {
          nativeStateRef.current = target;
          setTimeout(() => {
            if (
              !isExpandedRef.current &&
              !transientNotifRef.current &&
              !utilityAlertRef.current
            ) {
              const finalTarget = isDualCompactRef.current ? "compact_dual" : "compact";
              ipc.setIslandState(finalTarget).catch((e) => console.error(e));
            }
          }, 280);
        }
      }
    }
  };

  const playNextNotificationRef = useRef(playNextNotification);
  playNextNotificationRef.current = playNextNotification;

  const scheduleNotificationExpiry = (remainingMs: number) => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    const delay = Math.max(0, remainingMs);
    notificationRemainingMsRef.current = delay;
    notificationDeadlineMsRef.current = Date.now() + delay;
    previewTimerRef.current = setTimeout(() => {
      previewTimerRef.current = null;
      notificationDeadlineMsRef.current = null;
      notificationRemainingMsRef.current = 0;
      playNextNotificationRef.current();
    }, delay);
  };

  const pauseNotificationExpiry = () => {
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (notificationDeadlineMsRef.current !== null) {
      notificationRemainingMsRef.current = Math.max(
        0,
        notificationDeadlineMsRef.current - Date.now()
      );
    }
    notificationDeadlineMsRef.current = null;
  };

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(mediaQuery.matches);
    const handler = (event: MediaQueryListEvent) =>
      setPrefersReducedMotion(event.matches);
    mediaQuery.addEventListener("change", handler);
    return () => mediaQuery.removeEventListener("change", handler);
  }, []);

  // Smooth local timeline progression ticker for playing video and audio sessions
  useEffect(() => {
    if (mediaSession?.playback_status === "playing" && mediaSession?.timeline) {
      const interval = setInterval(() => {
        setLocalTick(Date.now());
      }, 1000);
      return () => clearInterval(interval);
    }
  }, [mediaSession?.playback_status, mediaSession?.timeline]);

  useEffect(() => {
    loadConfig();

    ipc
      .getMediaState()
      .then((initial) => {
        if (initial) {
          setMediaSession(initial);
          lastServerPosRef.current = initial.timeline?.position_secs ?? 0;
          lastServerTsRef.current = Date.now();
          if (initial.is_pinned) {
            setPinnedSource(initial.source_id);
          }
        }
      })
      .catch((err) =>
        console.error("Failed to load initial media session:", err)
      );

    const handleIncomingNotifications = (snap: NotificationSnapshot) => {
      setNotificationSnapshot(snap);
      if (!configRef.current.notificationsEnabled) return;

      let hasNew = false;
      for (const item of snap.notifications) {
        if (!seenNotifIdsRef.current.has(item.id)) {
          seenNotifIdsRef.current.add(item.id);
          if (!isFullscreenSuppressedRef.current) {
            notifQueueRef.current.push(item);
            hasNew = true;
          }
        }
      }

      if (
        hasNew &&
        !isFullscreenSuppressedRef.current &&
        ((!previewTimerRef.current && !transientNotifRef.current) ||
          isNotifHoveredRef.current)
      ) {
        playNextNotificationRef.current();
      }
    };

    ipc
      .getNotificationState()
      .then((snap) => {
        setNotificationSnapshot(snap);
        for (const item of snap.notifications) {
          seenNotifIdsRef.current.add(item.id);
        }
      })
      .catch((err) =>
        console.error("Failed to load initial notifications:", err)
      );

    ipc
      .getPrivacyState()
      .then((priv) => {
        setPrivacyState(priv);
        prevCallActivityRef.current = priv.cameraActive || priv.microphoneActive;
      })
      .catch((err) =>
        console.error("Failed to load initial privacy state:", err)
      );

    ipc.getReminders().then(setReminders).catch((e) => console.error(e));
    ipc.getShelfItems().then(setShelfItems).catch((e) => console.error(e));
    ipc
      .getHardwareMetrics()
      .then(setHardwareMetrics)
      .catch((e) => console.error(e));

    const unlistenFullscreen = listen<boolean>(
      "fullscreen-state-changed",
      (event) => {
        isFullscreenSuppressedRef.current = Boolean(event.payload);
        if (event.payload) {
          notifQueueRef.current = [];
          if (previewTimerRef.current) {
            clearTimeout(previewTimerRef.current);
            previewTimerRef.current = null;
          }
          notificationDeadlineMsRef.current = null;
          notificationRemainingMsRef.current = 0;
          setMeasuredNotifHeight(null);
          setMeasuredExpandedHeight(null);
          setTransientNotif(null);
          setIsExpanded(false);
          nativeStateRef.current = "compact";
        }
      }
    );

    const unlistenHardware = listen<HardwareMetrics>(
      "hardware-metrics-changed",
      (event) => {
        const m = event.payload;
        setHardwareMetrics(m);

        const saverNow = Boolean(m.batterySaverActive);
        const airplaneNow = Boolean(m.airplaneModeActive);
        const locationNow = Boolean(m.locationActive);

        if (!prevUtilityRef.current) {
          prevUtilityRef.current = {
            acPowerConnected: m.acPowerConnected,
            batteryPercentage: m.batteryPercentage,
            batterySaverActive: saverNow,
            wifiConnected: m.wifiConnected,
            bluetoothEnabled: m.bluetoothEnabled,
            hotspotActive: m.hotspotActive,
            airplaneModeActive: airplaneNow,
            locationActive: locationNow,
          };
          prevDownloadRef.current = m.lastCompletedDownload;
        } else {
          const prev = prevUtilityRef.current;
          const alertsToTrigger: SystemUtilityAlert[] = [];

          if (
            prev.acPowerConnected !== null &&
            m.acPowerConnected !== null &&
            m.acPowerConnected !== prev.acPowerConnected
          ) {
            alertsToTrigger.push(
              m.acPowerConnected
                ? {
                    kind: "charger_on",
                    label: "Power Connected",
                    detail:
                      m.batteryPercentage == null
                        ? "AC power"
                        : `${m.batteryPercentage}% · Charging`,
                    color: "#10b981",
                  }
                : {
                    kind: "charger_off",
                    label: "On Battery",
                    detail:
                      m.batteryPercentage == null
                        ? "AC disconnected"
                        : `${m.batteryPercentage}% remaining`,
                    color: "#f59e0b",
                  }
            );
          }

          if (
            m.batteryPercentage != null &&
            prev.batteryPercentage != null &&
            m.acPowerConnected === false &&
            m.batteryCharging !== true
          ) {
            if (prev.batteryPercentage > 10 && m.batteryPercentage <= 10) {
              alertsToTrigger.push({
                kind: "battery_critical",
                label: "Critical Battery",
                detail: `${m.batteryPercentage}% · Plug in charger`,
                color: "#f43f5e",
              });
            } else if (prev.batteryPercentage > 20 && m.batteryPercentage <= 20) {
              alertsToTrigger.push({
                kind: "battery_low",
                label: "Low Battery",
                detail: `${m.batteryPercentage}% remaining`,
                color: "#f97316",
              });
            }
          }

          if (saverNow !== prev.batterySaverActive) {
            alertsToTrigger.push(
              saverNow
                ? {
                    kind: "battery_saver_on",
                    label: "Battery Saver",
                    detail: "Enabled",
                    color: "#eab308",
                  }
                : {
                    kind: "battery_saver_off",
                    label: "Battery Saver",
                    detail: "Off",
                    color: "#94a3b8",
                  }
            );
          }

          if (m.wifiConnected !== prev.wifiConnected) {
            alertsToTrigger.push(
              m.wifiConnected
                ? {
                    kind: "wifi_on",
                    label: "Wi-Fi",
                    detail: "Connected",
                    color: "#38bdf8",
                  }
                : {
                    kind: "wifi_off",
                    label: "Wi-Fi",
                    detail: "Disconnected",
                    color: "#f87171",
                  }
            );
          }
          if (m.bluetoothEnabled !== prev.bluetoothEnabled) {
            alertsToTrigger.push(
              m.bluetoothEnabled
                ? {
                    kind: "bt_on",
                    label: "Bluetooth",
                    detail: "Connected",
                    color: "#3b82f6",
                  }
                : {
                    kind: "bt_off",
                    label: "Bluetooth",
                    detail: "Off",
                    color: "#94a3b8",
                  }
            );
          }
          if (m.hotspotActive !== prev.hotspotActive) {
            alertsToTrigger.push(
              m.hotspotActive
                ? {
                    kind: "hotspot_on",
                    label: "Hotspot",
                    detail: "Active",
                    color: "#10b981",
                  }
                : {
                    kind: "hotspot_off",
                    label: "Hotspot",
                    detail: "Off",
                    color: "#94a3b8",
                  }
            );
          }
          if (airplaneNow !== prev.airplaneModeActive) {
            alertsToTrigger.push(
              airplaneNow
                ? {
                    kind: "airplane_on",
                    label: "Airplane Mode",
                    detail: "Enabled",
                    color: "#a855f7",
                  }
                : {
                    kind: "airplane_off",
                    label: "Airplane Mode",
                    detail: "Off",
                    color: "#38bdf8",
                  }
            );
          }
          if (locationNow !== prev.locationActive) {
            alertsToTrigger.push(
              locationNow
                ? {
                    kind: "location_on",
                    label: "Location",
                    detail: "In Use",
                    color: "#fb7185",
                  }
                : {
                    kind: "location_off",
                    label: "Location",
                    detail: "Idle",
                    color: "#94a3b8",
                  }
            );
          }

          if (
            config.networkActivityMode === "full" &&
            m.lastCompletedDownload &&
            m.lastCompletedDownload !== prevDownloadRef.current
          ) {
            alertsToTrigger.push({
              kind: "download_done",
              label: "Download Done",
              detail: m.lastCompletedDownload,
              color: "#10b981",
            });
          }
          prevDownloadRef.current = m.lastCompletedDownload;

          prevUtilityRef.current = {
            acPowerConnected: m.acPowerConnected,
            batteryPercentage: m.batteryPercentage,
            batterySaverActive: saverNow,
            wifiConnected: m.wifiConnected,
            bluetoothEnabled: m.bluetoothEnabled,
            hotspotActive: m.hotspotActive,
            airplaneModeActive: airplaneNow,
            locationActive: locationNow,
          };

          alertsToTrigger.forEach((alert) => triggerUtilityAlertRef.current(alert));
        }
      }
    );

    const unlistenTimer = listen<{ action: string; durationSecs?: number }>(
      "timer-command",
      (event) => {
        if (event.payload.action === "start" && event.payload.durationSecs) {
          startTimer(event.payload.durationSecs);
        } else if (event.payload.action === "stop") {
          stopTimer();
        }
      }
    );

    const unlistenConfig = listen<AppConfig>("config-changed", (event) => {
      useConfigStore.setState({ config: normalizeGlassPreset(event.payload) });
    });

    const unlistenCollapse = listen("collapse-island", () => {
      setIsPinnedExpanded(false);
      pointerInsideRef.current = false;
      reset3DTilt();
      triggerCollapse(++transitionIdRef.current);
    });

    const unlistenPin = listen("toggle-pin-expanded", () => {
      setIsPinnedExpanded((prev) => {
        const next = !prev;
        if (next && !isExpandedRef.current) {
          setIsExpanded(true);
          nativeStateRef.current = "expanded";
          ipc.setIslandState("expanded").catch(() => {});
        }
        return next;
      });
    });

    // 3D Closing / Retract animation before hiding native window
    const unlistenHide = listen("request-hide-island", () => {
      pointerInsideRef.current = false;
      reset3DTilt();
      setIsClosing(true);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      hideTimerRef.current = setTimeout(() => {
        setIsExpanded(false);
        nativeStateRef.current = "compact";
        ipc
          .hideIslandWindow()
          .catch((e) => console.error("Failed to hide island:", e))
          .finally(() => {
            setIsClosing(false);
          });
      }, 240);
    });

    // 3D Spring Materialize when shown from tray
    const unlistenShown = listen("island-shown", () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      setIsClosing(false);
      reset3DTilt();
    });

    const unlistenNotifs = listen<NotificationSnapshot>(
      "notification-state-changed",
      (event) => {
        handleIncomingNotifications(event.payload);
      }
    );

    const unlistenPrivacy = listen<PrivacyState>(
      "privacy-state-changed",
      (event) => {
        const p = event.payload;
        if (p.cameraApp?.includes("(Test)") || p.microphoneApp?.includes("(Test)")) {
          // Hold off the periodic hardware poll so it can't overwrite the simulated state mid-cycle
          privacyTestUntilRef.current = Date.now() + 5000;
          setPrivacyState(p);
          return;
        }
        if (Date.now() < privacyTestUntilRef.current) {
          // Respect active simulated test until timer elapses
          return;
        }
        const callActivityActive = p.cameraActive || p.microphoneActive;
        const previousCallActivity = prevCallActivityRef.current;
        if (previousCallActivity !== null && previousCallActivity !== callActivityActive) {
          const app = p.microphoneApp || p.cameraApp;
          triggerUtilityAlertRef.current({
            kind: "call_activity",
            label: callActivityActive ? "Call Started" : "Call Ended",
            detail: callActivityActive ? app || "Microphone or camera active" : "Microphone and camera idle",
            color: callActivityActive ? "#34d399" : "#94a3b8",
          });
        }
        prevCallActivityRef.current = callActivityActive;
        setPrivacyState(p);
      }
    );

    const unlistenPrivacyTestFinished = listen<PrivacyState>(
      "privacy-test-finished",
      (event) => {
        privacyTestUntilRef.current = 0;
        prevCallActivityRef.current = event.payload.cameraActive || event.payload.microphoneActive;
        setPrivacyState(event.payload);
      }
    );

    const unlistenMedia = listen<MediaSessionSnapshot | null>(
      "media-state-changed",
      (event) => {
        const session = event.payload;
        const isIncomingActive = Boolean(
          session &&
            (session.playback_status === "playing" ||
              (session.playback_status === "paused" &&
                session.track.title.trim().length > 0))
        );

        if (isIncomingActive && session) {
          if (mediaClearTimerRef.current) {
            clearTimeout(mediaClearTimerRef.current);
            mediaClearTimerRef.current = null;
          }
          setMediaSession(session);
        } else {
          // GSMTC often emits a brief null/stopped gap between tracks or media apps.
          // Hold the previous session for 450ms so the compact capsule doesn't flicker blank.
          if (mediaClearTimerRef.current) {
            clearTimeout(mediaClearTimerRef.current);
          }
          mediaClearTimerRef.current = setTimeout(() => {
            mediaClearTimerRef.current = null;
            setMediaSession(session);
          }, 450);
          return;
        }

        if (session) {
          lastServerPosRef.current = session.timeline?.position_secs ?? 0;
          lastServerTsRef.current = Date.now();
          if (session.is_pinned) {
            setPinnedSource(session.source_id);
          }

          if (pendingSeekPosRef.current !== null && session.timeline) {
            const target = pendingSeekPosRef.current;
            const incoming = session.timeline.position_secs;
            if (
              Math.abs(incoming - target) <= 2.5 ||
              (session.playback_status === "playing" && incoming >= target)
            ) {
              pendingSeekPosRef.current = null;
              setPendingSeekPos(null);
              if (seekTimeoutRef.current) {
                clearTimeout(seekTimeoutRef.current);
                seekTimeoutRef.current = null;
              }
            }
          }

          const trackKey = `${session.source_id}:${session.track.title}:${session.track.artist}`;
          const isNowPlaying = session.playback_status === "playing";
          if (
            isNowPlaying &&
            session.track.title &&
            lastPlayingTrackRef.current !== trackKey
          ) {
            lastPlayingTrackRef.current = trackKey;
            if (
              !isFullscreenSuppressedRef.current &&
              !pointerInsideRef.current &&
              !isExpandedRef.current
            ) {
              setIsExpanded(true);
              if (nativeStateRef.current !== "expanded") {
                nativeStateRef.current = "expanded";
                ipc.setIslandState("expanded").catch((e) => console.error(e));
              }
              if (autoExpandTimerRef.current)
                clearTimeout(autoExpandTimerRef.current);
              autoExpandTimerRef.current = setTimeout(() => {
                if (!pointerInsideRef.current) {
                  triggerCollapse(++transitionIdRef.current);
                }
              }, 1800);
            }
          }
        }
      }
    );

    const unlistenSpectrum = listen<AudioSpectrumState>(
      "media-audio-spectrum",
      (event) => {
        const now = performance.now();
        if (now - lastSpectrumRenderMsRef.current < 100) return;
        lastSpectrumRenderMsRef.current = now;
        setAudioSpectrum(event.payload);
      }
    );

    const unlistenReplayOnboarding = listen("replay-onboarding", () => {
      showOnboardingRef.current = true;
      setShowOnboarding(true);
      setIsClosing(false);
      setIsExpanded(true);
      if (nativeStateRef.current !== "expanded") {
        nativeStateRef.current = "expanded";
        ipc.setIslandState("expanded").catch((e) => console.error(e));
      }
    });

    // Phase 9 Global Hotkeys Listeners (Alt+O, Alt+S, Alt+M)
    const unlistenHotkeyToggle = listen("hotkey-toggle-expand", () => {
      if (isExpandedRef.current) {
        setIsPinnedExpanded(false);
        pointerInsideRef.current = false;
        reset3DTilt();
        triggerCollapse(++transitionIdRef.current);
      } else {
        pointerInsideRef.current = true;
        setIsClosing(false);
        setIsExpanded(true);
        if (nativeStateRef.current !== "expanded") {
          nativeStateRef.current = "expanded";
          ipc.setIslandState("expanded").catch(() => {});
        }
      }
    });

    const unlistenStealth = listen<boolean>("stealth-mode-toggled", (event) => {
      const isStealth = Boolean(event.payload);
      triggerUtilityAlertRef.current({
        kind: isStealth ? "stealth_on" : "stealth_off",
        label: isStealth ? "Stealth Active" : "Stealth Off",
        detail: isStealth ? "Hidden in Rec/Share" : "Visible in Captures",
        color: isStealth ? "#a855f7" : "#94a3b8",
      });
    });

    const unlistenHotkeyMedia = listen("hotkey-media-play-pause", () => {
      handleMediaCommand("PlayPause");
    });

    const unlistenReminders = listen<ReminderItem[]>("reminders-updated", (event) => {
      if (Array.isArray(event.payload)) {
        setReminders(event.payload);
      }
    });

    return () => {
      unlistenReminders.then((unlisten) => unlisten());
      unlistenHotkeyToggle.then((unlisten) => unlisten());
      unlistenStealth.then((unlisten) => unlisten());
      unlistenPrivacy.then((unlisten) => unlisten());
      unlistenHotkeyMedia.then((unlisten) => unlisten());
      unlistenSpectrum.then((unlisten) => unlisten());
      unlistenReplayOnboarding.then((unlisten) => unlisten());
      unlistenFullscreen.then((unlisten) => unlisten());
      unlistenConfig.then((unlisten) => unlisten());
      unlistenCollapse.then((unlisten) => unlisten());
      unlistenHide.then((unlisten) => unlisten());
      unlistenShown.then((unlisten) => unlisten());
      unlistenMedia.then((unlisten) => unlisten());
      unlistenNotifs.then((unlisten) => unlisten());
      unlistenPrivacyTestFinished.then((unlisten) => unlisten());
      unlistenHardware.then((unlisten) => unlisten());
      unlistenTimer.then((unlisten) => unlisten());
      unlistenPin.then((unlisten) => unlisten());
      if (collapseGraceTimerRef.current)
        clearTimeout(collapseGraceTimerRef.current);
      if (watchdogTimerRef.current) clearTimeout(watchdogTimerRef.current);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      if (autoExpandTimerRef.current) clearTimeout(autoExpandTimerRef.current);
      if (seekTimeoutRef.current) clearTimeout(seekTimeoutRef.current);
      if (mediaClearTimerRef.current) clearTimeout(mediaClearTimerRef.current);
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
      notificationDeadlineMsRef.current = null;
      notificationRemainingMsRef.current = 0;
      if (notifEntranceTimerRef.current)
        clearTimeout(notifEntranceTimerRef.current);
      if (utilityTimerRef.current) clearTimeout(utilityTimerRef.current);
    };
  }, [loadConfig]);

  // Live system clock ticker (1-second interval)
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const isTextInputFocused = () => {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      (el as HTMLElement).isContentEditable
    );
  };

  // Prevent WebView2 / Chromium from auto-scrolling ancestor containers when an <input>
  // inside Calendar or Shelf receives focus (which caused the expanded panel to clip/shift blank).
  useEffect(() => {
    const resetElementScroll = (el: EventTarget | null) => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      if (islandRef.current) {
        if (islandRef.current.scrollTop !== 0) islandRef.current.scrollTop = 0;
        if (islandRef.current.scrollLeft !== 0) islandRef.current.scrollLeft = 0;
        const parent = islandRef.current.parentElement;
        if (parent) {
          if (parent.scrollTop !== 0) parent.scrollTop = 0;
          if (parent.scrollLeft !== 0) parent.scrollLeft = 0;
        }
      }
      if (el instanceof HTMLElement && el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") {
        const style = window.getComputedStyle(el);
        const isScrollableList =
          style.overflowY === "auto" ||
          style.overflowY === "scroll" ||
          style.overflowX === "auto" ||
          style.overflowX === "scroll";
        if (!isScrollableList) {
          if (el.scrollTop !== 0) el.scrollTop = 0;
          if (el.scrollLeft !== 0) el.scrollLeft = 0;
        }
      }
    };
    const handleScrollCapture = (e: Event) => resetElementScroll(e.target);
    const handleFocusInCapture = (e: FocusEvent) => {
      resetElementScroll(e.target);
      requestAnimationFrame(() => resetElementScroll(e.target));
    };
    window.addEventListener("focusin", handleFocusInCapture, true);
    window.addEventListener("scroll", handleScrollCapture, true);
    return () => {
      window.removeEventListener("focusin", handleFocusInCapture, true);
      window.removeEventListener("scroll", handleScrollCapture, true);
    };
  }, []);

  // Completion-driven native collapse finalizer
  const finalizeNativeCollapse = async (transitionId: number) => {
    if (dropTrayOpenRef.current || dropBusyRef.current) {
      if (watchdogTimerRef.current) {
        clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
      return;
    }

    if (contextMenuOpenRef.current || isTextInputFocused()) {
      return;
    }

    if (watchdogTimerRef.current) {
      clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }

    if (transitionIdRef.current !== transitionId || pointerInsideRef.current) {
      return;
    }

    const targetState =
      transientNotifRef.current
        ? isNotifHoveredRef.current
          ? "notification_hover"
          : "notification"
        : utilityAlertRef.current?.kind === "timer_done"
        ? "notification"
        : isDualCompactRef.current
        ? "compact_dual"
        : "compact";
    if (nativeStateRef.current !== targetState) {
      nativeStateRef.current = targetState;
      try {
        await ipc.setIslandState(targetState);
        if (
          (pointerInsideRef.current && !transientNotifRef.current && utilityAlertRef.current?.kind !== "timer_done") ||
          contextMenuOpenRef.current
        ) {
          nativeStateRef.current = "expanded";
          ipc.setIslandState("expanded").catch((err) => console.error(err));
          return;
        }
        if (transitionIdRef.current === transitionId) {
          setActiveSection(0);
          setShowHomeNotifications(false);
          setSelectedNotifId(null);
          setMeasuredExpandedHeight(null);
        }
      } catch (err) {
        console.error(
          "Failed to restore compact/notification island state:",
          err
        );
        nativeStateRef.current = "expanded";
      }
    }
  };

  // Initiates visual 3D collapse and sets up completion-driven synchronization
  const triggerCollapse = (transitionId: number) => {
    if (dropTrayOpenRef.current || dropBusyRef.current) {
      if (watchdogTimerRef.current) {
        clearTimeout(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
      return;
    }

    if (contextMenuOpenRef.current || isTextInputFocused()) {
      return;
    }

    reset3DTilt();
    if (isExpandedRef.current && showHomeNotifications) {
      transientNotifRef.current = null;
      setTransientNotif(null);
      isNotifHoveredRef.current = false;
      setIsNotifHovered(false);
    }
    setIsExpanded(false);

    if (prefersReducedMotion) {
      finalizeNativeCollapse(transitionId);
      return;
    }

    if (watchdogTimerRef.current) {
      clearTimeout(watchdogTimerRef.current);
    }
    watchdogTimerRef.current = setTimeout(() => {
      if (
        transitionIdRef.current === transitionId &&
        !pointerInsideRef.current &&
        !contextMenuOpenRef.current
      ) {
        finalizeNativeCollapse(transitionId);
      }
    }, 480);
  };

  // Immediate 3D visual expansion on pointer enter
  const handleMouseEnter = () => {
    if (dropTrayOpenRef.current) return;
    pointerInsideRef.current = true;
    const currentTransitionId = ++transitionIdRef.current;

    if (collapseGraceTimerRef.current) {
      clearTimeout(collapseGraceTimerRef.current);
      collapseGraceTimerRef.current = null;
    }
    if (notifHoverGraceTimerRef.current) {
      clearTimeout(notifHoverGraceTimerRef.current);
      notifHoverGraceTimerRef.current = null;
    }
    if (watchdogTimerRef.current) {
      clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    if (autoExpandTimerRef.current) {
      clearTimeout(autoExpandTimerRef.current);
      autoExpandTimerRef.current = null;
    }
    if (autoHideRetractTimerRef.current) {
      clearTimeout(autoHideRetractTimerRef.current);
      autoHideRetractTimerRef.current = null;
    }
    if (autoHideExpandTimerRef.current) {
      clearTimeout(autoHideExpandTimerRef.current);
      autoHideExpandTimerRef.current = null;
    }

    // If auto-hidden as a top line, wake up into the compact pill after the configured hover delay,
    // then transition smoothly into normal hover expansion if the user keeps hovering.
    if (isAutoHiddenRef.current && !isExpandedRef.current && !transientNotifRef.current) {
      if (autoHideShowTimerRef.current) {
        clearTimeout(autoHideShowTimerRef.current);
      }
      const wakeDelayMs = Math.max(0, configRef.current.autoHideShowDelayMs ?? 150);
      autoHideShowTimerRef.current = setTimeout(() => {
        autoHideShowTimerRef.current = null;
        if (!pointerInsideRef.current || isExpandedRef.current || dropTrayOpenRef.current) {
          return;
        }
        isAutoHiddenRef.current = false;
        setIsAutoHidden(false);
        const pillState = isDualCompactRef.current ? "compact_dual" : "compact";
        nativeStateRef.current = pillState;
        ipc.setIslandState(pillState).catch(() => {});

        const isInteractiveCompact =
          timerRemainingSecs > 0 ||
          callDurationSecs !== null ||
          Boolean(privacyState?.cameraActive || privacyState?.microphoneActive);
        if (configRef.current.expandTrigger !== "click" && !isInteractiveCompact) {
          autoHideExpandTimerRef.current = setTimeout(() => {
            autoHideExpandTimerRef.current = null;
            if (
              pointerInsideRef.current &&
              !isAutoHiddenRef.current &&
              !dropTrayOpenRef.current &&
              !transientNotifRef.current &&
              utilityAlertRef.current?.kind !== "timer_done"
            ) {
              setIsClosing(false);
              setIsExpanded(true);
              if (nativeStateRef.current !== "expanded") {
                nativeStateRef.current = "expanded";
                ipc.setIslandState("expanded").catch(() => {});
              }
            }
          }, 420);
        }
      }, wakeDelayMs);
      return;
    }

    // Hotfix 1: If transient notification preview is active, hover semi-expands the notification pill itself
    // and unlocks the "notification_hover" GDI region so bottom Open/View/Dismiss buttons are 100% clickable!
    if (transientNotifRef.current && !isExpandedRef.current) {
      isNotifHoveredRef.current = true;
      setIsNotifHovered(true);
      if (nativeStateRef.current !== "notification_hover") {
        nativeStateRef.current = "notification_hover";
        ipc.setIslandState("notification_hover").catch(() => {});
      }
      pauseNotificationExpiry();
      return;
    }

    // Hotfix 2: If Timer Completed celebration capsule is active, pause timer while hovered
    if (utilityAlertRef.current?.kind === "timer_done" && !isExpandedRef.current) {
      if (utilityTimerRef.current) {
        clearTimeout(utilityTimerRef.current);
        utilityTimerRef.current = null;
      }
      return;
    }

    // Expand trigger setting (Sub-Phase 6.2): if set to click, ignore hover enter
    if (configRef.current.expandTrigger === "click" && !isExpandedRef.current) {
      return;
    }

    // While timers are running, calls/meetings are active, or mic/cam is in use,
    // require an explicit click to expand so user can interact with compact buttons without hover jump
    const isInteractiveCompactActive =
      timerRemainingSecs > 0 ||
      callDurationSecs !== null ||
      Boolean(privacyState?.cameraActive || privacyState?.microphoneActive);

    if (isInteractiveCompactActive && !isExpandedRef.current) {
      return;
    }

    setIsClosing(false);
    setIsExpanded(true);

    if (nativeStateRef.current !== "expanded") {
      nativeStateRef.current = "expanded";
      ipc.setIslandState("expanded").catch((err) => {
        console.error("Failed to set native expanded state:", err);
        if (
          transitionIdRef.current === currentTransitionId &&
          !pointerInsideRef.current
        ) {
          nativeStateRef.current =
            transientNotifRef.current || notifQueueRef.current.length > 0
              ? "notification"
              : isDualCompactRef.current
              ? "compact_dual"
              : "compact";
        }
      });
    }
  };

  const handleMouseLeave = () => {
    if (dropTrayOpenRef.current) return;
    if (
      contextMenuOpenRef.current ||
      isPinnedExpandedRef.current ||
      showOnboardingRef.current
    ) {
      return;
    }

    pointerInsideRef.current = false;
    reset3DTilt();

    if (autoHideShowTimerRef.current) {
      clearTimeout(autoHideShowTimerRef.current);
      autoHideShowTimerRef.current = null;
    }
    if (autoHideExpandTimerRef.current) {
      clearTimeout(autoHideExpandTimerRef.current);
      autoHideExpandTimerRef.current = null;
    }

    // Keep the island open while typing in a Calendar/Shelf input,
    // but record pointerInsideRef = false so onBlurCapture can collapse afterward.
    if (isTextInputFocused()) {
      return;
    }

    // Hotfix 1: Grace period before collapsing hovered notification so moving cursor to bottom buttons never flickers
    if (transientNotifRef.current && !isExpandedRef.current) {
      if (notifHoverGraceTimerRef.current) {
        clearTimeout(notifHoverGraceTimerRef.current);
      }
      notifHoverGraceTimerRef.current = setTimeout(() => {
        if (pointerInsideRef.current || !transientNotifRef.current || isExpandedRef.current) {
          return;
        }
        isNotifHoveredRef.current = false;
        setIsNotifHovered(false);
        setMeasuredNotifHeight(null);
        setTimeout(() => {
          if (
            !isNotifHoveredRef.current &&
            transientNotifRef.current &&
            !isExpandedRef.current
          ) {
            nativeStateRef.current = "notification";
            ipc.setIslandState("notification").catch(() => {});
          }
        }, 250);
        scheduleNotificationExpiry(notificationRemainingMsRef.current);
      }, 220);
      return;
    }

    // Hotfix 2: If Timer Completed celebration capsule was hovered, always restart auto-revert countdown on leave!
    if (utilityAlertRef.current?.kind === "timer_done" && !isExpandedRef.current) {
      if (utilityTimerRef.current) {
        clearTimeout(utilityTimerRef.current);
      }
      utilityTimerRef.current = setTimeout(() => {
        dismissUtilityAlert();
      }, 3500);
      return;
    }

    if (collapseGraceTimerRef.current) {
      clearTimeout(collapseGraceTimerRef.current);
    }

    const currentTransitionId = ++transitionIdRef.current;

    collapseGraceTimerRef.current = setTimeout(() => {
      if (
        transitionIdRef.current !== currentTransitionId ||
        pointerInsideRef.current ||
        contextMenuOpenRef.current ||
        isPinnedExpandedRef.current
      ) {
        return;
      }
      triggerCollapse(currentTransitionId);
    }, 260);
  };

  const handleTransitionEnd = (e: React.TransitionEvent<HTMLDivElement>) => {
    if (contextMenuOpenRef.current) {
      return;
    }
    if (e.target !== islandRef.current) {
      return;
    }
    if (e.propertyName !== "width") {
      return;
    }
    if (
      !isExpanded &&
      !pointerInsideRef.current &&
      !transientNotifRef.current &&
      utilityAlertRef.current?.kind !== "timer_done"
    ) {
      finalizeNativeCollapse(transitionIdRef.current);
    }
  };

  const handleContextMenu = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    contextMenuOpenRef.current = true;
    reset3DTilt();

    if (collapseGraceTimerRef.current) {
      clearTimeout(collapseGraceTimerRef.current);
      collapseGraceTimerRef.current = null;
    }
    if (watchdogTimerRef.current) {
      clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    if (autoExpandTimerRef.current) {
      clearTimeout(autoExpandTimerRef.current);
      autoExpandTimerRef.current = null;
    }

    pointerInsideRef.current = true;
    setIsExpanded(true);
    if (nativeStateRef.current !== "expanded") {
      nativeStateRef.current = "expanded";
      try {
        await ipc.setIslandState("expanded");
      } catch (err) {
        console.error("Failed to set native expanded state before menu:", err);
      }
    }

    try {
      const isCursorInside = await ipc.showContextMenu();
      if (!isCursorInside) {
        pointerInsideRef.current = false;
        if (collapseGraceTimerRef.current) {
          clearTimeout(collapseGraceTimerRef.current);
        }
        const currentTransitionId = ++transitionIdRef.current;
        collapseGraceTimerRef.current = setTimeout(() => {
          if (
            transitionIdRef.current !== currentTransitionId ||
            pointerInsideRef.current ||
            contextMenuOpenRef.current
          ) {
            return;
          }
          triggerCollapse(currentTransitionId);
        }, 280);
      } else {
        pointerInsideRef.current = true;
      }
    } catch (err) {
      console.error("Failed to show native context menu:", err);
    } finally {
      contextMenuOpenRef.current = false;
    }
  };

  // Section scroll handler between Home, Calendar, and Hardware Monitor
  const handleWheel = (e: React.WheelEvent) => {
    if (!isExpanded || showFileShelf || showHomeNotifications || isTextInputFocused()) return;
    // Do not hijack wheel scrolling when the pointer is over an inner scrollable list (e.g. Calendar tasks)
    let node = e.target as HTMLElement | null;
    while (node && node !== islandRef.current) {
      if (node.scrollHeight > node.clientHeight + 2) {
        const overflowY = window.getComputedStyle(node).overflowY;
        if (overflowY === "auto" || overflowY === "scroll") {
          return;
        }
      }
      node = node.parentElement;
    }
    const now = Date.now();
    if (now - lastScrollTimeRef.current < 210) return;
    if (Math.abs(e.deltaY) < 10) return;

    if (e.deltaY > 0) {
      setActiveSection((prev) => {
        if (prev < dynamicSections.length - 1) {
          sectionNavDirRef.current = 1;
          lastScrollTimeRef.current = now;
          return prev + 1;
        }
        return prev;
      });
    } else if (e.deltaY < 0) {
      setActiveSection((prev) => {
        if (prev > 0) {
          sectionNavDirRef.current = -1;
          lastScrollTimeRef.current = now;
          return prev - 1;
        }
        return prev;
      });
    }
  };

  // Reminder and Productivity handlers
  const loadReminders = async () => {
    try {
      const items = await ipc.getReminders();
      setReminders(items);
    } catch (e) {
      console.error("Failed to load reminders:", e);
    }
  };

  const handleAddReminder = async (customCat?: string): Promise<void> => {
    if (!newReminderTitle.trim()) return;
    try {
      const dueMs = selectedCalendarDate.getTime();
      const cat = customCat || newReminderCategory || "task";
      await ipc.addReminder(
        newReminderTitle.trim(),
        dueMs,
        cat,
        "local"
      );
      setNewReminderTitle("");
      await loadReminders();
    } catch (err) {
      console.error("Failed to add reminder:", err);
      throw err;
    }
  };

  const handleToggleReminder = async (id: string) => {
    try {
      await ipc.toggleReminder(id);
      await loadReminders();
    } catch (err) {
      console.error("Failed to toggle reminder:", err);
    }
  };

  const handleDeleteReminder = async (id: string) => {
    try {
      await ipc.deleteReminder(id);
      await loadReminders();
    } catch (err) {
      console.error("Failed to delete reminder:", err);
    }
  };

  // Media command handlers with mutual exclusion
  const handleMediaCommand = async (command: string) => {
    if (isMediaCommandPendingRef.current) return;
    isMediaCommandPendingRef.current = true;
    setIsMediaCommandPending(true);
    try {
      await ipc.sendMediaCommand(command, pinnedSource);
    } catch (err) {
      console.error(`Media command ${command} failed or timed out:`, err);
    } finally {
      isMediaCommandPendingRef.current = false;
      setIsMediaCommandPending(false);
    }
  };

  const handleTogglePin = async () => {
    if (!mediaSession || isMediaCommandPendingRef.current) return;
    isMediaCommandPendingRef.current = true;
    setIsMediaCommandPending(true);
    const nextPin = mediaSession.is_pinned ? null : mediaSession.source_id;
    setPinnedSource(nextPin);
    try {
      await ipc.pinMediaSource(nextPin);
    } catch (err) {
      console.error("Pin media source failed or timed out:", err);
    } finally {
      isMediaCommandPendingRef.current = false;
      setIsMediaCommandPending(false);
    }
  };

  const handleSeekPointerDown = (e: React.PointerEvent<HTMLInputElement>) => {
    e.stopPropagation();
    const duration = mediaSession?.timeline?.duration_secs ?? 0;
    if (!mediaSession?.controls.can_seek || duration <= 0) return;
    isDraggingRef.current = true;
    setIsDragging(true);
    const val = parseFloat(e.currentTarget.value);
    dragPosRef.current = val;
    setDragPos(val);
  };

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    dragPosRef.current = val;
    setDragPos(val);
  };

  const handleSeekCommit = async (valToCommit: number) => {
    isDraggingRef.current = false;
    setIsDragging(false);

    const duration = mediaSession?.timeline?.duration_secs ?? 0;
    if (!mediaSession?.controls.can_seek || duration <= 0) return;

    pendingSeekPosRef.current = valToCommit;
    setPendingSeekPos(valToCommit);

    if (seekTimeoutRef.current) {
      clearTimeout(seekTimeoutRef.current);
    }
    seekTimeoutRef.current = setTimeout(() => {
      if (pendingSeekPosRef.current !== null) {
        pendingSeekPosRef.current = null;
        setPendingSeekPos(null);
      }
    }, 2500);

    try {
      const updated = await ipc.seekMedia(valToCommit, pinnedSource);
      if (updated?.timeline) {
        lastServerPosRef.current = updated.timeline.position_secs;
        lastServerTsRef.current = Date.now();
        if (Math.abs(updated.timeline.position_secs - valToCommit) <= 2.5) {
          pendingSeekPosRef.current = null;
          setPendingSeekPos(null);
          if (seekTimeoutRef.current) {
            clearTimeout(seekTimeoutRef.current);
            seekTimeoutRef.current = null;
          }
        }
        setMediaSession(updated);
      }
    } catch (err) {
      console.error("Seek failed or timed out:", err);
      pendingSeekPosRef.current = null;
      setPendingSeekPos(null);
      if (seekTimeoutRef.current) {
        clearTimeout(seekTimeoutRef.current);
        seekTimeoutRef.current = null;
      }
    }
  };

  const handleSeekPointerUp = (e: React.PointerEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (!isDraggingRef.current) return;
    handleSeekCommit(parseFloat(e.currentTarget.value));
  };

  const handleSeekPointerCancel = (e: React.PointerEvent<HTMLInputElement>) => {
    e.stopPropagation();
    isDraggingRef.current = false;
    setIsDragging(false);
    pendingSeekPosRef.current = null;
    setPendingSeekPos(null);
    if (seekTimeoutRef.current) {
      clearTimeout(seekTimeoutRef.current);
      seekTimeoutRef.current = null;
    }
  };

  const handleSeekKeyUp = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (
      [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
        "PageUp",
        "PageDown",
      ].includes(e.key)
    ) {
      handleSeekCommit(parseFloat(e.currentTarget.value));
    }
  };

  const formatTime = (date: Date) => {
    const is12h = config.timeFormat === "12h";
    let hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, "0");

    if (is12h) {
      const ampm = hours >= 12 ? "PM" : "AM";
      hours = hours % 12 || 12;
      return { timeStr: `${hours}:${minutes}`, ampm };
    }
    return {
      timeStr: `${String(hours).padStart(2, "0")}:${minutes}`,
      ampm: "",
    };
  };

  const formatDate = (date: Date) => {
    return date.toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
  };

  const formatRelativeTime = (timestampMs: number) => {
    const diffSec = Math.floor((Date.now() - timestampMs) / 1000);
    if (diffSec < 10) return "Just now";
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    return `${diffHr}h ago`;
  };

  const clearTransientNotification = (dismissedId?: number) => {
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    notificationDeadlineMsRef.current = null;
    notificationRemainingMsRef.current = 0;
    if (notifHoverGraceTimerRef.current) {
      clearTimeout(notifHoverGraceTimerRef.current);
      notifHoverGraceTimerRef.current = null;
    }
    if (dismissedId !== undefined) {
      notifQueueRef.current = notifQueueRef.current.filter((n) => n.id !== dismissedId);
    }
    transientNotifRef.current = null;
    setTransientNotif(null);
    isNotifHoveredRef.current = false;
    setIsNotifHovered(false);
    setMeasuredNotifHeight(null);
    setIsNotifEntering(false);
  };

  // Dismiss ONLY the floating toast preview (keeps the notification available inside Expanded Island)
  const handleDismissPreviewOnly = (id: number) => {
    notifQueueRef.current = notifQueueRef.current.filter((n) => n.id !== id);
    seenNotifIdsRef.current.add(id);
    if (transientNotifRef.current?.id === id) {
      playNextNotification();
    }
  };

  const handleDismissNotificationMessage = async (msgId: number) => {
    try {
      setNotificationSnapshot((prev) => {
        if (!prev) return null;
        const updated: NotificationItem[] = [];
        for (const group of prev.notifications) {
          const msgs = group.messages ?? [];
          if (msgs.some((m) => m.id === msgId)) {
            const remaining = msgs.filter((m) => m.id !== msgId);
            if (remaining.length > 0) {
              const newest = remaining[0];
              updated.push({
                ...group,
                id: newest.id,
                title: newest.title,
                body: newest.body,
                timestampMs: newest.timestampMs,
                isCritical: remaining.some((m) => m.isCritical),
                count: remaining.length,
                messages: remaining,
                underlyingIds: group.underlyingIds?.filter((uid) => uid !== msgId),
              });
            }
          } else if (group.id !== msgId) {
            updated.push(group);
          }
        }
        if (updated.length === 0) {
          setShowHomeNotifications(false);
          setMeasuredExpandedHeight(null);
        }
        return {
          ...prev,
          notifications: updated,
          totalCount: updated.length,
        };
      });
      await ipc.dismissNotificationMessage(msgId);
    } catch (err) {
      console.error("Failed to dismiss notification message:", err);
    }
  };

  const handleDismissNotification = async (id: number) => {
    try {
      notifQueueRef.current = notifQueueRef.current.filter((n) => n.id !== id);
      if (transientNotifRef.current?.id === id) {
        playNextNotification();
      }
      if (selectedNotifId === id) {
        setSelectedNotifId(null);
      }
      setNotificationSnapshot((prev) => {
        if (!prev) return null;
        const updated = prev.notifications.filter((n) => n.id !== id);
        if (updated.length === 0) {
          setShowHomeNotifications(false);
        }
        return {
          ...prev,
          notifications: updated,
          activeNotification:
            prev.activeNotification?.id === id ? null : prev.activeNotification,
          totalCount: Math.max(0, prev.totalCount - 1),
        };
      });

      await ipc.dismissNotification(id);
    } catch (err) {
      console.error("Failed to dismiss notification:", err);
    }
  };

  const handleClearAllNotifications = async () => {
    try {
      await ipc.clearAllNotifications();
      notifQueueRef.current = [];
      if (previewTimerRef.current) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      notificationDeadlineMsRef.current = null;
      notificationRemainingMsRef.current = 0;
      setMeasuredNotifHeight(null);
      setMeasuredExpandedHeight(null);
      setTransientNotif(null);
      setSelectedNotifId(null);
      setShowHomeNotifications(false);
      if (!pointerInsideRef.current && !isExpanded) {
        nativeStateRef.current = "compact";
        setTimeout(() => {
          if (
            !pointerInsideRef.current &&
            !isExpandedRef.current &&
            !transientNotifRef.current
          ) {
            ipc.setIslandState("compact").catch((e) => console.error(e));
          }
        }, 280);
      }
      setNotificationSnapshot((prev) =>
        prev
          ? {
              ...prev,
              notifications: [],
              activeNotification: null,
              totalCount: 0,
              overflowCount: 0,
            }
          : null
      );
    } catch (err) {
      console.error("Failed to clear notifications:", err);
    }
  };

  const handleViewNotification = (notif?: NotificationItem | null) => {
    const targetId = notif?.id ?? transientNotifRef.current?.id;
    clearTransientNotification(targetId);
    pointerInsideRef.current = true;
    setIsClosing(false);
    setSelectedNotifId(notif?.id ?? null);
    setActiveSection(0);
    setShowHomeNotifications(true);
    setIsExpanded(true);
    if (nativeStateRef.current !== "expanded") {
      nativeStateRef.current = "expanded";
      ipc.setIslandState("expanded").catch((err) => console.error(err));
    }
  };

  const handleOpenHome = () => {
    setActiveSection(0);
    setShowHomeNotifications(false);
    pointerInsideRef.current = true;
    setIsClosing(false);
    setIsExpanded(true);
    if (nativeStateRef.current !== "expanded") {
      nativeStateRef.current = "expanded";
      ipc.setIslandState("expanded").catch((err) => console.error(err));
    }
  };

  const timeDisplay = formatTime(currentTime);
  const resolvedThemeId =
    config.theme === "system" ? (systemIsLight ? "light" : "black") : config.theme;
  const baseThemeMeta = getThemeMeta(resolvedThemeId);

  const activeThemeMeta = useMemo(() => {
    if (config.adaptiveAlbumAccent && isMediaActive && albumAccentColor) {
      return {
        ...baseThemeMeta,
        color: albumAccentColor,
        accent: albumAccentColor,
        borderGlow: `${albumAccentColor}55`,
      };
    }
    return baseThemeMeta;
  }, [baseThemeMeta, config.adaptiveAlbumAccent, isMediaActive, albumAccentColor]);

  const displayNotif =
    (selectedNotifId !== null
      ? notificationSnapshot?.notifications.find(
          (n) => n.id === selectedNotifId
        ) ?? (transientNotif?.id === selectedNotifId ? transientNotif : null)
      : null) ||
    transientNotif ||
    (notificationSnapshot?.notifications &&
    notificationSnapshot.notifications.length > 0
      ? notificationSnapshot.notifications[0]
      : null);

  // Compact privacy status light (Camera=green icon, Mic=yellow icon, Both=both icons side-by-side)
  const getCompactPrivacyLight = () => {
    if (!config.showPrivacyIndicators || !privacyState) return null;
    const { cameraActive, microphoneActive } = privacyState;
    if (!cameraActive && !microphoneActive) return null;

    const camTitle = `Camera in use: ${privacyState.cameraApp || "Active"}`;
    const micTitle = `Microphone in use: ${privacyState.microphoneApp || "Active"}`;

    return (
      <span className="inline-flex items-center space-x-1 shrink-0">
        {cameraActive && (
          <span
            className="relative inline-flex items-center justify-center w-4 h-4 rounded-full shrink-0 animate-pulse"
            style={{
              backgroundColor: "#22c55e28",
              border: "1px solid #22c55eb3",
              boxShadow: "0 0 8px #22c55e80",
              color: "#22c55e",
            }}
            title={camTitle}
          >
            <svg
              className="w-2.5 h-2.5 shrink-0"
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path d="M4 7a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1.6l3.4-2.1a.8.8 0 0 1 1.2.7v9.6a.8.8 0 0 1-1.2.7L15 15.4V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z" />
            </svg>
          </span>
        )}
        {microphoneActive && (
          <span
            className="relative inline-flex items-center justify-center w-4 h-4 rounded-full shrink-0 animate-pulse"
            style={{
              backgroundColor: "#facc1528",
              border: "1px solid #facc15b3",
              boxShadow: "0 0 8px #facc1580",
              color: "#facc15",
            }}
            title={micTitle}
          >
            <svg
              className="w-2.5 h-2.5 shrink-0"
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zm-6 8a1 1 0 1 1 2 0 4 4 0 0 0 8 0 1 1 0 1 1 2 0 6 6 0 0 1-5 5.9V20h2a1 1 0 1 1 0 2H9a1 1 0 1 1 0-2h2v-3.1A6 6 0 0 1 6 11z" />
            </svg>
          </span>
        )}
      </span>
    );
  };

  const handleFreeMemory = async () => {
    try {
      const result = await ipc.freeUpMemory();
      return {
        freedMb: result.freedMb,
        trimmedProcesses: result.trimmedProcesses,
      };
    } catch (err) {
      console.error("Failed to boost available memory:", err);
      throw err;
    }
  };

  const getExpandedPrivacySentence = () => {
    if (!config.showPrivacyIndicators || !privacyState) return null;
    const { cameraActive, microphoneActive, cameraApp, microphoneApp } =
      privacyState;
    if (!cameraActive && !microphoneActive) return null;

    const cam = cameraApp?.trim();
    const mic = microphoneApp?.trim();

    if (cameraActive && microphoneActive) {
      if (cam && mic && cam.toLowerCase() === mic.toLowerCase()) {
        return `${cam} is using your camera and microphone`;
      }
      if (cam && mic) {
        return `${cam} (cam) & ${mic} (mic) active`;
      }
      return "Camera and microphone are in use";
    }

    if (cameraActive) {
      if (cam) return `${cam} is using your camera`;
      return "Camera is in use";
    }

    if (microphoneActive) {
      if (mic) return `${mic} is using your microphone`;
      return "Microphone is in use";
    }

    return null;
  };

  const expandedPrivacySentence = getExpandedPrivacySentence();

  // Compute 3D shell transform (combining Closing retract, Notification drop-expand-rewind, and resting state without text-blurring cursor tilt)
  const shellTransform = isClosing
    ? "translate3d(0, -18px, -55px) rotateX(42deg) scale3d(0.42, 0.14, 0.75)"
    : !isExpanded && transientNotif && config.notificationsEnabled
    ? isNotifEntering
      ? "translate3d(0, -10px, -12px) scale3d(0.82, 0.78, 0.92)"
      : "translate3d(0, 7px, 0) scale3d(1, 1, 1)"
    : "translate3d(0, 0, 0) scale3d(1, 1, 1)";

  const isReducedEffects =
    hardwareMetrics?.batterySaverActive === true ||
    hardwareMetrics?.osTransparencyEnabled === false;
  const effectiveTransparencyMode = isReducedEffects
    ? "solid"
    : config.transparencyMode || "glass";
  const surfaceAlpha =
    effectiveTransparencyMode === "solid"
      ? Math.max(0.88, (config.surfaceOpacity ?? 80) / 100)
      : (config.surfaceOpacity ?? 80) / 100;

  // Live Optical Desktop Backdrop (fetches screen capture from Rust backend)
  useEffect(() => {
    if (effectiveTransparencyMode === "solid" || isReducedEffects || isMediaBackdropActive) {
      lastBackdropHashRef.current = null;
      setLiveBackdropUrl(null);
      return;
    }

    let isMounted = true;
    const isActiveShell = isExpanded || Boolean(transientNotif) || dropTrayOpen;

    const intervalTime = isActiveShell ? 900 : 2200;
    let timer: number | null = null;
    const scheduleNextCapture = () => {
      if (!isMounted) return;
      const delay = document.hidden ? 3000 : intervalTime;
      timer = window.setTimeout(() => void fetchBackdrop(), delay);
    };
    const fetchBackdrop = async () => {
      if (!isMounted) return;
      if (typeof document !== "undefined" && document.hidden) {
        scheduleNextCapture();
        return;
      }
      try {
        const res = await invoke<{ dataUrl: string; avgLuminance: number; hash: string } | null>(
          "get_live_backdrop",
          { lastHash: lastBackdropHashRef.current }
        );
        if (isMounted && res?.dataUrl) {
          lastBackdropHashRef.current = res.hash;
          setLiveBackdropUrl((prev) => (prev !== res.dataUrl ? res.dataUrl : prev));
          setGlassTone((prev) => nextGlassTone(prev, res.avgLuminance));
        }
      } catch {
        // Silently handle if command unavailable
      } finally {
        scheduleNextCapture();
      }
    };

    void fetchBackdrop();
    return () => {
      isMounted = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    effectiveTransparencyMode,
    isReducedEffects,
    isMediaBackdropActive,
    isExpanded,
    transientNotif,
    dropTrayOpen,
    config.position,
  ]);

  // Auto-hide at top state machine: when enabled and idle, retract into a subtle top bar after autoHideDelaySec.
  const isUtilityAlertBlockingAutoHide = utilityAlert?.kind === "timer_done";
  useEffect(() => {
    if (autoHideRetractTimerRef.current) {
      clearTimeout(autoHideRetractTimerRef.current);
      autoHideRetractTimerRef.current = null;
    }

    const canAutoHideNow =
      Boolean(config.autoHideAtTop) &&
      !isExpanded &&
      !transientNotif &&
      !dropTrayOpen &&
      !showOnboarding &&
      !isUtilityAlertBlockingAutoHide &&
      !isMeetingSuppressed &&
      !contextMenuOpenRef.current &&
      !isPinnedExpandedRef.current;

    if (!canAutoHideNow) {
      if (autoHideShowTimerRef.current) {
        clearTimeout(autoHideShowTimerRef.current);
        autoHideShowTimerRef.current = null;
      }
      if (autoHideExpandTimerRef.current) {
        clearTimeout(autoHideExpandTimerRef.current);
        autoHideExpandTimerRef.current = null;
      }
      if (isAutoHiddenRef.current) {
        isAutoHiddenRef.current = false;
        setIsAutoHidden(false);
        if (!isExpanded && !transientNotif && !dropTrayOpen && !isMeetingSuppressed && !isUtilityAlertBlockingAutoHide) {
          const pillState = isDualCompactRef.current ? "compact_dual" : "compact";
          nativeStateRef.current = pillState;
          ipc.setIslandState(pillState).catch(() => {});
        }
      }
      return;
    }

    if (pointerInsideRef.current || isAutoHiddenRef.current) {
      return;
    }

    const hideDelayMs = Math.max(1, config.autoHideDelaySec ?? 3) * 1000;
    autoHideRetractTimerRef.current = setTimeout(() => {
      autoHideRetractTimerRef.current = null;
      if (
        !configRef.current.autoHideAtTop ||
        pointerInsideRef.current ||
        isExpandedRef.current ||
        transientNotifRef.current ||
        dropTrayOpenRef.current ||
        showOnboardingRef.current ||
        contextMenuOpenRef.current ||
        isPinnedExpandedRef.current ||
        utilityAlertRef.current?.kind === "timer_done"
      ) {
        return;
      }
      isAutoHiddenRef.current = true;
      setIsAutoHidden(true);
      nativeStateRef.current = "autohide_line";
      ipc.setIslandState("autohide_line").catch(() => {});
    }, hideDelayMs);

    return () => {
      if (autoHideRetractTimerRef.current) {
        clearTimeout(autoHideRetractTimerRef.current);
        autoHideRetractTimerRef.current = null;
      }
    };
  }, [
    config.autoHideAtTop,
    config.autoHideDelaySec,
    isExpanded,
    transientNotif,
    dropTrayOpen,
    showOnboarding,
    isUtilityAlertBlockingAutoHide,
    isMeetingSuppressed,
    isAutoHidden,
  ]);

  useEffect(() => {
    return () => {
      if (autoHideShowTimerRef.current) clearTimeout(autoHideShowTimerRef.current);
      if (autoHideRetractTimerRef.current) clearTimeout(autoHideRetractTimerRef.current);
      if (autoHideExpandTimerRef.current) clearTimeout(autoHideExpandTimerRef.current);
    };
  }, []);

  // Keep native GDI hit region synchronized with hovered notification state
  // so bottom Open / View / Dismiss buttons are 100% clickable even if hover
  // was triggered via onMouseMove or while cursor was already inside the pill.
  useEffect(() => {
    if (isExpanded || dropTrayOpen || !transientNotif || !config.notificationsEnabled) {
      return;
    }
    if (isNotifHovered) {
      pauseNotificationExpiry();
      if (nativeStateRef.current !== "notification_hover") {
        nativeStateRef.current = "notification_hover";
        ipc.setIslandState("notification_hover").catch(() => {});
      }
    }
  }, [isNotifHovered, isExpanded, dropTrayOpen, transientNotif, config.notificationsEnabled, pauseNotificationExpiry]);

  const isShowingAutoHideLine =
    isAutoHidden &&
    !isExpanded &&
    !dropTrayOpen &&
    !transientNotif &&
    utilityAlert?.kind !== "timer_done";

  const currentShellWidth = dropTrayOpen
    ? 760
    : isExpanded
    ? 416
    : transientNotif
    ? isNotifHovered
      ? 416
      : 344
    : utilityAlert?.kind === "timer_done"
    ? 316
    : isShowingAutoHideLine
    ? 96
    : compactPillWidth;

  const isExpandedNotificationsOpen =
    isExpanded && activeSection === 0 && showHomeNotifications && Boolean(displayNotif);

  const isExpandedShelfOpen =
    isExpanded && activeSection === 0 && showFileShelf;

  const currentShellHeight = dropTrayOpen
    ? lanShareSession
      ? 172
      : 164
    : isExpanded
    ? isExpandedShelfOpen
      ? measuredShelfHeight ?? 256
      : isExpandedNotificationsOpen && measuredExpandedHeight !== null
      ? measuredExpandedHeight
      : 186
    : transientNotif
    ? isNotifHovered
      ? measuredNotifHeight ?? 132
      : 64
    : utilityAlert?.kind === "timer_done"
    ? 56
    : isShowingAutoHideLine
    ? 5
    : utilityAlert
    ? 46
    : 40;

  const isGlassMode =
    effectiveTransparencyMode !== "solid" && !isReducedEffects && !isMediaBackdropActive;
  const activeGlassTone: GlassTone = isMediaBackdropActive && !dropTrayOpen ? "dark" : glassTone;

  const currentYOffset = (!isExpanded && !dropTrayOpen && transientNotif && config.notificationsEnabled && !isNotifEntering) ? 10 : 3;
  const currentXOffset = config.position === "top-left"
    ? 0
    : config.position === "top-right"
    ? 860 - currentShellWidth
    : (860 - currentShellWidth) / 2;

  return (
    <div
      onContextMenu={handleContextMenu}
      onWheel={handleWheel}
      onMouseLeave={() => {
        if (!isExpandedRef.current && pointerInsideRef.current && !isNotifHoveredRef.current && !dropTrayOpenRef.current) {
          handleMouseLeave();
        }
      }}
      className={`island-container orbit-stage-3d w-full h-full flex items-start ${config.position === "top-left" ? "justify-start" : config.position === "top-right" ? "justify-end" : "justify-center"} pt-[3px] overflow-clip select-none relative bg-transparent font-sans theme-${resolvedThemeId} orbit-font-${config.fontFamily || "inter"}`}
    >
      <div
        onMouseEnter={isShowingAutoHideLine ? handleMouseEnter : undefined}
        onMouseLeave={isShowingAutoHideLine ? handleMouseLeave : undefined}
        className={isShowingAutoHideLine ? "w-[124px] h-[16px] flex items-start justify-center cursor-pointer" : "contents"}
      >
      {/* Primary 3D Sculpted Island Shell */}
      <div
        ref={islandRef}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onBlurCapture={() => {
          // Once a focused input/textarea blurs, allow collapse if the pointer is already outside.
          setTimeout(() => {
            if (
              !isTextInputFocused() &&
              !pointerInsideRef.current &&
              !isPinnedExpandedRef.current &&
              !contextMenuOpenRef.current &&
              !showOnboardingRef.current &&
              !dropTrayOpenRef.current &&
              isExpandedRef.current
            ) {
              const currentTransitionId = ++transitionIdRef.current;
              if (collapseGraceTimerRef.current) clearTimeout(collapseGraceTimerRef.current);
              collapseGraceTimerRef.current = setTimeout(() => {
                if (
                  transitionIdRef.current === currentTransitionId &&
                  !pointerInsideRef.current &&
                  !isTextInputFocused() &&
                  !contextMenuOpenRef.current &&
                  !isPinnedExpandedRef.current
                ) {
                  triggerCollapse(currentTransitionId);
                }
              }, 260);
            }
          }, 0);
        }}
        onScroll={(e) => {
          if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
          if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
        }}
        onTransitionEnd={handleTransitionEnd}
        onClick={() => {
          if (
            !dropTrayOpen &&
            !isExpanded &&
            !transientNotif &&
            utilityAlert?.kind !== "timer_done"
          ) {
            if (isAutoHiddenRef.current) {
              if (autoHideShowTimerRef.current) {
                clearTimeout(autoHideShowTimerRef.current);
                autoHideShowTimerRef.current = null;
              }
              if (autoHideExpandTimerRef.current) {
                clearTimeout(autoHideExpandTimerRef.current);
                autoHideExpandTimerRef.current = null;
              }
              isAutoHiddenRef.current = false;
              setIsAutoHidden(false);
            }
            pointerInsideRef.current = true;
            setIsClosing(false);
            setIsExpanded(true);
            if (nativeStateRef.current !== "expanded") {
              nativeStateRef.current = "expanded";
              ipc.setIslandState("expanded").catch(() => {});
            }
          }
        }}
        style={{
          width: `${currentShellWidth}px`,
          height: `${currentShellHeight}px`,
          borderRadius: dropTrayOpen
            ? "24px"
            : isExpanded
            ? "26px"
            : transientNotif
            ? isNotifHovered
              ? "26px"
              : "28px"
            : utilityAlert?.kind === "timer_done"
            ? "28px"
            : isShowingAutoHideLine
            ? "999px"
            : "20px",
          borderColor:
            isShowingAutoHideLine
              ? "rgba(255, 255, 255, 0.45)"
              : utilityAlert?.kind === "timer_done"
              ? "rgba(251, 191, 36, 0.72)"
              : isMediaBackdropActive
              ? "rgba(96, 165, 250, 0.75)"
              : "var(--island-border)",
          boxShadow:
            isShowingAutoHideLine
              ? "0 0 12px color-mix(in srgb, var(--theme-accent) 70%, transparent)"
              : utilityAlert?.kind === "timer_done"
              ? "0 0 28px rgba(245, 158, 11, 0.55), inset 0 0 14px rgba(251, 191, 36, 0.25)"
              : isMediaBackdropActive
              ? "0 8px 32px rgba(0, 0, 0, 0.75), 0 0 28px rgba(59, 130, 246, 0.45), inset 0 0 22px rgba(59, 130, 246, 0.35)"
              : undefined,
          backgroundColor: isShowingAutoHideLine
            ? "var(--theme-accent)"
            : isMediaBackdropActive && !dropTrayOpen
            ? "#080b18"
            : !dropTrayOpen && isMediaActive && config.mediaBackgroundMode === "solid"
            ? "#11151d"
            : isExpanded || dropTrayOpen
            ? "var(--island-panel)"
            : "var(--island-pill)",
          opacity: isClosing || isMeetingSuppressed ? 0 : 1,
          pointerEvents: isMeetingSuppressed ? "none" : undefined,
          transform: shellTransform,
          // @ts-expect-error CSS custom property
          "--surface-alpha": surfaceAlpha,
          "--theme-accent": activeThemeMeta.accent,
          "--theme-accent-secondary": activeThemeMeta.accentSecondary,
          transition: prefersReducedMotion
            ? "none"
            : isClosing
            ? "transform 230ms cubic-bezier(0.32, 0, 0.67, 0), opacity 210ms ease-in"
            : dropTrayOpen
            ? "width 135ms ease-out, height 135ms ease-out, border-radius 140ms ease, border-color 120ms ease, background-color 120ms ease"
            : isExpanded
            ? "width 300ms cubic-bezier(0.22, 1, 0.36, 1), height 300ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 280ms ease, border-color 240ms ease, background-color 240ms ease, transform 160ms ease-out, opacity 220ms ease-out"
            : "height 260ms cubic-bezier(0.22, 1, 0.36, 1), width 280ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 240ms ease, border-color 220ms ease, background-color 220ms ease, box-shadow 260ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease-out",
        }}
        className={`orbit-shell-3d transparency-${effectiveTransparencyMode} ${
          isReducedEffects ? "orbit-reduced-effects" : ""
        } ${isGlassMode || isMediaBackdropActive ? `glass-tone-${activeGlassTone}` : ""} ${
          isMediaBackdropActive && !dropTrayOpen ? "orbit-media-active" : ""
        } ${isGlassMode && !liveBackdropUrl ? "orbit-glass-nocapture" : ""} relative overflow-clip select-none border ${
          isExpanded || dropTrayOpen ? "cursor-default" : "cursor-pointer"
        }`}
      >
        {/* Liquid glass: live refracted desktop + tone-aware scrim, sheen and specular rim */}
        {isGlassMode && (
          <GlassLayers
            mode={effectiveTransparencyMode as "glass" | "frosted" | "smoked"}
            tone={activeGlassTone}
            width={currentShellWidth}
            height={currentShellHeight}
            backdropUrl={liveBackdropUrl}
            offsetX={currentXOffset}
            offsetY={currentYOffset}
            visible={dropTrayOpen || !isMediaActive || config.mediaBackgroundMode === "cover"}
          />
        )}

        {/* Media Backdrop with Album Cover Art Blur */}
        {isMediaBackdropActive && !dropTrayOpen && (
          <div className="pointer-events-none absolute inset-0 rounded-[inherit] overflow-hidden z-[1]">
            {mediaSession?.track.thumbnail_base64 ? (
              <img
                src={mediaSession.track.thumbnail_base64}
                alt=""
                className="w-full h-full object-cover scale-110 blur-[8px] saturate-[1.7] contrast-[1.05] brightness-[1.03]"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-indigo-950 via-purple-950 to-slate-950" />
            )}
            {/* Ambient radial color glow behind scrim */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  "radial-gradient(ellipse 80% 75% at 65% 45%, color-mix(in srgb, var(--theme-accent) 24%, transparent) 0%, color-mix(in srgb, var(--theme-accent-secondary) 22%, transparent) 50%, transparent 80%)",
              }}
            />
            <div
              className="absolute inset-0 bg-gradient-to-b from-[#0f172a]/30 via-[#0f172a]/42 to-[#090d1d]/62"
              style={{
                boxShadow:
                  "inset 0 0 0 1.5px rgba(96, 165, 250, 0.72), inset 0 0 22px rgba(59, 130, 246, 0.35), inset 0 1.5px 2.5px rgba(255, 255, 255, 0.65)",
              }}
            />
          </div>
        )}

        {!dropTrayOpen && <>
        {/* COMPACT / INTERMEDIATE 3D CAPSULE LAYER */}
        {!isShowingAutoHideLine && (
        <CompactCapsule
          isExpanded={isExpanded}
          prefersReducedMotion={prefersReducedMotion}
          config={config}
          activeThemeMeta={activeThemeMeta}
          transientNotif={transientNotif}
          isNotifEntering={isNotifEntering}
          isNotifHovered={isNotifHovered}
          notificationRemainingMs={notificationRemainingMsRef.current}
          setIsNotifHovered={setIsNotifHovered}
          onViewNotification={handleViewNotification}
          onDismissNotification={handleDismissNotification}
          onDismissPreviewOnly={handleDismissPreviewOnly}
          onMeasuredNotifHeight={setMeasuredNotifHeight}
          isMediaActive={isMediaActive}
          mediaSession={mediaSession}
          timeDisplay={timeDisplay}
          privacyLight={getCompactPrivacyLight()}
          timerRemainingSecs={timerRemainingSecs}
          timerTotalSecs={timerTotalSecs}
          onStopTimer={stopTimer}
          utilityAlert={utilityAlert}
          weatherInfo={weatherInfo}
          isTimerPaused={isTimerPaused}
          timerLabel={timerLabel}
          onTogglePauseTimer={togglePauseTimer}
          onResetTimer={resetTimer}
          onStartTimer={startTimer}
          onDismissUtilityAlert={dismissUtilityAlert}
          hardwareMetrics={hardwareMetrics}
          callDurationSecs={callDurationSecs}
          onMeasuredCompactWidth={setMeasuredCompactWidth}
          audioSpectrum={audioSpectrum}
          onOpenHome={handleOpenHome}
          isLightGlass={activeGlassTone === "light" || resolvedThemeId === "light"}
        />
        )}

        {/* EXPANDED PANEL LAYER (416 x responsive height canvas) */}
        <div
          onScroll={(e) => {
            if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
            if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
          }}
          className={`absolute top-0 left-0 w-[416px] px-3 pt-2.5 pb-3.5 ${
            showFileShelf || isExpandedNotificationsOpen ? "pr-3" : "pr-6"
          } overflow-clip select-none z-[3]`}
          style={{
            height: `${
              isExpanded
                ? isExpandedShelfOpen
                  ? measuredShelfHeight ?? 256
                  : isExpandedNotificationsOpen && measuredExpandedHeight !== null
                  ? measuredExpandedHeight
                  : 186
                : 186
            }px`,
            opacity: isExpanded ? 1 : 0,
            visibility: isExpanded ? "visible" : "hidden",
            transform: isExpanded
              ? "none"
              : "translateY(6px) scale(0.96)",
            pointerEvents: isExpanded ? "auto" : "none",
            transition: prefersReducedMotion
              ? "none"
              : isExpanded
              ? "opacity 190ms ease-out 45ms, transform 260ms cubic-bezier(0.2, 1.12, 0.34, 1) 35ms, height 240ms ease-out, visibility 0ms linear 0ms"
              : "opacity 110ms ease-in 0ms, transform 150ms ease-in 0ms, visibility 0ms linear 120ms",
          }}
        >
          {/* First-Launch Skippable Guided Tour (Sub-Phase 8.1) */}
          {showOnboarding && (
            <OnboardingOverlay
              activeThemeMeta={activeThemeMeta}
              firstRun={!config.onboardingCompleted}
              onComplete={handleCompleteOnboarding}
            />
          )}

          {/* Floating mini privacy badge when scrolled to non-home sections */}
          {activeSection !== 0 && (privacyState?.cameraActive || privacyState?.microphoneActive) && (
            <div className="absolute right-3.5 top-2.5 z-40 flex items-center space-x-1.5 px-2 py-0.5 rounded-full bg-black/60 border border-white/10 shadow-sm backdrop-blur-md">
              {privacyState.cameraActive && (
                <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399] animate-pulse" title="Camera Active" />
              )}
              {privacyState.microphoneActive && (
                <span className="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_6px_#fbbf24] animate-pulse" title="Microphone Active" />
              )}
              {callDurationSecs !== null && (
                <span className="text-[9px] font-mono font-bold text-white/90 ml-0.5">
                  {Math.floor(callDurationSecs / 60)}:{String(callDurationSecs % 60).padStart(2, "0")}
                </span>
              )}
            </div>
          )}

          {/* Section Indicator Rail on the right edge (hidden inside Shelf & Notifications views) */}
          {!showFileShelf && !isExpandedNotificationsOpen && dynamicSections.length > 1 && (
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex flex-col items-center space-y-0.5 z-30">
              {dynamicSections.map((section, idx) => {
                const isActive = activeSection === idx;
                return (
                  <button
                    key={section.id}
                    type="button"
                    title={section.label}
                    onClick={(e) => {
                      e.stopPropagation();
                      sectionNavDirRef.current = idx >= activeSection ? 1 : -1;
                      setActiveSection(idx);
                    }}
                    className="w-3.5 h-3.5 flex items-center justify-center rounded-full outline-none focus:outline-none cursor-pointer group"
                    aria-label={section.label}
                  >
                    <span
                      className={`rounded-full transition-all duration-250 ${
                        isActive
                          ? "w-[5px] h-[13px] ring-1 ring-white/80 shadow-[0_0_4px_rgba(0,0,0,0.4)]"
                          : "w-[5px] h-[5px] bg-white/35 group-hover:bg-white/75 ring-1 ring-black/20 group-hover:scale-110"
                      }`}
                      style={{
                        backgroundColor: isActive
                          ? "var(--island-text, #ffffff)"
                          : undefined,
                        boxShadow: isActive
                          ? `0 0 6px ${activeThemeMeta.accent || "#ffffff"}, 0 1px 2px rgba(0,0,0,0.5)`
                          : "0 0.5px 1.5px rgba(0,0,0,0.3)",
                      }}
                    />
                  </button>
                );
              })}
            </div>
          )}

          {/* Flat 2D Section Stage (renders only active section so hidden sections never steal clicks or scroll-shift inputs) */}
          <div className="relative w-full h-full overflow-clip">
            {dynamicSections.map((section, sectionIdx) => {
              const isCurrent = sectionIdx === activeSection;
              if (!isCurrent) return null;
              return (
                <div
                  key={section.id}
                  className={
                    prefersReducedMotion
                      ? "w-full h-full"
                      : sectionNavDirRef.current >= 0
                      ? "w-full h-full orbit-section-enter-down"
                      : "w-full h-full orbit-section-enter-up"
                  }
                >
                  {section.id === "home" && (
                    <HomeSection
                      config={config}
                      activeThemeMeta={activeThemeMeta}
                      showHomeNotifications={showHomeNotifications}
                      setShowHomeNotifications={setShowHomeNotifications}
                      setSelectedNotifId={setSelectedNotifId}
                      displayNotif={displayNotif}
                      notificationSnapshot={notificationSnapshot}
                      onDismissNotification={handleDismissNotification}
                      onDismissNotificationMessage={handleDismissNotificationMessage}
                      onClearAllNotifications={handleClearAllNotifications}
                      onViewNotification={handleViewNotification}
                      onMeasuredExpandedHeight={setMeasuredExpandedHeight}
                      formatRelativeTime={formatRelativeTime}
                      isMediaActive={isMediaActive}
                      mediaSession={mediaSession}
                      isMediaCommandPending={isMediaCommandPending}
                      onTogglePin={handleTogglePin}
                      onMediaCommand={handleMediaCommand}
                      isDragging={isDragging}
                      dragPos={dragPos}
                      pendingSeekPos={pendingSeekPos}
                      lastServerPos={lastServerPosRef.current}
                      lastServerTs={lastServerTsRef.current}
                      onSeekPointerDown={handleSeekPointerDown}
                      onSeekChange={handleSeekChange}
                      onSeekPointerUp={handleSeekPointerUp}
                      onSeekPointerCancel={handleSeekPointerCancel}
                      onSeekKeyUp={handleSeekKeyUp}
                      formatSeconds={formatSeconds}
                      timeDisplay={timeDisplay}
                      formattedDate={formatDate(currentTime)}
                      expandedPrivacySentence={expandedPrivacySentence}
                      privacyState={privacyState}
                      timerRemainingSecs={timerRemainingSecs}
                      timerTotalSecs={timerTotalSecs}
                      onStartTimer={startTimer}
                      onStopTimer={stopTimer}
                      isTimerPaused={isTimerPaused}
                      timerLabel={timerLabel}
                      onPauseTimer={pauseTimer}
                      onResumeTimer={resumeTimer}
                      onResetTimer={resetTimer}
                      onChangeTimerLabel={setTimerLabel}
                      shelfItems={shelfItems}
                      showFileShelf={showFileShelf}
                      setShowFileShelf={setShowFileShelf}
                      onRefreshShelf={() => ipc.getShelfItems().then(setShelfItems)}
                      onMeasuredShelfHeight={setMeasuredShelfHeight}
                      callDurationSecs={callDurationSecs}
                      audioSpectrum={audioSpectrum}
                      todayNextEvent={todayNextEvent}
                      onOpenCalendarSection={() => {
                        const calIdx = dynamicSections.findIndex((s) => s.id === "calendar");
                        setActiveSection(calIdx >= 0 ? calIdx : 1);
                      }}
                      showTimerOverlay={showTimerOverlay}
                      setShowTimerOverlay={setShowTimerOverlay}
                      homeSubView={homeSubView}
                      setHomeSubView={setHomeSubView}
                      isLightGlass={activeGlassTone === "light" || resolvedThemeId === "light"}
                    />
                  )}
                  {section.id === "multitask" && (
                    <MultiTaskSection
                      activeThemeMeta={activeThemeMeta}
                      isMediaActive={isMediaActive}
                      mediaSession={mediaSession}
                      onMediaCommand={handleMediaCommand}
                      onOpenMediaHome={() => {
                        setActiveSection(0);
                      }}
                      privacyState={privacyState}
                      callDurationSecs={callDurationSecs}
                      timerRemainingSecs={timerRemainingSecs}
                      isTimerPaused={isTimerPaused}
                      timerLabel={timerLabel}
                      onStartTimer={startTimer}
                      onPauseTimer={pauseTimer}
                      onResumeTimer={resumeTimer}
                      onStopTimer={stopTimer}
                      shelfItems={shelfItems}
                      onOpenShelf={() => {
                        setActiveSection(0);
                        setShowFileShelf(true);
                      }}
                      todayNextEvent={todayNextEvent}
                      onOpenCalendarSection={() => {
                        const calIdx = dynamicSections.findIndex((s) => s.id === "calendar");
                        setActiveSection(calIdx >= 0 ? calIdx : 1);
                      }}
                      formatSeconds={formatSeconds}
                    />
                  )}
                  {section.id === "calendar" && (
                    <CalendarSection
                      activeThemeMeta={activeThemeMeta}
                      calendarMonth={calendarMonth}
                      setCalendarMonth={setCalendarMonth}
                      selectedCalendarDate={selectedCalendarDate}
                      setSelectedCalendarDate={setSelectedCalendarDate}
                      reminders={reminders}
                      newReminderTitle={newReminderTitle}
                      setNewReminderTitle={setNewReminderTitle}
                      onAddReminder={handleAddReminder}
                      onToggleReminder={handleToggleReminder}
                      onDeleteReminder={handleDeleteReminder}
                      onImportCalendar={async () => {
                        try {
                          await ipc.pickAndImportCalendar("academic");
                          const updated = await ipc.getReminders();
                          setReminders(updated);
                        } catch (err) {
                          console.error("Failed to import calendar:", err);
                        }
                      }}
                      onRefreshReminders={loadReminders}
                    />
                  )}
                  {section.id === "hardware" && (
                    <HardwareSection
                      activeThemeMeta={activeThemeMeta}
                      hardwareMetrics={hardwareMetrics}
                      showSystemUtilityStatus={config.showSystemUtilityStatus}
                      formatNetworkSpeed={formatNetworkSpeed}
                      onFreeMemory={handleFreeMemory}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
        </>}
        {dropTrayOpen && (
          <FileDropTray
            fileCount={dropCount}
            webDropSummary={webDropSummary}
            storageMode={config.shelfStorageMode}
            pinnedDestinations={config.pinnedDestinations}
            selected={dropTarget}
            message={dropBusy ? "Working on your files…" : dropMessage}
            error={dropError}
            lanShareSession={lanShareSession}
            scrollRef={dropScrollRef}
            onSelect={(action) => {
              dropTargetRef.current = action;
              setDropTarget(action);
            }}
            onClose={() => {
              if (dropBusyRef.current) return;
              dropTrayOpenRef.current = false;
              setDropTrayOpen(false);
              setLanShareSession(null);
              ipc.stopLanShare().catch(() => {});
              pointerInsideRef.current = false;
              nativeStateRef.current = "compact";
              ipc.setIslandState("compact").catch(() => {});
            }}
          />
        )}
      </div>
      </div>
    </div>
  );
};
