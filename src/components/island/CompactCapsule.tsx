import React, { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BatteryLow,
  BatteryWarning,
  Bluetooth,
  BluetoothOff,
  Check,
  Copy,
  ExternalLink,
  Leaf,
  MapPin,
  Plane,
  Radio,
  Wifi,
  WifiOff,
  X,
  Zap,
  ZapOff,
} from "lucide-react";
import { AppConfig } from "../../core/types/config";
import { ThemeMeta } from "../../core/theme";
import { MediaSessionSnapshot, AudioSpectrumState } from "../../core/types/media";
import { formatActivationOutcome, NotificationItem } from "../../core/types/notifications";
import { HardwareMetrics } from "../../core/types/hardware";
import { NotificationBrandIcon } from "./NotificationBrandIcon";
import { ipc } from "../../core/ipc/client";
import { resolveCompactRightSlot } from "../../core/utils/compactSlot";
import {
  extractLinks,
  extractOtpCode,
  getAppHeadingColor,
} from "../../core/utils/notificationFormatting";

export interface WeatherGlance {
  tempC: number;
  tempF: number;
  conditionCode: "clear" | "partly_cloudy" | "cloudy" | "rain" | "snow" | "storm";
  label: string;
}

export interface SystemUtilityAlert {
  kind:
    | "charger_on"
    | "charger_off"
    | "battery_low"
    | "battery_critical"
    | "battery_saver_on"
    | "battery_saver_off"
    | "wifi_on"
    | "wifi_off"
    | "bt_on"
    | "bt_off"
    | "hotspot_on"
    | "hotspot_off"
    | "airplane_on"
    | "airplane_off"
    | "location_on"
    | "location_off"
    | "call_activity"
    | "timer_done"
    | "download_done"
    | "stealth_on"
    | "stealth_off"
    | "event_due";
  label: string;
  detail: string;
  color: string;
}

interface CompactCapsuleProps {
  isExpanded: boolean;
  prefersReducedMotion: boolean;
  config: AppConfig;
  activeThemeMeta: ThemeMeta;
  transientNotif: NotificationItem | null;
  isNotifEntering: boolean;
  isNotifHovered: boolean;
  notificationRemainingMs?: number;
  setIsNotifHovered: (hovered: boolean) => void;
  onViewNotification: (notif: NotificationItem) => void;
  onDismissNotification: (id: number) => void;
  onDismissPreviewOnly?: (id: number) => void;
  onMeasuredNotifHeight?: (height: number | null) => void;
  isMediaActive: boolean;
  mediaSession: MediaSessionSnapshot | null;
  timeDisplay: { timeStr: string; ampm: string };
  privacyLight: React.ReactNode;
  timerRemainingSecs?: number;
  timerTotalSecs?: number;
  onStopTimer?: () => void;
  utilityAlert?: SystemUtilityAlert | null;
  weatherInfo?: WeatherGlance | null;
  isTimerPaused?: boolean;
  timerLabel?: string;
  onTogglePauseTimer?: () => void;
  onResetTimer?: () => void;
  onStartTimer?: (durationSecs: number, label?: string) => void;
  onDismissUtilityAlert?: () => void;
  hardwareMetrics?: HardwareMetrics | null;
  callDurationSecs?: number | null;
  onMeasuredCompactWidth?: (width: number) => void;
  audioSpectrum?: AudioSpectrumState | null;
  onOpenHome?: () => void;
  isLightGlass?: boolean;
}

const formatTimerCountdown = (totalSecs: number) => {
  if (isNaN(totalSecs) || totalSecs <= 0) return "0:00";
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = Math.floor(totalSecs % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
};

const formatTransferByteSpeed = (bps: number): string => {
  if (bps >= 1024 * 1024) {
    return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
};

export const CompactCapsule: React.FC<CompactCapsuleProps> = ({
  isExpanded,
  prefersReducedMotion,
  config,
  activeThemeMeta,
  transientNotif,
  isNotifEntering,
  isNotifHovered,
  notificationRemainingMs = 0,
  setIsNotifHovered,
  onViewNotification,
  onDismissNotification,
  onDismissPreviewOnly,
  onMeasuredNotifHeight,
  isMediaActive,
  mediaSession,
  timeDisplay,
  privacyLight,
  timerRemainingSecs = 0,
  timerTotalSecs = 0,
  onStopTimer,
  utilityAlert = null,
  weatherInfo = null,
  isTimerPaused = false,
  timerLabel = "Focus",
  onTogglePauseTimer,
  onResetTimer,
  onStartTimer,
  onDismissUtilityAlert,
  hardwareMetrics = null,
  callDurationSecs = null,
  onMeasuredCompactWidth,
  audioSpectrum = null,
  onOpenHome,
  isLightGlass = false,
}) => {
  const [activationStatus, setActivationStatus] = useState<string | null>(null);
  const [copiedOtp, setCopiedOtp] = useState(false);
  const activationTimerRef = useRef<number | null>(null);

  const handleActivateNotification = (notifId: number) => {
    ipc
      .activateNotification(notifId)
      .then((outcome) => {
        setActivationStatus(formatActivationOutcome(outcome));
        if (activationTimerRef.current !== null) {
          window.clearTimeout(activationTimerRef.current);
        }
        activationTimerRef.current = window.setTimeout(() => setActivationStatus(null), 1800);
        if (outcome.kind !== "notFound") {
          onDismissNotification(notifId);
        }
      })
      .catch(() => {
        setActivationStatus("Couldn't find app");
        if (activationTimerRef.current !== null) {
          window.clearTimeout(activationTimerRef.current);
        }
        activationTimerRef.current = window.setTimeout(() => setActivationStatus(null), 1800);
      });
  };

  const isIncomingCall = Boolean(
    transientNotif &&
      /incoming call|voice call|video call|is calling|meeting started/i.test(
        `${transientNotif.title} ${transientNotif.body}`
      )
  );

  const isDownloading =
    config.networkActivityMode !== "off" &&
    (hardwareMetrics?.networkDownloadSpeedBps ?? 0) >= 250 * 1024;

  const isUploading =
    config.networkActivityMode !== "off" &&
    (hardwareMetrics?.networkUploadSpeedBps ?? 0) >= 150 * 1024;

  const compactContentRef = useRef<HTMLDivElement | null>(null);
  const lastReportedWidthRef = useRef<number>(0);
  const notifContentRef = useRef<HTMLDivElement | null>(null);
  const lastReportedNotifHeightRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (!onMeasuredNotifHeight) return;
    if (!transientNotif || !isNotifHovered || !config.notificationsEnabled || isExpanded) {
      if (lastReportedNotifHeightRef.current !== null) {
        lastReportedNotifHeightRef.current = null;
        onMeasuredNotifHeight(null);
      }
      return;
    }

    const measureNotif = () => {
      const el = notifContentRef.current;
      if (!el) return;
      const rawH = Math.ceil(el.scrollHeight) + 4;
      const clampedH = Math.max(112, Math.min(308, rawH));
      if (
        lastReportedNotifHeightRef.current === null ||
        Math.abs(lastReportedNotifHeightRef.current - clampedH) >= 2
      ) {
        lastReportedNotifHeightRef.current = clampedH;
        onMeasuredNotifHeight(clampedH);
      }
    };

    measureNotif();
    const el = notifContentRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => measureNotif());
    ro.observe(el);
    return () => ro.disconnect();
  }, [
    onMeasuredNotifHeight,
    transientNotif?.id,
    transientNotif?.body,
    transientNotif?.title,
    transientNotif?.count,
    isNotifHovered,
    config.notificationsEnabled,
    config.notificationPrivacyScope,
    isExpanded,
  ]);

  const hasTransientNotif = Boolean(transientNotif && config.notificationsEnabled);
  const hasUtilityAlert = Boolean(utilityAlert);
  const hasTimer = timerRemainingSecs > 0;

  useLayoutEffect(() => {
    if (!onMeasuredCompactWidth) return;
    // Force a fresh width sync whenever compact sub-mode switches (media <-> clock <-> utility <-> timer).
    lastReportedWidthRef.current = 0;
    let rafId: number | null = null;

    const measureAndReport = () => {
      const el = compactContentRef.current;
      if (!el) {
        rafId = window.requestAnimationFrame(measureAndReport);
        return;
      }
      // Use untransformed layout width (offsetWidth/scrollWidth) so 3D collapse transforms (scale(0.85) / rotateX) never clip content!
      const rawWidth = Math.ceil(Math.max(el.offsetWidth, el.scrollWidth));
      if (rawWidth <= 0) {
        rafId = window.requestAnimationFrame(measureAndReport);
        return;
      }

      const padding = 26; // 13px left + 13px right padding
      const finalWidth = Math.max(82, Math.min(336, rawWidth + padding));
      if (Math.abs(lastReportedWidthRef.current - finalWidth) >= 2) {
        lastReportedWidthRef.current = finalWidth;
        onMeasuredCompactWidth(finalWidth);
      }
    };

    measureAndReport();

    const el = compactContentRef.current;
    if (!el) {
      return () => {
        if (rafId !== null) window.cancelAnimationFrame(rafId);
      };
    }

    const ro = new ResizeObserver(() => {
      measureAndReport();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [
    onMeasuredCompactWidth,
    isExpanded,
    hasTransientNotif,
    hasUtilityAlert,
    hasTimer,
    timeDisplay.timeStr,
    timeDisplay.ampm,
    weatherInfo?.tempC,
    weatherInfo?.tempF,
    weatherInfo?.conditionCode,
    config.compactRightSlot,
    config.customRightText,
    config.customRightTextStyle,
    config.fontFamily,
    config.weatherUnit,
    hardwareMetrics?.screenRecordingActive,
    hardwareMetrics?.networkDownloadSpeedBps,
    hardwareMetrics?.networkUploadSpeedBps,
    Boolean(privacyLight),
    isMediaActive,
    mediaSession?.source_id,
    mediaSession?.playback_status,
    mediaSession?.track.title,
    mediaSession?.track.artist,
    timerRemainingSecs,
    utilityAlert?.kind,
    callDurationSecs,
    isDownloading,
    isUploading,
  ]);

  const renderCompactRightSlot = () => {
    const effectiveMode = resolveCompactRightSlot(config, Boolean(weatherInfo));

    switch (effectiveMode) {
      case "orbit_logo":
        return (
          <div
            className="flex items-center border-l border-white/15 pl-1.5 shrink-0"
            title="ORBIT Dynamic Island"
          >
            <svg
              className="w-4 h-4 shrink-0 transition-transform hover:scale-110"
              viewBox="0 0 24 24"
              fill="none"
              style={{ filter: `drop-shadow(0 0 6px ${activeThemeMeta.color})` }}
            >
              <circle cx="12" cy="12" r="6" fill="url(#orbit-emblem-grad)" />
              <ellipse
                cx="12"
                cy="12"
                rx="10"
                ry="3.4"
                stroke={activeThemeMeta.accent}
                strokeWidth="1.6"
                transform="rotate(-24 12 12)"
              />
              <defs>
                <radialGradient id="orbit-emblem-grad" cx="40%" cy="40%" r="65%">
                  <stop offset="0%" stopColor="#ffffff" />
                  <stop offset="55%" stopColor={activeThemeMeta.color} />
                  <stop offset="100%" stopColor="#090d16" />
                </radialGradient>
              </defs>
            </svg>
          </div>
        );

      case "windows_logo":
        return (
          <div
            className="flex items-center border-l border-white/15 pl-1.5 shrink-0"
            title="Windows 11"
          >
            <svg
              className="w-3.5 h-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              style={{ filter: "drop-shadow(0 0 5px rgba(56, 189, 248, 0.45))" }}
            >
              <rect x="2.5" y="2.5" width="8.5" height="8.5" rx="1" fill="#38bdf8" />
              <rect x="13" y="2.5" width="8.5" height="8.5" rx="1" fill="#0ea5e9" />
              <rect x="2.5" y="13" width="8.5" height="8.5" rx="1" fill="#0284c7" />
              <rect x="13" y="13" width="8.5" height="8.5" rx="1" fill="#38bdf8" />
            </svg>
          </div>
        );

      case "apple_logo":
        return (
          <div
            className="flex items-center border-l border-white/15 pl-1.5 shrink-0"
            title="Apple HIG"
          >
            <svg
              className="w-3.5 h-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="#f8fafc"
              style={{ filter: "drop-shadow(0 0 4px rgba(255, 255, 255, 0.35))" }}
            >
              <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.37c.62-.77 1.04-1.85.93-2.92-.93.04-2.07.63-2.73 1.4-.58.67-1.09 1.76-.95 2.81 1.04.08 2.12-.52 2.75-1.29z" />
            </svg>
          </div>
        );

      case "linux_logo":
        return (
          <div
            className="flex items-center border-l border-white/15 pl-1.5 shrink-0"
            title="Linux Tux"
          >
            <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none">
              <path
                d="M12 2C9.5 2 7.5 4 7.5 6.5V11C6.1 11.8 5 13.3 5 15.5C5 18 7 19.5 8 20C9 20.5 10 21 12 21C14 21 15 20.5 16 20C17 19.5 19 18 19 15.5C19 13.3 17.9 11.8 16.5 11V6.5C16.5 4 14.5 2 12 2Z"
                fill="#f8fafc"
              />
              <path
                d="M12 4C10.5 4 9.5 5 9.5 6.5V10.5H14.5V6.5C14.5 5 13.5 4 12 4Z"
                fill="#0f172a"
              />
              <ellipse cx="10.5" cy="7" rx="0.75" ry="1" fill="#ffffff" />
              <ellipse cx="13.5" cy="7" rx="0.75" ry="1" fill="#ffffff" />
              <polygon points="12,8 10.5,10 13.5,10" fill="#fbbf24" />
              <ellipse cx="12" cy="15" rx="3.5" ry="4.5" fill="#ffffff" />
              <path
                d="M7 21C8 22 10 22 10 21"
                stroke="#fbbf24"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              <path
                d="M14 21C14 22 16 22 17 21"
                stroke="#fbbf24"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </div>
        );

      case "custom_text":
        return (
          <div className="flex items-center border-l border-white/15 pl-1.5 shrink-0">
            <span
              className={`text-[9.5px] font-extrabold tracking-wider uppercase orbit-right-badge-${
                config.customRightTextStyle || "neon_glow"
              }`}
              style={{ "--badge-glow": activeThemeMeta.color } as React.CSSProperties}
            >
              {(config.customRightText || "ORBIT").slice(0, 5)}
            </span>
          </div>
        );

      case "custom_image":
        if (config.customRightImageBase64) {
          return (
            <div className="flex items-center border-l border-white/15 pl-1.5 shrink-0">
              <div className="w-5 h-5 rounded-full overflow-hidden orbit-well-3d border border-white/25 shrink-0">
                <img
                  src={config.customRightImageBase64}
                  alt="Custom Avatar"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          );
        }
        return (
          <div
            className="flex items-center border-l border-white/15 pl-1.5 shrink-0"
            title="ORBIT Dynamic Island"
          >
            <svg
              className="w-4 h-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              style={{ filter: `drop-shadow(0 0 6px ${activeThemeMeta.color})` }}
            >
              <circle cx="12" cy="12" r="6" fill="url(#orbit-emblem-grad)" />
              <ellipse
                cx="12"
                cy="12"
                rx="10"
                ry="3.4"
                stroke={activeThemeMeta.accent}
                strokeWidth="1.6"
                transform="rotate(-24 12 12)"
              />
            </svg>
          </div>
        );

      case "weather":
      default:
        if (
          (config.showWeather ||
            config.compactRightSlot === "weather" ||
            config.compactRightSlot === "smart") &&
          weatherInfo
        ) {
          return (
            <div
              className="flex items-center space-x-1 text-[11px] font-bold leading-none shrink-0 border-l border-white/20 pl-1.5"
              title={`${weatherInfo.label} (${weatherInfo.tempC}°C / ${weatherInfo.tempF}°F)`}
              style={{ color: "var(--island-muted)" }}
            >
              {weatherInfo.conditionCode === "rain" ||
              weatherInfo.conditionCode === "storm" ? (
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"
                    fill="#ffffff"
                  />
                  {weatherInfo.conditionCode === "storm" ? (
                    <path d="M11 15h3l-2 5 4-3h-3l2-4h-4z" fill="#fbbf24" />
                  ) : (
                    <>
                      <line
                        x1="8"
                        y1="21"
                        x2="7"
                        y2="23"
                        stroke="#38bdf8"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                      <line
                        x1="12"
                        y1="21"
                        x2="11"
                        y2="23"
                        stroke="#38bdf8"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                      <line
                        x1="16"
                        y1="21"
                        x2="15"
                        y2="23"
                        stroke="#38bdf8"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                    </>
                  )}
                </svg>
              ) : weatherInfo.conditionCode === "snow" ? (
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"
                    fill="#ffffff"
                  />
                  <circle cx="8" cy="22" r="1" fill="#bae6fd" />
                  <circle cx="12" cy="22" r="1" fill="#bae6fd" />
                  <circle cx="16" cy="22" r="1" fill="#bae6fd" />
                </svg>
              ) : weatherInfo.conditionCode === "partly_cloudy" ? (
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                  <circle cx="15.5" cy="8.5" r="4.5" fill="#fbbf24" />
                  <path
                    d="M17.5 13c-.34 0-.67.04-.98.11C15.63 10.74 13.52 9 11 9c-2.9 0-5.3 2.1-5.87 4.9C3.15 14.34 1.5 16.2 1.5 18.5 1.5 21 3.5 23 6 23h11.5c2.49 0 4.5-2.01 4.5-4.5S19.99 13 17.5 13z"
                    fill="#ffffff"
                  />
                </svg>
              ) : weatherInfo.conditionCode === "cloudy" ? (
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"
                    fill="#ffffff"
                  />
                </svg>
              ) : (
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                  <circle cx="12" cy="12" r="5" fill="#fde047" stroke="#fbbf24" strokeWidth="1" />
                  <path
                    d="M12 2v2.5m0 15V22M4.22 4.22l1.77 1.77m12.02 12.02l1.77 1.77M2 12h2.5m15 0H22M4.22 19.78l1.77-1.77m12.02-12.02l1.77-1.77"
                    stroke="#fbbf24"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              )}
              <span className="font-bold tabular-nums" style={{ color: "var(--island-text)" }}>
                {config.weatherUnit === "F" ? `${weatherInfo.tempF}°` : `${weatherInfo.tempC}°`}
              </span>
            </div>
          );
        }
        return null;
    }
  };

  return (
    <div
      className="absolute inset-0 flex items-center justify-between z-[3]"
      style={{
        opacity: isExpanded ? 0 : 1,
        visibility: isExpanded ? "hidden" : "visible",
        transform: isExpanded
          ? "translateY(-4px) scale(0.92)"
          : "none",
        pointerEvents: isExpanded ? "none" : "auto",
        transition: prefersReducedMotion
          ? "none"
          : isExpanded
          ? "opacity 110ms ease-out 0ms, transform 180ms ease-out 0ms, visibility 0ms linear 120ms"
          : "opacity 180ms ease-out 70ms, transform 240ms cubic-bezier(0.22, 1.18, 0.36, 1) 60ms, visibility 0ms linear 0ms",
      }}
    >
      {transientNotif && config.notificationsEnabled ? (() => {
        const headingColor = getAppHeadingColor(transientNotif, isLightGlass);
        const allowSmartContent = config.notificationPrivacyScope === "off";
        const detectedOtp = allowSmartContent
          ? extractOtpCode(transientNotif.title || "", transientNotif.body || "")
          : null;
        const detectedLinks = allowSmartContent
          ? extractLinks(transientNotif.body || transientNotif.title || "").slice(0, 2)
          : [];
        return (
        /* Intermediate Transient 3D Notification Capsule (Image 1 Default & Hover Redesign) */
        <div
          ref={notifContentRef}
          onClick={() => handleActivateNotification(transientNotif.id)}
          onMouseMove={() => {
            if (!isNotifHovered && setIsNotifHovered) {
              setIsNotifHovered(true);
            }
          }}
          className={`flex flex-col w-full ${
            isNotifHovered ? "justify-start gap-3 px-[18px] py-3.5" : "h-full justify-between px-3.5 py-2"
          } select-none relative cursor-pointer ${
            isNotifEntering ? "notification-content-enter" : ""
          }`}
        >
          {/* Top / Body Row */}
          <div
            className={`flex ${
              isNotifHovered ? "items-start" : "items-center"
            } w-full min-w-0 flex-1`}
          >
            <div className={isNotifHovered ? "mt-0.5 shrink-0" : "shrink-0"}>
              <NotificationBrandIcon
                notification={transientNotif}
                size="compact"
                fallbackColor={activeThemeMeta.accent}
              />
            </div>

            {/* Text Snippet */}
            <div
              className={`flex flex-col min-w-0 flex-1 leading-tight text-left pl-3 justify-center ${
                privacyLight ? "pr-2" : ""
              }`}
            >
              {config.notificationPrivacyScope !== "off" ? (
                <>
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span
                      className={`${
                        isNotifHovered ? "text-[14.5px]" : "text-[13px]"
                      } font-bold truncate`}
                      style={{ color: headingColor }}
                    >
                      {isIncomingCall ? "Incoming Call" : transientNotif.appName}
                    </span>
                    {isNotifHovered && (
                      <div className="flex items-center space-x-1.5 shrink-0">
                        <span
                          className="text-[11.5px] font-semibold truncate max-w-[125px]"
                          style={{ color: "var(--island-muted)" }}
                        >
                          {transientNotif.appName}
                        </span>
                        {transientNotif.count > 1 && (
                          <span className="text-[10.5px] px-1.5 py-0.5 rounded-full bg-white/15 border border-white/25 text-white font-bold tabular-nums">
                            +{transientNotif.count}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <span
                    className={`${
                      isNotifHovered
                        ? "text-[12.5px] whitespace-normal leading-relaxed mt-1.5"
                        : "text-[11.5px] truncate mt-0.5"
                    } font-normal`}
                    style={{ color: "var(--island-body, var(--island-text))" }}
                  >
                    New notification (hidden by Privacy Mode)
                  </span>
                </>
              ) : (
                <>
                  {/* Line 1: Bold Title left; App Name + +N pill on right ONLY when hovered */}
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center space-x-1.5 min-w-0">
                      <span
                        className={`${
                          isNotifHovered ? "text-[14.5px]" : "text-[13px]"
                        } font-bold ${isNotifHovered ? "leading-snug break-words" : "truncate"} transition-all duration-150`}
                        style={{ color: headingColor }}
                      >
                        {transientNotif.title || transientNotif.appName}
                      </span>
                      {isIncomingCall ? (
                        <span className="text-[8.5px] px-1.5 rounded-full bg-emerald-500/30 text-emerald-300 font-bold uppercase tracking-wider animate-pulse shrink-0">
                          Call
                        </span>
                      ) : (
                        transientNotif.isCritical && (
                          <span className="text-[8.5px] px-1 rounded bg-rose-500/30 text-rose-300 font-bold uppercase shrink-0">
                            Alert
                          </span>
                        )
                      )}
                    </div>
                    {isNotifHovered && (
                      <div className="flex items-center space-x-1.5 shrink-0">
                        <span
                          className="text-[11.5px] font-semibold truncate max-w-[130px]"
                          style={{ color: "var(--island-muted)" }}
                        >
                          {transientNotif.appName}
                        </span>
                        {(transientNotif.count > 1 || (transientNotif.messages?.length ?? 0) > 1) && (
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded-full bg-white/15 border border-white/25 font-bold tabular-nums"
                            style={{ color: "var(--island-text)" }}
                          >
                            +{Math.max(transientNotif.count, transientNotif.messages?.length ?? 1)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  {/* Line 2: 2-line preview when resting; full untruncated body when hovered */}
                  <div
                    className={`${
                      isNotifHovered
                        ? "text-[12.5px] whitespace-pre-wrap break-words leading-relaxed mt-1.5 max-h-[168px] overflow-y-auto pr-0.5 select-text"
                        : "text-[11.5px] line-clamp-2 leading-snug mt-0.5"
                    } font-normal transition-all duration-150`}
                    style={{ color: "var(--island-body, var(--island-text))" }}
                  >
                    {transientNotif.body || transientNotif.title}
                  </div>
                  {isNotifHovered && (detectedOtp || detectedLinks.length > 0) && (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      className="flex flex-wrap items-center gap-1.5 mt-2"
                    >
                      {detectedOtp && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigator.clipboard
                              ?.writeText(detectedOtp)
                              .then(() => {
                                setCopiedOtp(true);
                                window.setTimeout(() => setCopiedOtp(false), 1800);
                              })
                              .catch(() => {});
                          }}
                          className="px-2.5 py-1 rounded-full text-[11px] font-bold flex items-center space-x-1 border backdrop-blur-md transition-all cursor-pointer bg-emerald-500/20 border-emerald-400/55 text-emerald-200 hover:!bg-emerald-500/40 hover:!text-white"
                          title={`Copy OTP ${detectedOtp}`}
                        >
                          {copiedOtp ? (
                            <Check className="w-3 h-3" strokeWidth={2.4} />
                          ) : (
                            <Copy className="w-3 h-3" strokeWidth={2.2} />
                          )}
                          <span>{copiedOtp ? `Copied ${detectedOtp}` : `Copy OTP • ${detectedOtp}`}</span>
                        </button>
                      )}
                      {detectedLinks.map((link) => (
                        <button
                          key={link.url}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            ipc.openExternalUrl(link.url).catch(() => {});
                          }}
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center space-x-1 border backdrop-blur-md transition-all cursor-pointer bg-sky-500/20 border-sky-400/50 text-sky-200 hover:!bg-sky-500/40 hover:!text-white max-w-[175px]"
                          title={link.url}
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" strokeWidth={2.2} />
                          <span className="truncate">{link.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* Resting Progress Bar */}
              {!isNotifHovered && (
                <div className="w-full h-[2.5px] rounded-full bg-black/15 dark:bg-white/20 orbit-well-3d mt-1.5 overflow-hidden">
                  <div
                    key={transientNotif.id}
                    className="h-full rounded-full notification-progress-bar"
                    style={
                      {
                        backgroundColor: isIncomingCall ? "#10b981" : (activeThemeMeta.accent || "var(--theme-accent)"),
                        opacity: 0.95,
                        animationPlayState: "running",
                        "--notif-duration": `${
                          notificationRemainingMs ||
                          (config.notificationPreviewDurationSec || 4) * 1000
                        }ms`,
                      } as React.CSSProperties
                    }
                  />
                </div>
              )}
            </div>

            {/* Inline Privacy Indicator */}
            {privacyLight && (
              <div className="ml-auto pl-1.5 shrink-0 flex items-center">
                {privacyLight}
              </div>
            )}
          </div>

          {/* Bottom Hovered Action Row: [↗ View] ... [× Dismiss] */}
          {isNotifHovered && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="flex items-center justify-between w-full pt-2.5 mt-2 border-t border-white/15 shrink-0 relative z-30"
            >
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onViewNotification?.(transientNotif);
                  }}
                  className="px-4 py-1.5 rounded-full text-[12px] font-bold flex items-center space-x-1.5 backdrop-blur-md transition-all cursor-pointer border hover:!bg-sky-500/40 hover:!border-sky-300/85 hover:!text-white hover:shadow-[0_0_16px_rgba(56,189,248,0.55)]"
                  style={{
                    color: "var(--island-text)",
                    backgroundColor: "color-mix(in srgb, var(--theme-accent) 22%, rgba(15, 23, 42, 0.45))",
                    borderColor: "color-mix(in srgb, var(--theme-accent) 65%, transparent)",
                    boxShadow: "0 0 14px color-mix(in srgb, var(--theme-accent) 32%, transparent), inset 0 1px 0 rgba(255,255,255,0.22)",
                  }}
                  aria-label="View full notification in Expanded Island"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={2.3} />
                  <span>{activationStatus ?? "View"}</span>
                </button>
                {isIncomingCall && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleActivateNotification(transientNotif.id);
                    }}
                    className="px-3.5 py-1.5 rounded-full text-[11.5px] font-bold bg-emerald-500/30 text-emerald-100 border border-emerald-400/55 hover:bg-emerald-500/50 transition-all cursor-pointer backdrop-blur-md"
                    aria-label="Answer or Open Call window"
                  >
                    Answer / Open
                  </button>
                )}
              </div>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (onDismissPreviewOnly) {
                    onDismissPreviewOnly(transientNotif.id);
                  } else {
                    onDismissNotification(transientNotif.id);
                  }
                }}
                className="px-4 py-1.5 rounded-full text-[12px] font-semibold orbit-pill-badge-3d flex items-center space-x-1.5 backdrop-blur-md hover:!bg-rose-500/35 hover:!border-rose-400/80 hover:!text-rose-100 hover:shadow-[0_0_14px_rgba(244,63,94,0.45)] transition-all cursor-pointer"
                style={{ color: "var(--island-text)" }}
                aria-label="Dismiss popup"
              >
                <X className="w-3.5 h-3.5 opacity-85" strokeWidth={2.2} />
                <span>Dismiss</span>
              </button>
            </div>
          )}
        </div>
        );
      })() : utilityAlert ? (
        utilityAlert.kind === "timer_done" ? (
          /* Prominent Timer Completed Celebration */
          <div
            onClick={(e) => {
              e.stopPropagation();
              onDismissUtilityAlert?.();
            }}
            className="w-full h-full flex flex-col justify-between px-3 py-1.5 select-none relative cursor-pointer"
            style={{
              background:
                "radial-gradient(ellipse 80% 90% at 20% 50%, rgba(245, 158, 11, 0.24) 0%, transparent 75%)",
            }}
          >
            <div className="flex items-center justify-between w-full flex-1 min-w-0">
              <div className="flex items-center space-x-2.5 min-w-0 flex-1 mr-2">
                <div
                  className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 animate-bounce"
                  style={{
                    backgroundColor: "rgba(245, 158, 11, 0.25)",
                    border: "1.5px solid rgba(251, 191, 36, 0.8)",
                    boxShadow: "0 0 14px rgba(245, 158, 11, 0.65)",
                    color: "#fbbf24",
                  }}
                >
                  <svg
                    className="w-4 h-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                    <path d="M4 2C2.8 3.7 2 5.7 2 8" />
                    <path d="M22 8c0-2.3-.8-4.3-2-6" />
                  </svg>
                </div>
                <div className="flex flex-col min-w-0 leading-tight">
                  <span className="text-[12.5px] font-extrabold text-amber-300 tracking-tight truncate">
                    Time&apos;s Up! · Timer Done
                  </span>
                  <span className="text-[10.5px] font-semibold text-white/85 truncate mt-0.5">
                    {utilityAlert.label} finished
                  </span>
                </div>
              </div>

              <div className="flex items-center space-x-1.5 shrink-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDismissUtilityAlert?.();
                    onStartTimer?.(60);
                  }}
                  className="px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-amber-500/25 text-amber-200 border border-amber-400/45 hover:bg-amber-500/40 transition-colors cursor-pointer"
                  title="Add 1 minute"
                >
                  +1m
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDismissUtilityAlert?.();
                  }}
                  className="px-2 py-0.5 rounded-md text-[10.5px] font-semibold bg-white/15 text-white hover:bg-white/25 transition-colors cursor-pointer"
                  title="Dismiss timer alert"
                >
                  OK
                </button>
              </div>
            </div>

            {/* 6-Second Auto-Revert Progress Bar */}
            <div className="w-full h-[2.5px] rounded-full bg-black/15 dark:bg-white/20 orbit-well-3d mt-1 overflow-hidden shrink-0">
              <div
                className="h-full rounded-full notification-progress-bar"
                style={
                  {
                    backgroundColor: "#fbbf24",
                    opacity: 0.9,
                    "--notif-duration": "6000ms",
                  } as React.CSSProperties
                }
              />
            </div>
          </div>
        ) : (
          /* Upgraded Sleek 3D Compact Utility Pill */
          <div className="w-full h-full flex items-center justify-center px-3.5 select-none relative">
            <div
              ref={compactContentRef}
              className="inline-flex items-center space-x-2.5 min-w-0 shrink-0"
            >
              <div
                className="w-7 h-7 rounded-full flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: `${utilityAlert.color}26`,
                  border: `1.5px solid ${utilityAlert.color}88`,
                  boxShadow: `0 0 10px ${utilityAlert.color}40`,
                  color: utilityAlert.color,
                }}
              >
                {utilityAlert.kind === "charger_on" && <Zap className="w-4 h-4" strokeWidth={2.4} />}
                {utilityAlert.kind === "charger_off" && <ZapOff className="w-4 h-4" strokeWidth={2.4} />}
                {utilityAlert.kind === "battery_low" && <BatteryLow className="w-4 h-4" strokeWidth={2.4} />}
                {utilityAlert.kind === "battery_critical" && <BatteryWarning className="w-4 h-4 animate-pulse" strokeWidth={2.4} />}
                {(utilityAlert.kind === "battery_saver_on" || utilityAlert.kind === "battery_saver_off") && (
                  <Leaf className="w-4 h-4" strokeWidth={2.4} />
                )}
                {utilityAlert.kind === "wifi_on" && <Wifi className="w-4 h-4" strokeWidth={2.4} />}
                {utilityAlert.kind === "wifi_off" && <WifiOff className="w-4 h-4" strokeWidth={2.4} />}
                {utilityAlert.kind === "bt_on" && <Bluetooth className="w-4 h-4" strokeWidth={2.4} />}
                {utilityAlert.kind === "bt_off" && <BluetoothOff className="w-4 h-4" strokeWidth={2.4} />}
                {(utilityAlert.kind === "hotspot_on" || utilityAlert.kind === "hotspot_off") && (
                  <Radio className="w-4 h-4" strokeWidth={2.4} />
                )}
                {(utilityAlert.kind === "airplane_on" || utilityAlert.kind === "airplane_off") && (
                  <Plane className="w-4 h-4" strokeWidth={2.4} />
                )}
                {(utilityAlert.kind === "location_on" || utilityAlert.kind === "location_off") && (
                  <MapPin className="w-4 h-4" strokeWidth={2.4} />
                )}
                {utilityAlert.kind === "call_activity" && (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 16.92v3a2 2 0 0 1-2.18 2A19.8 19.8 0 0 1 3.09 5.18 2 2 0 0 1 5.08 3h3a2 2 0 0 1 2 1.72c.12.9.33 1.78.62 2.63a2 2 0 0 1-.45 2.11L9 10.71a16 16 0 0 0 4.29 4.29l1.25-1.25a2 2 0 0 1 2.11-.45c.85.29 1.73.5 2.63.62A2 2 0 0 1 22 16.92z" />
                  </svg>
                )}
                {utilityAlert.kind === "download_done" && (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                )}
                {utilityAlert.kind === "stealth_on" && (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                )}
                {utilityAlert.kind === "stealth_off" && (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
                {utilityAlert.kind === "event_due" && (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                    <line x1="16" y1="2" x2="16" y2="6" />
                    <line x1="8" y1="2" x2="8" y2="6" />
                    <line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                )}
              </div>
              <div className="flex flex-col min-w-0 leading-tight">
                <span className="text-[11.5px] font-bold leading-tight truncate" style={{ color: "var(--island-text)" }}>
                  {utilityAlert.label}
                </span>
                <span
                  className="text-[10px] font-semibold leading-tight truncate"
                  style={{ color: utilityAlert.color }}
                >
                  {utilityAlert.detail}
                </span>
              </div>
              {privacyLight && (
                <div
                  className="flex items-center justify-center shrink-0 pl-1.5 border-l border-white/15"
                  title="Camera/Microphone Active"
                >
                  {privacyLight}
                </div>
              )}
            </div>
          </div>
        )
      ) : timerRemainingSecs > 0 ? (
        isMediaActive && mediaSession ? (
          /* Simultaneous Dual 3D Pill (256x40 px) */
          <div className="flex items-center justify-center w-full h-full px-2.5 select-none relative">
            <div
              ref={compactContentRef}
              className="inline-flex items-center justify-between space-x-1.5 shrink-0 min-w-0"
            >
              {/* Screen Recording Active Dot */}
              {hardwareMetrics?.screenRecordingActive && (
                <div
                  className="flex items-center space-x-1 shrink-0 pr-1.5 border-r border-white/15"
                  title="Screen Recording active"
                >
                  <span
                    className="w-2 h-2 rounded-full bg-rose-500 animate-pulse"
                    style={{ boxShadow: "0 0 6px #f43f5e" }}
                  />
                </div>
              )}

              {/* Left: Interactive Compact Timer Module */}
            <div className="flex items-center space-x-1 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePauseTimer ? onTogglePauseTimer() : onStopTimer?.();
                }}
                className="flex items-center space-x-1.5 px-1 py-0.5 rounded-md hover:bg-white/10 transition-colors cursor-pointer"
                title={isTimerPaused ? "Click to resume timer" : "Click to pause timer"}
              >
                <div
                  className="w-5 h-5 rounded-md overflow-hidden shrink-0 flex items-center justify-center orbit-well-3d bg-white/[0.08]"
                  style={{
                    boxShadow: isTimerPaused
                      ? "0 2px 6px rgba(0,0,0,0.65), 0 0 8px rgba(245, 158, 11, 0.4)"
                      : "0 2px 6px rgba(0,0,0,0.65), 0 0 8px rgba(245, 158, 11, 0.25)",
                  }}
                >
                  <svg className="w-3.5 h-3.5 -rotate-90" viewBox="0 0 20 20">
                    <circle
                      cx="10"
                      cy="10"
                      r="7.5"
                      stroke="rgba(255, 255, 255, 0.18)"
                      strokeWidth="2"
                      fill="none"
                    />
                    <circle
                      cx="10"
                      cy="10"
                      r="7.5"
                      stroke={isTimerPaused ? "#eab308" : "#f59e0b"}
                      strokeWidth="2"
                      fill="none"
                      strokeDasharray={47.12}
                      strokeDashoffset={
                        47.12 *
                        (1 -
                          Math.min(
                            1,
                            Math.max(
                              0,
                              timerRemainingSecs / (timerTotalSecs || 1)
                            )
                          ))
                      }
                      strokeLinecap="round"
                      style={{
                        transition: "stroke-dashoffset 900ms linear",
                      }}
                    />
                  </svg>
                </div>
                <span
                  className={`font-bold text-[13px] tracking-tight tabular-nums ${
                    isTimerPaused ? "text-amber-400/75" : "text-amber-300"
                  }`}
                >
                  {formatTimerCountdown(timerRemainingSecs)}
                </span>
              </button>
              {onResetTimer && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onResetTimer();
                  }}
                  className="p-0.5 rounded text-white/45 hover:text-amber-300 hover:bg-white/10 transition-colors cursor-pointer"
                  title="Reset timer"
                >
                  <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                  </svg>
                </button>
              )}
            </div>

            {/* Vertical 3D Divider */}
            <div className="w-[1px] h-4 bg-white/15 shrink-0" />

            {/* Right: Spacious Media Module */}
            <div className="orbit-media-surface flex items-center space-x-1.5 min-w-0 flex-1 justify-between pl-1">
              <div
                className="w-5 h-5 rounded-md overflow-hidden shrink-0 flex items-center justify-center border border-white/30 shadow-md bg-black/40"
              >
                {config.mediaShowCoverArt && mediaSession.track.thumbnail_base64 ? (
                  <img
                    src={mediaSession.track.thumbnail_base64}
                    alt="Album Art"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <svg
                    className="w-3 h-3 text-[#93c5fd]"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
                  </svg>
                )}
              </div>
              <div className="flex flex-col min-w-0 flex-1 text-left px-1 overflow-hidden leading-tight max-w-[78px]">
                <span
                  className="text-[9.5px] font-semibold truncate text-white orbit-keep-white leading-tight"
                  title={mediaSession.track.title}
                >
                  {mediaSession.track.title || "Media"}
                </span>
                <span className="text-[8px] font-medium truncate text-[#93c5fd] leading-tight">
                  {mediaSession.track.artist || mediaSession.source_title || "Playing"}
                </span>
              </div>
              <div className="flex items-center space-x-[2px] h-3.5 shrink-0">
                {config.mediaVisualizerMode !== "off" && [0, 1, 2].map((idx) => {
                  const isPlaying = mediaSession.playback_status === "playing";
                  const barVal = isPlaying ? audioSpectrum?.compactBars?.[idx] ?? 0 : 0;
                  const hasFreq = isPlaying && (audioSpectrum?.peak ?? 0) >= 0.001 && barVal > 0.001;
                  const scaleY = hasFreq
                    ? Math.max(0.18, Math.min(1, 0.12 + barVal * 0.88))
                    : isPlaying
                    ? 0.15
                    : 0.15;
                  return (
                    <div
                      key={idx}
                      className="w-[2px] h-full rounded-full origin-bottom"
                      style={{
                        transform: `scaleY(${scaleY.toFixed(2)})`,
                        transition: "transform 95ms ease-out",
                        background: "linear-gradient(180deg, color-mix(in srgb, var(--theme-accent) 55%, white) 0%, var(--theme-accent) 60%, var(--theme-accent-secondary) 100%)",
                        boxShadow: "0 0 6px color-mix(in srgb, var(--theme-accent) 80%, transparent)",
                        opacity: isPlaying ? 0.95 : 0.35,
                      }}
                    />
                  );
                })}
              </div>
              {privacyLight && (
                <div
                  className="flex items-center justify-center shrink-0 pl-1.5 border-l border-white/15"
                  title="Camera/Microphone Active"
                >
                  {privacyLight}
                </div>
              )}
            </div>
          </div>
        </div>
        ) : (
          /* Compact 3D Timer Pill (140x40 px) */
          <div className="flex items-center justify-center w-full h-full px-2.5 relative select-none">
            <div
              ref={compactContentRef}
              className="inline-flex items-center justify-between space-x-2 shrink-0 min-w-0"
            >
              {/* Screen Recording Active Dot */}
              {hardwareMetrics?.screenRecordingActive && (
                <div
                  className="flex items-center space-x-1 shrink-0 pr-1.5 border-r border-white/15"
                  title="Screen Recording active"
                >
                  <span
                    className="w-2 h-2 rounded-full bg-rose-500 animate-pulse"
                    style={{ boxShadow: "0 0 6px #f43f5e" }}
                  />
                </div>
              )}

              {/* Circular progress squircle */}
            <div
              onClick={(e) => {
                e.stopPropagation();
                onTogglePauseTimer ? onTogglePauseTimer() : onStopTimer?.();
              }}
              className="w-6 h-6 rounded-lg overflow-hidden shrink-0 flex items-center justify-center orbit-well-3d bg-white/[0.08] cursor-pointer"
              title={isTimerPaused ? "Resume timer" : "Click to pause timer"}
              style={{
                boxShadow: isTimerPaused
                  ? "0 2px 6px rgba(0,0,0,0.65), 0 0 8px rgba(245, 158, 11, 0.4)"
                  : "0 2px 6px rgba(0,0,0,0.65), 0 0 8px rgba(245, 158, 11, 0.25)",
              }}
            >
              <svg className="w-4 h-4 -rotate-90" viewBox="0 0 20 20">
                <circle
                  cx="10"
                  cy="10"
                  r="7.5"
                  stroke="rgba(255, 255, 255, 0.18)"
                  strokeWidth="2"
                  fill="none"
                />
                <circle
                  cx="10"
                  cy="10"
                  r="7.5"
                  stroke={isTimerPaused ? "#eab308" : "#f59e0b"}
                  strokeWidth="2"
                  fill="none"
                  strokeDasharray={47.12}
                  strokeDashoffset={
                    47.12 *
                    (1 -
                      Math.min(
                        1,
                        Math.max(
                          0,
                          timerRemainingSecs / (timerTotalSecs || 1)
                        )
                      ))
                  }
                  strokeLinecap="round"
                  style={{
                    transition: "stroke-dashoffset 900ms linear",
                  }}
                />
              </svg>
            </div>

            {/* Timer Label + Remaining Countdown */}
            <div className="flex flex-col min-w-0 flex-1 overflow-hidden leading-tight text-left max-w-[78px]">
              <span className="text-[8.5px] font-medium truncate text-white/55">
                {isTimerPaused ? `${timerLabel || "Timer"} (Paused)` : `${timerLabel || "Focus"} Timer`}
              </span>
              <span className="font-bold text-[13px] tracking-tight text-white tabular-nums">
                {formatTimerCountdown(timerRemainingSecs)}
              </span>
            </div>

            {/* Stop timer button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onStopTimer?.();
              }}
              className="w-4 h-4 rounded-full flex items-center justify-center text-white/40 hover:text-white hover:bg-white/15 transition-colors cursor-pointer shrink-0"
              title="Stop timer"
            >
              ✕
            </button>

            {privacyLight && (
              <div
                className="flex items-center justify-center shrink-0 pl-1.5 border-l border-white/15"
                title="Camera/Microphone Active"
              >
                {privacyLight}
              </div>
            )}
          </div>
        </div>
      )
    ) : isMediaActive && mediaSession ? (
        /* Compact 3D Media Pill (140x40 px) */
        <div className="orbit-media-surface flex items-center justify-center w-full h-full px-2.5 relative select-none">
          <div
            ref={compactContentRef}
            className="inline-flex items-center justify-between space-x-1.5 shrink-0 min-w-0"
          >
            {/* Screen Recording Active Dot */}
            {hardwareMetrics?.screenRecordingActive && (
              <div
                className="flex items-center space-x-1 shrink-0 pr-1.5 border-r border-white/15"
                title="Screen Recording active"
              >
                <span
                  className="w-2 h-2 rounded-full bg-rose-500 animate-pulse"
                  style={{ boxShadow: "0 0 6px #f43f5e" }}
                />
              </div>
            )}

            {/* Direct Time Display (clicking opens Expanded Island Home) */}
            <div
              onClick={(e) => {
                e.stopPropagation();
                onOpenHome?.();
              }}
              className="flex items-baseline space-x-0.5 shrink-0 pr-1.5 border-r border-white/15 cursor-pointer hover:opacity-80 transition-opacity"
              title="Click to open Home"
            >
              <span
                className="font-extrabold tracking-tight leading-none orbit-clock-3d text-[14.5px] text-white orbit-keep-white"
              >
                {timeDisplay.timeStr}
              </span>
              {timeDisplay.ampm && (
                <span
                  className="text-[9.5px] font-extrabold leading-none uppercase tracking-wider text-[#818cf8]"
                >
                  {timeDisplay.ampm}
                </span>
              )}
            </div>

            <div
              className="w-6 h-6 rounded-md overflow-hidden shrink-0 flex items-center justify-center border border-white/30 shadow-md bg-black/40"
            >
              {config.mediaShowCoverArt && mediaSession.track.thumbnail_base64 ? (
                <img
                  src={mediaSession.track.thumbnail_base64}
                  alt="Album Art"
                  className="w-full h-full object-cover"
                />
              ) : (
                <svg
                  className="w-3.5 h-3.5 text-[#93c5fd]"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
                </svg>
              )}
            </div>

            <div className="flex flex-col min-w-0 flex-1 overflow-hidden leading-tight text-left pr-1 max-w-[96px]">
              <span
                className="font-extrabold text-[9.5px] truncate tracking-tight text-white orbit-keep-white"
                title={mediaSession.track.title}
              >
                {mediaSession.track.title || "Unknown Track"}
              </span>
              <span className="text-[8px] font-bold truncate text-[#93c5fd]">
                {mediaSession.track.artist || mediaSession.source_title || "Media"}
              </span>
            </div>

            {/* 3D Glowing Blue/Indigo Frequency-Reactive Equalizer Bars (6 bars) */}
            {config.mediaVisualizerMode !== "off" && (
            <div className="flex items-center space-x-[2px] h-4 shrink-0 pr-1">
              {[0, 1, 2, 3, 4, 5].map((idx) => {
                const isPlaying = mediaSession.playback_status === "playing";
                const waveBars = audioSpectrum?.waveBars ?? [];
                let scaleY = 0.15;
                if (isPlaying) {
                  if ((audioSpectrum?.peak ?? 0) >= 0.001 && waveBars.length > 0) {
                    const mirroredIndex = Math.min(idx, 5 - idx);
                    const srcIdx = Math.floor((mirroredIndex / 2) * ((waveBars.length - 1) / 2));
                    const val = config.mediaVisualizerMode === "beats"
                      ? audioSpectrum?.compactBars?.[mirroredIndex] ?? 0
                      : waveBars[srcIdx] ?? 0;
                    scaleY = Math.max(0.2, Math.min(1, 0.15 + val * 1.5));
                  } else {
                    scaleY = 0.15;
                  }
                }
                return (
                  <div
                    key={idx}
                    className="w-[2px] h-full rounded-full origin-bottom"
                    style={{
                      transform: `scaleY(${scaleY.toFixed(2)})`,
                      transition: "transform 95ms ease-out",
                      background: "linear-gradient(180deg, color-mix(in srgb, var(--theme-accent) 55%, white) 0%, var(--theme-accent) 60%, var(--theme-accent-secondary) 100%)",
                      boxShadow: "0 0 6px color-mix(in srgb, var(--theme-accent) 80%, transparent)",
                      opacity: isPlaying ? 0.95 : 0.35,
                    }}
                  />
                );
              })}
            </div>
            )}

            {privacyLight && (
              <div
                className="flex items-center justify-center shrink-0 pl-1.5 border-l border-white/15"
                title="Camera/Microphone Active"
              >
                {privacyLight}
              </div>
            )}
          </div>
        </div>
    ) : (
      /* Compact 3D Clock Pill with Right Slot & Live Upload/Download Activity */
      <div className="flex items-center justify-center w-full h-full relative select-none px-3">
        {/* If BOTH Upload AND Download are active simultaneously: Full Pill Flip */}
        {isDownloading && isUploading ? (
          <div
            ref={compactContentRef}
            className="inline-flex items-center justify-center space-x-2 text-[10.5px] font-bold tabular-nums shrink-0"
          >
            {hardwareMetrics?.screenRecordingActive && (
              <div
                className="flex items-center space-x-1 shrink-0 pr-1 border-r border-white/15"
                title="Screen Recording active"
              >
                <span
                  className="w-2 h-2 rounded-full bg-rose-500 animate-pulse"
                  style={{ boxShadow: "0 0 6px #f43f5e" }}
                />
              </div>
            )}
            <div
              className="flex items-center space-x-1 text-emerald-400"
              title="Download speed"
            >
              <span className="animate-bounce text-[9.5px]">⬇</span>
              <span>
                {formatTransferByteSpeed(
                  hardwareMetrics?.networkDownloadSpeedBps ?? 0
                )}
              </span>
            </div>
            <div className="w-[1px] h-3 bg-white/20 shrink-0" />
            <div
              className="flex items-center space-x-1 text-sky-400"
              title="Upload speed"
            >
              <span className="animate-bounce text-[9.5px]">⬆</span>
              <span>
                {formatTransferByteSpeed(
                  hardwareMetrics?.networkUploadSpeedBps ?? 0
                )}
              </span>
            </div>
            {privacyLight && (
              <div
                className="flex items-center justify-center shrink-0 pl-1.5 border-l border-white/15"
                title="Camera/Microphone Active"
              >
                {privacyLight}
              </div>
            )}
          </div>
        ) : (
          /* Standard Compact Clock + Right Slot (or Single Transfer Speed Flip) */
          <div
            ref={compactContentRef}
            className="inline-flex items-center space-x-2 tabular-nums min-w-0 shrink-0 relative z-10"
          >
            {/* Screen Recording Active Dot */}
            {hardwareMetrics?.screenRecordingActive && (
              <div
                className="flex items-center space-x-1 shrink-0 pr-1.5 border-r border-white/15"
                title="Screen Recording active"
              >
                <span
                  className="w-2 h-2 rounded-full bg-rose-500 animate-pulse"
                  style={{ boxShadow: "0 0 6px #f43f5e" }}
                />
              </div>
            )}

            {/* Clock on Left */}
            <div className="flex items-baseline space-x-1 shrink-0">
              <span
                className="font-bold tracking-tight leading-none orbit-clock-3d text-[16px]"
                style={{ color: "var(--island-text)" }}
              >
                {timeDisplay.timeStr}
              </span>
              {timeDisplay.ampm && (
                <span
                  className="text-[10.5px] font-bold leading-none uppercase tracking-wider"
                  style={{
                    color: activeThemeMeta.accent || activeThemeMeta.color,
                    textShadow: `0 0 8px ${activeThemeMeta.borderGlow}`,
                  }}
                >
                  {timeDisplay.ampm}
                </span>
              )}
            </div>

            {/* Single Transfer Active (Download XOR Upload active): Flip only Right Slot */}
            {isDownloading || isUploading ? (
              <div className="flex items-center space-x-1 text-[10px] font-bold tabular-nums border-l border-white/15 pl-1.5 shrink-0">
                {isDownloading ? (
                  <div
                    className="flex items-center space-x-1 text-emerald-400"
                    title="Downloading"
                  >
                    <span className="animate-pulse">⬇</span>
                    <span>
                      {formatTransferByteSpeed(
                        hardwareMetrics?.networkDownloadSpeedBps ?? 0
                      )}
                    </span>
                  </div>
                ) : (
                  <div
                    className="flex items-center space-x-1 text-sky-400"
                    title="Uploading"
                  >
                    <span className="animate-pulse">⬆</span>
                    <span>
                      {formatTransferByteSpeed(
                        hardwareMetrics?.networkUploadSpeedBps ?? 0
                      )}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              /* Otherwise: Customizable Compact Right Slot */
              renderCompactRightSlot()
            )}

            {/* Privacy Light Indicator */}
            {privacyLight && (
              <div
                className="flex items-center justify-center shrink-0 pl-1.5 border-l border-white/15"
                title="Camera/Microphone Active"
              >
                {privacyLight}
              </div>
            )}
          </div>
        )}
      </div>
      )}
    </div>
  );
};
