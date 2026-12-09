import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Check, Clock, Copy, ExternalLink, Heart, Shuffle, X } from "lucide-react";
import { AppConfig } from "../../core/types/config";
import { ThemeMeta } from "../../core/theme";
import { MediaSessionSnapshot, AudioSpectrumState } from "../../core/types/media";
import {
  formatActivationOutcome,
  NotificationItem,
  NotificationSnapshot,
  PrivacyState,
} from "../../core/types/notifications";
import { NotificationBrandIcon } from "./NotificationBrandIcon";
import { FileShelfDrawer } from "./FileShelfDrawer";
import { CustomClockTimerPicker } from "./CustomClockTimerPicker";
import { ShelfItem } from "../../core/types/shelf";
import { ReminderItem } from "../../core/types/reminders";
import { ipc } from "../../core/ipc/client";
import {
  extractLinks,
  extractOtpCode,
  getAppHeadingColor,
} from "../../core/utils/notificationFormatting";

interface HomeSectionProps {
  config: AppConfig;
  activeThemeMeta: ThemeMeta;
  showHomeNotifications: boolean;
  setShowHomeNotifications: (show: boolean) => void;
  setSelectedNotifId: (id: number | null) => void;
  displayNotif: NotificationItem | null;
  notificationSnapshot: NotificationSnapshot | null;
  onDismissNotification: (id: number) => void;
  onDismissNotificationMessage?: (id: number) => void;
  onClearAllNotifications: () => void;
  onViewNotification: (notif?: NotificationItem | null) => void;
  onMeasuredExpandedHeight?: (height: number | null) => void;
  formatRelativeTime: (timestampMs: number) => string;
  isMediaActive: boolean;
  mediaSession: MediaSessionSnapshot | null;
  isMediaCommandPending: boolean;
  onTogglePin: () => void;
  onMediaCommand: (cmd: string) => void;
  isDragging: boolean;
  dragPos: number;
  pendingSeekPos: number | null;
  lastServerPos: number;
  lastServerTs: number;
  onSeekPointerDown: (e: React.PointerEvent<HTMLInputElement>) => void;
  onSeekChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSeekPointerUp: (e: React.PointerEvent<HTMLInputElement>) => void;
  onSeekPointerCancel: (e: React.PointerEvent<HTMLInputElement>) => void;
  onSeekKeyUp: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  formatSeconds: (secs: number) => string;
  timeDisplay: { timeStr: string; ampm: string };
  formattedDate: string;
  expandedPrivacySentence: string | null;
  privacyState: PrivacyState | null;
  timerRemainingSecs?: number;
  timerTotalSecs?: number;
  onStartTimer?: (durationSecs: number, label?: string) => void;
  onStopTimer?: () => void;
  isTimerPaused?: boolean;
  timerLabel?: string;
  onPauseTimer?: () => void;
  onResumeTimer?: () => void;
  onResetTimer?: () => void;
  onChangeTimerLabel?: (label: string) => void;
  shelfItems?: ShelfItem[];
  showFileShelf?: boolean;
  setShowFileShelf?: (show: boolean) => void;
  onRefreshShelf?: () => void;
  onMeasuredShelfHeight?: (height: number | null) => void;
  callDurationSecs?: number | null;
  audioSpectrum?: AudioSpectrumState | null;
  todayNextEvent?: ReminderItem | null;
  onOpenCalendarSection?: () => void;
  showTimerOverlay?: boolean;
  setShowTimerOverlay?: (show: boolean) => void;
  homeSubView?: "auto" | "media" | "call" | "clock";
  setHomeSubView?: (view: "auto" | "media" | "call" | "clock") => void;
  isLightGlass?: boolean;
}

export const HomeSection: React.FC<HomeSectionProps> = ({
  config,
  activeThemeMeta,
  showHomeNotifications,
  setShowHomeNotifications,
  setSelectedNotifId,
  displayNotif,
  notificationSnapshot,
  onDismissNotification,
  onDismissNotificationMessage,
  onClearAllNotifications,
  onViewNotification,
  onMeasuredExpandedHeight,
  formatRelativeTime,
  isMediaActive,
  mediaSession,
  isMediaCommandPending,
  onTogglePin,
  onMediaCommand,
  isDragging,
  dragPos,
  pendingSeekPos,
  lastServerPos,
  lastServerTs,
  onSeekPointerDown,
  onSeekChange,
  onSeekPointerUp,
  onSeekPointerCancel,
  onSeekKeyUp,
  formatSeconds,
  timeDisplay,
  formattedDate,
  expandedPrivacySentence,
  privacyState,
  timerRemainingSecs = 0,
  timerTotalSecs = 0,
  onStartTimer,
  onStopTimer,
  isTimerPaused = false,
  timerLabel = "Focus",
  onPauseTimer,
  onResumeTimer,
  onResetTimer,
  onChangeTimerLabel,
  shelfItems = [],
  showFileShelf = false,
  setShowFileShelf,
  onRefreshShelf,
  onMeasuredShelfHeight,
  callDurationSecs = null,
  audioSpectrum = null,
  todayNextEvent = null,
  onOpenCalendarSection,
  showTimerOverlay: showTimerOverlayProp,
  setShowTimerOverlay: setShowTimerOverlayProp,
  homeSubView: homeSubViewProp,
  setHomeSubView: setHomeSubViewProp,
  isLightGlass = false,
}) => {
  const [localShowTimerOverlay, setLocalShowTimerOverlay] = React.useState(false);
  const [localHomeSubView, setLocalHomeSubView] = React.useState<"auto" | "media" | "call" | "clock">("auto");
  const [notifActivationStatus, setNotifActivationStatus] = React.useState<string | null>(null);
  const [selectedMessageId, setSelectedMessageId] = useState<number | null>(null);
  const [copiedOtpKey, setCopiedOtpKey] = useState<string | null>(null);
  const [showCustomTimerPicker, setShowCustomTimerPicker] = useState(false);
  const [coverArtFailed, setCoverArtFailed] = useState(false);
  const [favoriteTracks, setFavoriteTracks] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem("orbit_favorite_tracks") || "[]");
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });

  const currentTrackFavoriteKey = mediaSession
    ? `${mediaSession.source_id.trim().toLowerCase()}::${(mediaSession.track.title || "").trim().toLowerCase()}::${(mediaSession.track.artist || "").trim().toLowerCase()}`
    : "";
  const isTrackFavorite = Boolean(currentTrackFavoriteKey && favoriteTracks.includes(currentTrackFavoriteKey));

  const toggleTrackFavorite = () => {
    if (!currentTrackFavoriteKey) return;
    setFavoriteTracks((prev) => {
      const next = prev.includes(currentTrackFavoriteKey)
        ? prev.filter((k) => k !== currentTrackFavoriteKey)
        : [currentTrackFavoriteKey, ...prev].slice(0, 200);
      try {
        localStorage.setItem("orbit_favorite_tracks", JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };
  const notifInspectorRef = useRef<HTMLDivElement | null>(null);
  const notifHeaderRef = useRef<HTMLDivElement | null>(null);
  const notifListRef = useRef<HTMLDivElement | null>(null);
  const notifFooterRef = useRef<HTMLDivElement | null>(null);
  const lastReportedExpHeightRef = useRef<number | null>(null);

  useEffect(() => {
    setCoverArtFailed(false);
  }, [mediaSession?.source_id, mediaSession?.track.title, mediaSession?.track.thumbnail_base64]);

  useLayoutEffect(() => {
    if (!onMeasuredExpandedHeight) return;
    if (!(showHomeNotifications && displayNotif && config.notificationsEnabled)) {
      if (lastReportedExpHeightRef.current !== null) {
        lastReportedExpHeightRef.current = null;
        onMeasuredExpandedHeight(null);
      }
      return;
    }

    const measure = () => {
      const listEl = notifListRef.current;
      if (!listEl) return;
      const headerH = notifHeaderRef.current?.offsetHeight ?? 34;
      const footerH = notifFooterRef.current?.offsetHeight ?? 36;
      const listH = Math.min(196, Math.ceil(listEl.scrollHeight));
      // 42px = outer container pt-2.5+pb-3.5 (24px) + inner py-0.5 (4px) + two gap-2 spacers (14px)
      const rawH = Math.ceil(headerH + listH + footerH + 42);
      const clampedH = Math.max(162, Math.min(324, rawH));
      if (
        lastReportedExpHeightRef.current === null ||
        Math.abs(lastReportedExpHeightRef.current - clampedH) >= 2
      ) {
        lastReportedExpHeightRef.current = clampedH;
        onMeasuredExpandedHeight(clampedH);
      }
    };

    measure();
    const ro = new ResizeObserver(() => measure());
    if (notifListRef.current) ro.observe(notifListRef.current);
    if (notifHeaderRef.current) ro.observe(notifHeaderRef.current);
    if (notifFooterRef.current) ro.observe(notifFooterRef.current);
    return () => ro.disconnect();
  }, [
    onMeasuredExpandedHeight,
    showHomeNotifications,
    displayNotif?.id,
    displayNotif?.count,
    displayNotif?.body,
    displayNotif?.messages?.length,
    config.notificationsEnabled,
    config.notificationPrivacyScope,
    notificationSnapshot?.totalCount,
  ]);

  const handleActivateHomeNotification = (notifId: number) => {
    ipc
      .activateNotification(notifId)
      .then((outcome) => {
        setNotifActivationStatus(formatActivationOutcome(outcome));
        window.setTimeout(() => setNotifActivationStatus(null), 1800);
        if (outcome.kind !== "notFound") {
          setShowHomeNotifications(false);
        }
      })
      .catch(() => {
        setNotifActivationStatus("Couldn't find app");
        window.setTimeout(() => setNotifActivationStatus(null), 1800);
      });
  };
  const showTimerOverlay = showTimerOverlayProp !== undefined ? showTimerOverlayProp : localShowTimerOverlay;
  const setShowTimerOverlay = setShowTimerOverlayProp ?? setLocalShowTimerOverlay;
  const homeSubView = homeSubViewProp !== undefined ? homeSubViewProp : localHomeSubView;
  const setHomeSubView = setHomeSubViewProp ?? setLocalHomeSubView;
  const isCallOrPrivacyActive = Boolean(privacyState?.cameraActive || privacyState?.microphoneActive);
  const showMusicBackPill = Boolean(isMediaActive && mediaSession && (showTimerOverlay || homeSubView === "clock"));
  const placeEventInHeader = Boolean(todayNextEvent && !(showMusicBackPill && isCallOrPrivacyActive));
  const hasBottomExtraPill = Boolean(expandedPrivacySentence || (todayNextEvent && !placeEventInHeader));

  // Auto-reset "call" view when call/privacy turns off
  React.useEffect(() => {
    if (!isCallOrPrivacyActive && homeSubView === "call") {
      setHomeSubView("auto");
    }
  }, [isCallOrPrivacyActive, homeSubView]);

  React.useEffect(() => {
    if (timerRemainingSecs > 0 && showCustomTimerPicker) {
      setShowCustomTimerPicker(false);
    }
  }, [timerRemainingSecs, showCustomTimerPicker]);

  if (showFileShelf) {
    return (
      <FileShelfDrawer
        items={shelfItems}
        onBack={() => setShowFileShelf?.(false)}
        onRefresh={() => onRefreshShelf?.()}
        onMeasuredHeight={onMeasuredShelfHeight}
      />
    );
  }

  if (showCustomTimerPicker) {
    return (
      <CustomClockTimerPicker
        timerLabel={timerLabel}
        onChangeTimerLabel={onChangeTimerLabel}
        accentColor={activeThemeMeta.accent || activeThemeMeta.color || "#38bdf8"}
        onStart={(totalSecs, chosenLabel) => {
          setShowCustomTimerPicker(false);
          onStartTimer?.(totalSecs, chosenLabel);
        }}
        onCancel={() => setShowCustomTimerPicker(false)}
      />
    );
  }

  if (homeSubView === "call" && isCallOrPrivacyActive) {
    const activeApp = privacyState?.microphoneApp || privacyState?.cameraApp || "Active Call";
    return (
      <div className="flex flex-col justify-between h-full select-none px-1 py-0.5">
        {/* Call Deck Header */}
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHomeSubView("auto");
              }}
              className="px-2 py-0.5 rounded-md text-[10px] font-semibold orbit-pill-badge-3d text-white/85 hover:text-white transition-colors cursor-pointer flex items-center space-x-1"
            >
              <span>←</span>
              <span>Back</span>
            </button>
            <span className="text-[11px] font-bold tracking-tight text-white/90">
              Live Call & Privacy
            </span>
          </div>
          {callDurationSecs !== null && (
            <div className="px-2.5 py-0.5 rounded-full orbit-pill-badge-3d flex items-center space-x-1.5 text-emerald-300 border border-emerald-500/30 bg-emerald-500/10">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-[10px] font-mono font-bold">
                {Math.floor(callDurationSecs / 60)}:{String(callDurationSecs % 60).padStart(2, "0")}
              </span>
            </div>
          )}
        </div>

        {/* Live Call Center Card */}
        <div
          onClick={() => {
            const app = privacyState?.microphoneApp || privacyState?.cameraApp || "";
            if (app) {
              ipc.activateAppSource("", app, null).catch(() => {});
            }
          }}
          className="my-auto py-2.5 px-3.5 rounded-xl orbit-card-3d flex items-center space-x-3 cursor-pointer hover:border-emerald-500/40 transition-colors"
          style={{ borderLeft: "3px solid #22c55e" }}
          title={`Click to open ${activeApp}`}
        >
          <div className="w-9 h-9 rounded-full bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
            {privacyState?.cameraActive ? (
              <svg className="w-4 h-4 text-emerald-400" viewBox="0 0 24 24" fill="currentColor">
                <path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z" />
              </svg>
            ) : (
              <svg className="w-4 h-4 text-amber-400" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
                <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
              </svg>
            )}
          </div>
          <div className="flex flex-col min-w-0 flex-1">
            <div className="flex items-center space-x-2">
              <span className="text-[12px] font-bold text-white truncate">
                {activeApp}
              </span>
              <div className="flex items-center space-x-1 shrink-0">
                {privacyState?.cameraActive && (
                  <span className="px-1.5 py-0.2 rounded-full text-[8.5px] font-bold bg-emerald-500/25 text-emerald-300 border border-emerald-500/35">
                    CAM
                  </span>
                )}
                {privacyState?.microphoneActive && (
                  <span className="px-1.5 py-0.2 rounded-full text-[8.5px] font-bold bg-amber-500/25 text-amber-300 border border-amber-500/35">
                    MIC
                  </span>
                )}
              </div>
            </div>
            <p className="text-[10px] text-white/60 truncate mt-0.5">
              {expandedPrivacySentence || `${activeApp} is actively accessing your devices`}
            </p>
          </div>
        </div>

        {/* Call Deck Actions */}
        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const app = privacyState?.microphoneApp || privacyState?.cameraApp || "";
              if (app) {
                ipc.activateAppSource("", app, null).catch(() => {});
              }
            }}
            className="px-3 py-1 rounded-lg text-[10.5px] font-bold bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/35 transition-colors cursor-pointer"
          >
            Open Active Call / App
          </button>
          <div className="flex items-center space-x-1.5">
            {isMediaActive && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setHomeSubView("media");
                }}
                className="px-2.5 py-1 rounded-lg text-[10px] font-semibold orbit-pill-badge-3d text-white/80 hover:text-white transition-colors cursor-pointer"
              >
                🎵 Switch to Media
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHomeSubView("auto");
              }}
              className="px-2.5 py-1 rounded-lg text-[10px] font-medium orbit-pill-badge-3d text-white/60 hover:text-white transition-colors cursor-pointer"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (showHomeNotifications && displayNotif && config.notificationsEnabled) {
    const appGroups =
      notificationSnapshot?.notifications && notificationSnapshot.notifications.length > 0
        ? notificationSnapshot.notifications
        : [displayNotif];
    const activeGroup =
      appGroups.find(
        (g) => g.id === displayNotif.id || g.underlyingIds?.includes(displayNotif.id)
      ) ?? displayNotif;

    const appMessages =
      activeGroup.messages && activeGroup.messages.length > 0
        ? activeGroup.messages
        : [
            {
              id: activeGroup.id,
              title: activeGroup.title,
              body: activeGroup.body,
              timestampMs: activeGroup.timestampMs,
              isCritical: activeGroup.isCritical,
            },
          ];

    const activeMessage =
      (selectedMessageId !== null
        ? appMessages.find((m) => m.id === selectedMessageId)
        : undefined) ?? appMessages[0];

    const appCount = appGroups.length;
    const appMsgCount = appMessages.length;

    const renderLinkifiedText = (rawText: string) => {
      const parts = rawText.split(/(https?:\/\/[^\s<>()]+)/g);
      return parts.map((part, idx) => {
        if (/^https?:\/\/[^\s<>()]+$/i.test(part)) {
          return (
            <a
              key={`${idx}-${part.slice(0, 18)}`}
              href={part}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                ipc.openExternalUrl(part).catch(() => {});
              }}
              className="underline decoration-sky-400/75 text-sky-300 hover:text-sky-200 break-all transition-colors"
              title="Open link in default browser"
            >
              {part}
            </a>
          );
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      });
    };

    const singleMessage = appMessages.length === 1;

    return (
      <div
        ref={notifInspectorRef}
        onWheel={(e) => e.stopPropagation()}
        className="flex h-full min-h-0 flex-col select-none px-1 py-0.5 gap-2"
      >
        {/* Top Row: [← Back] | [App Pill Tabs...] */}
        <div ref={notifHeaderRef} className="flex items-center justify-between gap-2 w-full shrink-0">
          <div className="flex items-center space-x-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedMessageId(null);
                setSelectedNotifId(null);
                setShowHomeNotifications(false);
              }}
              className="px-2.5 py-1 rounded-xl text-[11px] font-semibold orbit-pill-badge-3d backdrop-blur-md hover:!bg-sky-500/25 hover:!border-sky-400/60 hover:!text-white transition-all cursor-pointer flex items-center space-x-1 shrink-0"
              style={{ color: "var(--island-text)" }}
              aria-label="Back to Home"
            >
              <ArrowLeft className="w-3.5 h-3.5" strokeWidth={2.2} />
              <span>Back</span>
            </button>

            <div className="w-px h-4 bg-white/15 shrink-0" />

            {/* Horizontal App Selector Pills */}
            <div
              onWheel={(e) => {
                e.stopPropagation();
                if (
                  Math.abs(e.deltaY) > Math.abs(e.deltaX) &&
                  e.currentTarget.scrollWidth > e.currentTarget.clientWidth
                ) {
                  e.currentTarget.scrollLeft += e.deltaY;
                }
              }}
              className="flex items-center space-x-1.5 overflow-x-auto no-scrollbar min-w-0"
            >
              {appGroups.map((group) => {
                const isSelectedApp = group.id === activeGroup.id;
                const grpMsgCount = Math.max(group.messages?.length ?? 0, group.count || 1);
                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedMessageId(null);
                      setSelectedNotifId(group.id);
                    }}
                    className={`px-3 py-1 rounded-xl text-[11.5px] font-bold flex items-center space-x-1.5 shrink-0 transition-all cursor-pointer border ${
                      isSelectedApp
                        ? "hover:brightness-110"
                        : "orbit-pill-badge-3d opacity-85 hover:opacity-100 hover:!bg-white/15"
                    }`}
                    style={
                      isSelectedApp
                        ? {
                            color: "var(--island-text)",
                            backgroundColor: "color-mix(in srgb, var(--theme-accent) 22%, rgba(15, 23, 42, 0.55))",
                            borderColor: "color-mix(in srgb, var(--theme-accent) 75%, transparent)",
                            boxShadow: "0 0 12px color-mix(in srgb, var(--theme-accent) 32%, transparent), inset 0 1px 0 rgba(255,255,255,0.22)",
                          }
                        : { color: "var(--island-text)" }
                    }
                  >
                    <NotificationBrandIcon
                      notification={group}
                      size="chip"
                      fallbackColor={activeThemeMeta.accent}
                    />
                    <span className="truncate max-w-[104px]">{group.appName}</span>
                    {grpMsgCount > 1 && (
                      <span className="text-[10px] px-1.5 rounded-full bg-white/15 text-white font-bold tabular-nums">
                        {grpMsgCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

        </div>

        {/* Main Message Card(s) for the selected app */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-0.5">
          <div ref={notifListRef} className="flex flex-col gap-2 w-full">
          {appMessages.map((msg) => {
            const isSelMsg = msg.id === activeMessage.id;
            const hideMessageDetails = config.notificationPrivacyScope === "everywhere";
            const rawBody = hideMessageDetails
              ? "New notification (Content hidden by Privacy Mode)"
              : msg.body || msg.title;
            const rawTitle = hideMessageDetails ? activeGroup.appName : msg.title || activeGroup.appName;
            const headingColor = getAppHeadingColor(activeGroup, isLightGlass);
            const detectedOtp = hideMessageDetails ? null : extractOtpCode(rawTitle, rawBody);
            const detectedLinks = hideMessageDetails ? [] : extractLinks(rawBody).slice(0, 2);
            const otpKey = `${msg.id}:${detectedOtp ?? ""}`;
            const isOtpCopied = copiedOtpKey === otpKey;
            return (
              <div
                key={msg.id}
                onClick={() => {
                  if (singleMessage) {
                    handleActivateHomeNotification(msg.id);
                  } else {
                    setSelectedMessageId(msg.id);
                  }
                }}
                onDoubleClick={() => handleActivateHomeNotification(msg.id)}
                className={`rounded-xl orbit-card-3d px-3.5 ${
                  singleMessage ? "py-3" : "py-2.5"
                } select-text cursor-pointer transition-all border ${
                  !singleMessage && isSelMsg
                    ? "border-sky-400/60 bg-white/[0.08]"
                    : "hover:border-sky-300/35"
                }`}
              >
                <div className="flex items-baseline justify-between gap-2 min-w-0">
                  <h4
                    className={`${
                      singleMessage ? "text-[14px]" : "text-[12.5px]"
                    } font-bold leading-snug truncate`}
                    style={{ color: headingColor }}
                  >
                    {rawTitle}
                  </h4>
                  <div className="flex items-center space-x-1.5 shrink-0">
                    <span
                      className="text-[10.5px] font-medium whitespace-nowrap"
                      style={{ color: "var(--island-muted)" }}
                    >
                      {formatRelativeTime(msg.timestampMs)}
                    </span>
                    {!singleMessage && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onDismissNotificationMessage) {
                            onDismissNotificationMessage(msg.id);
                          } else {
                            onDismissNotification(activeGroup.id);
                          }
                        }}
                        className="p-0.5 rounded hover:!bg-rose-500/35 hover:!text-rose-100 text-white/70 transition-colors cursor-pointer"
                        aria-label="Dismiss this message"
                      >
                        <X className="w-3.5 h-3.5" strokeWidth={2.2} />
                      </button>
                    )}
                  </div>
                </div>
                <div
                  className={`${
                    singleMessage ? "text-[12.5px] mt-1.5" : "text-[11.5px] mt-1"
                  } leading-relaxed whitespace-pre-wrap break-words select-text`}
                  style={{ color: "var(--island-body, var(--island-text))" }}
                >
                  {hideMessageDetails ? rawBody : renderLinkifiedText(rawBody)}
                </div>
                {(detectedOtp || detectedLinks.length > 0) && (
                  <div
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
                              setCopiedOtpKey(otpKey);
                              window.setTimeout(() => {
                                setCopiedOtpKey((prev) => (prev === otpKey ? null : prev));
                              }, 1800);
                            })
                            .catch(() => {});
                        }}
                        className="px-2.5 py-0.5 rounded-full text-[10.5px] font-bold flex items-center space-x-1 border backdrop-blur-md transition-all cursor-pointer bg-emerald-500/20 border-emerald-400/55 text-emerald-200 hover:!bg-emerald-500/40 hover:!text-white"
                        title={`Copy OTP ${detectedOtp}`}
                      >
                        {isOtpCopied ? (
                          <Check className="w-3 h-3" strokeWidth={2.4} />
                        ) : (
                          <Copy className="w-3 h-3" strokeWidth={2.2} />
                        )}
                        <span>{isOtpCopied ? `Copied ${detectedOtp}` : `Copy OTP • ${detectedOtp}`}</span>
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
                        className="px-2.5 py-0.5 rounded-full text-[10.5px] font-semibold flex items-center space-x-1 border backdrop-blur-md transition-all cursor-pointer bg-sky-500/20 border-sky-400/50 text-sky-200 hover:!bg-sky-500/40 hover:!text-white max-w-[180px]"
                        title={link.url}
                      >
                        <ExternalLink className="w-3 h-3 shrink-0" strokeWidth={2.2} />
                        <span className="truncate">{link.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          </div>
        </div>

        {/* Bottom Footer Row: Summary left + [Open ↗] [Clear all] [Dismiss] right */}
        <div ref={notifFooterRef} className="flex items-center justify-between pt-1.5 border-t border-white/15 text-[11px] shrink-0">
          <span className="font-semibold truncate" style={{ color: "var(--island-muted)" }}>
            {appMsgCount} {appMsgCount === 1 ? "message" : "messages"} · {appCount}{" "}
            {appCount === 1 ? "app" : "apps"}
          </span>
          <div className="flex items-center space-x-2 shrink-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleActivateHomeNotification(activeMessage.id);
              }}
              className="px-3.5 py-1.5 rounded-xl font-bold backdrop-blur-md transition-all cursor-pointer text-[11.5px] flex items-center space-x-1 border hover:!bg-sky-500/45 hover:!border-sky-300/85 hover:!text-white hover:shadow-[0_0_16px_rgba(56,189,248,0.55)]"
              style={{
                color: "var(--island-text)",
                backgroundColor: "color-mix(in srgb, var(--theme-accent) 24%, rgba(15, 23, 42, 0.55))",
                borderColor: "color-mix(in srgb, var(--theme-accent) 72%, transparent)",
                boxShadow: "0 0 12px color-mix(in srgb, var(--theme-accent) 30%, transparent), inset 0 1px 0 rgba(255,255,255,0.2)",
              }}
              aria-label={`Open ${activeGroup.appName}`}
            >
              <span>{notifActivationStatus ?? "Open"}</span>
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={2.3} />
            </button>
            {(appCount > 1 || appMsgCount > 1) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearAllNotifications();
                }}
                className="px-3 py-1.5 rounded-xl orbit-pill-badge-3d font-semibold backdrop-blur-md hover:!bg-rose-500/32 hover:!border-rose-400/75 hover:!text-rose-100 hover:shadow-[0_0_14px_rgba(244,63,94,0.4)] transition-all cursor-pointer text-[11.5px]"
                style={{ color: "var(--island-text)" }}
              >
                Clear all
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!singleMessage && onDismissNotificationMessage) {
                  onDismissNotificationMessage(activeMessage.id);
                } else {
                  onDismissNotification(activeGroup.id);
                }
              }}
              className="px-3 py-1.5 rounded-xl font-semibold orbit-pill-badge-3d backdrop-blur-md hover:!bg-rose-500/38 hover:!border-rose-400/80 hover:!text-rose-100 hover:shadow-[0_0_14px_rgba(244,63,94,0.45)] transition-all cursor-pointer text-[11.5px]"
              style={{ color: "var(--island-text)" }}
              aria-label="Dismiss notification from ORBIT"
            >
              Dismiss
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isMediaActive && mediaSession && !showTimerOverlay && homeSubView !== "clock") {
    const duration = mediaSession.timeline?.duration_secs ?? 0;
    const isTimelineReliable = Boolean(
      mediaSession.timeline && duration > 0 && duration <= 86400 * 2
    );

    let currentPos = mediaSession.timeline?.position_secs ?? 0;
    if (mediaSession.playback_status === "playing" && lastServerTs > 0) {
      const elapsed = (Date.now() - lastServerTs) / 1000;
      currentPos = Math.min(duration, Math.max(0, lastServerPos + elapsed));
    }

    const displayPos = isDragging
      ? dragPos
      : pendingSeekPos !== null
      ? pendingSeekPos
      : currentPos;
    const progressPercent =
      duration > 0 ? Math.min(100, Math.max(0, (displayPos / duration) * 100)) : 0;
    const canSeek = Boolean(mediaSession.controls.can_seek);

    const hasAudioSignal =
      mediaSession.playback_status === "playing" &&
      (audioSpectrum?.peak ?? 0) >= 0.001;

    return (
      <div className={`orbit-media-surface flex flex-col h-full min-h-0 select-none relative overflow-hidden rounded-2xl ${config.mediaCompactMode ? "px-2 py-1 gap-0.5" : "px-1.5 py-0.5 gap-1"}`}>

        {/* Source & Pin Header */}
        <div className="flex items-center justify-between w-full min-h-[20px] shrink-0 overflow-hidden relative z-10">
          <div className="flex items-center space-x-1.5 min-w-0 flex-1 mr-2 overflow-hidden">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                ipc.activateAppSource(
                  mediaSession.source_id,
                  mediaSession.source_title,
                  mediaSession.track.title || mediaSession.source_title
                );
              }}
              className="px-3 py-0.5 rounded-full bg-slate-950/55 border text-[10px] font-extrabold uppercase tracking-wider shadow-[inset_0_1px_1px_rgba(255,255,255,0.25)] truncate max-w-[110px] inline-block shrink-0 cursor-pointer hover:opacity-90 transition-opacity"
              style={{ color: "var(--theme-accent)", borderColor: "color-mix(in srgb, var(--theme-accent) 45%, transparent)" }}
              title={`Click to open ${mediaSession.source_title}`}
            >
              {mediaSession.source_title}
            </button>
            {mediaSession.is_pinned && (
              <span className="text-[8.5px] font-semibold text-amber-300 bg-amber-500/20 border border-amber-400/30 px-1.5 py-0.5 rounded shrink-0">
                PINNED
              </span>
            )}
          </div>
          <div className="flex items-center space-x-1.5 shrink-0 ml-auto">
            {/* Header Privacy Indicator & Call Deck Switcher */}
            {isCallOrPrivacyActive && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setHomeSubView("call");
                }}
                className="px-2 py-0.5 rounded-full bg-emerald-950/55 border border-emerald-400/40 flex items-center space-x-1 text-emerald-300 hover:bg-emerald-900/60 transition-colors cursor-pointer shrink-0"
                title="Active Call / Sensor — Click to view Call Deck"
              >
                {privacyState?.cameraActive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                )}
                {privacyState?.microphoneActive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                )}
                <span className="text-[9px] font-bold">
                  {callDurationSecs !== null
                    ? `${Math.floor(callDurationSecs / 60)}:${String(callDurationSecs % 60).padStart(2, "0")}`
                    : "Call"}
                </span>
              </button>
            )}
            {timerRemainingSecs > 0 && (
              <div
                className="px-2 py-0.5 rounded-full bg-indigo-950/55 border border-amber-400/40 shadow-[inset_0_1px_1px_rgba(255,255,255,0.22)] flex items-center space-x-1 text-amber-300 shrink-0"
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowTimerOverlay(true);
                  }}
                  className="flex items-center space-x-1 hover:text-white transition-colors cursor-pointer"
                  title="Click to open full Timer view"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isTimerPaused ? "bg-amber-400" : "bg-amber-400 animate-pulse"
                    }`}
                  />
                  <span className="text-[9.5px] font-bold tabular-nums">
                    {formatSeconds(timerRemainingSecs)}
                  </span>
                </button>
                {/* Inline Pause / Resume */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isTimerPaused) {
                      onResumeTimer?.();
                    } else {
                      onPauseTimer?.();
                    }
                  }}
                  className="p-0.5 rounded hover:bg-white/15 text-amber-200 hover:text-white transition-colors cursor-pointer"
                  title={isTimerPaused ? "Resume timer" : "Pause timer"}
                >
                  {isTimerPaused ? (
                    <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  ) : (
                    <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                    </svg>
                  )}
                </button>
                {/* Inline Reset */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onResetTimer?.();
                  }}
                  className="p-0.5 rounded hover:bg-white/15 text-amber-200/80 hover:text-white transition-colors cursor-pointer"
                  title="Reset timer"
                >
                  <svg
                    className="w-2.5 h-2.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                  </svg>
                </button>
                {/* Inline Stop */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onStopTimer?.();
                  }}
                  className="px-0.5 rounded hover:bg-rose-500/25 text-white/60 hover:text-rose-300 text-[9px] leading-none transition-colors cursor-pointer"
                  title="Stop timer"
                >
                  ✕
                </button>
              </div>
            )}
            {/* Clock Pill */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHomeSubView("clock");
              }}
              className="px-3 py-0.5 rounded-full bg-indigo-950/55 border border-indigo-400/40 shadow-[inset_0_1px_1px_rgba(255,255,255,0.22)] flex items-baseline space-x-1 hover:opacity-90 transition-opacity cursor-pointer shrink-0"
              title="View Home Clock, Date & Widgets"
            >
              <span className="text-[11.5px] font-extrabold text-white orbit-keep-white tabular-nums tracking-tight">
                {timeDisplay.timeStr}
              </span>
              {timeDisplay.ampm && (
                <span className="text-[9.5px] font-extrabold text-[#818cf8]">
                  {timeDisplay.ampm}
                </span>
              )}
            </button>
            {notificationSnapshot &&
              notificationSnapshot.totalCount > 0 &&
              config.notificationsEnabled && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onViewNotification(notificationSnapshot?.notifications[0]);
                  }}
                  className="px-2.5 py-0.5 rounded-full bg-indigo-950/55 border border-indigo-400/40 shadow-[inset_0_1px_1px_rgba(255,255,255,0.22)] flex items-center space-x-1 hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                  title={`${notificationSnapshot.totalCount} notification${
                    notificationSnapshot.totalCount > 1 ? "s" : ""
                  }`}
                >
                  <svg
                    className="w-3 h-3 text-[#60a5fa]"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2zm-2 1H8v-6c0-2.48 1.51-4.5 4-4.5s4 2.02 4 4.5v6z" />
                  </svg>
                  <span className="text-[9.5px] font-extrabold text-white orbit-keep-white tabular-nums">
                    {notificationSnapshot.totalCount}
                  </span>
                </button>
              )}
            <button
              type="button"
              title={
                mediaSession.is_pinned
                  ? "Unpin media source"
                  : "Pin this media source"
              }
              disabled={isMediaCommandPending}
              onClick={(e) => {
                e.stopPropagation();
                onTogglePin();
              }}
              className={`p-1 rounded-md transition-colors cursor-pointer text-white/80 hover:text-white orbit-keep-white ${
                isMediaCommandPending ? "opacity-50 cursor-wait" : ""
              } ${
                mediaSession.is_pinned
                  ? "text-amber-300 bg-amber-400/20"
                  : ""
              }`}
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill={mediaSession.is_pinned ? "currentColor" : "none"}
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M16 4l4 4-2.5 2.5 2.5 7.5-6.5-6.5L6 19l1-6.5-6.5-6.5 7.5 2.5L16 4z"
                />
              </svg>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                ipc.openSettingsWindow().catch(() => {});
              }}
              className="p-1 rounded-md text-white/80 hover:text-white orbit-keep-white transition-colors cursor-pointer"
              title="Open ORBIT Settings (or Right-Click Island)"
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        </div>

        {/* Middle Track Info Row (Album Cover Art + Title/Artist/Album) */}
        <div
          onClick={(e) => {
            e.stopPropagation();
            ipc
              .activateAppSource(
                mediaSession.source_id,
                mediaSession.source_title,
                mediaSession.track.title || mediaSession.source_title
              )
              .catch(() => {});
          }}
          className="flex items-center gap-3 flex-1 min-h-0 cursor-pointer hover:opacity-95 transition-opacity relative z-10"
          title={`Click to open ${mediaSession.source_title}`}
        >
          <div className={`${config.mediaCompactMode ? "w-[38px] h-[38px] rounded-lg" : "w-[52px] h-[52px] rounded-xl"} overflow-hidden shrink-0 border border-white/25 flex items-center justify-center bg-black/40 transition-all duration-300 ${
            mediaSession.playback_status === "playing"
              ? "scale-[1.03] shadow-[0_8px_20px_rgba(0,0,0,0.7)]"
              : "scale-100 shadow-[0_6px_16px_rgba(0,0,0,0.65)]"
          }`}>
            {config.mediaShowCoverArt && mediaSession.track.thumbnail_base64 && !coverArtFailed ? (
              <img
                src={mediaSession.track.thumbnail_base64}
                alt="Album Cover"
                onError={() => setCoverArtFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <svg
                className="w-6 h-6 text-[#93c5fd]"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
              </svg>
            )}
          </div>
          <div
            key={mediaSession.track.title || "unknown-track"}
            className="flex flex-col min-w-0 flex-1 overflow-hidden justify-center orbit-track-enter"
          >
            <span
              className="text-[14.5px] font-extrabold text-white orbit-keep-white leading-tight truncate tracking-tight"
              title={mediaSession.track.title}
            >
              {mediaSession.track.title || "Unknown Track"}
            </span>
            <span
              className="text-[12px] font-bold leading-tight truncate mt-0.5"
              style={{ color: "var(--theme-accent)" }}
              title={mediaSession.track.artist}
            >
              {mediaSession.track.artist || "Unknown Artist"}
            </span>
            {!config.mediaCompactMode && <span
              className="text-[9.5px] font-bold uppercase tracking-wider text-slate-300/75 leading-tight truncate mt-0.5"
              title={mediaSession.track.album || mediaSession.source_title}
            >
              {mediaSession.track.album || mediaSession.source_title}
            </span>}
          </div>
        </div>

        {/* Progress Scrubber Row */}
        <div className="flex items-center space-x-2 w-full relative z-10">
          <span className="text-[10px] font-bold tabular-nums text-white orbit-keep-white w-7 text-right shrink-0">
            {formatSeconds(displayPos)}
          </span>
          <div className="relative flex-1 flex items-center h-4">
            {/* Visual Track Bar */}
            <div className="w-full h-[3.5px] rounded-full bg-white/25 relative overflow-visible">
              {/* Filled Blue Bar */}
              <div
                className="h-full rounded-full"
                style={{ width: `${progressPercent}%`, background: "linear-gradient(90deg, var(--theme-accent-secondary), var(--theme-accent))", boxShadow: "0 0 10px color-mix(in srgb, var(--theme-accent) 85%, transparent)" }}
              />
              {/* Glowing White Circular Thumb with Translucent Blue Halo Ring */}
              <div
                style={{
                  position: "absolute",
                  left: `${progressPercent}%`,
                  top: "50%",
                  transform: "translate(-50%, -50%)",
                  width: "9px",
                  height: "9px",
                  borderRadius: "9999px",
                  background: "#ffffff",
                  boxShadow:
                    "0 0 0 4.5px color-mix(in srgb, var(--theme-accent) 38%, transparent), 0 0 12px color-mix(in srgb, var(--theme-accent) 95%, transparent)",
                  pointerEvents: "none",
                }}
              />
            </div>
            {/* Interactive Range Input Overlay */}
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.1}
              disabled={!canSeek || !isTimelineReliable}
              value={displayPos}
              onPointerDown={onSeekPointerDown}
              onChange={onSeekChange}
              onPointerUp={onSeekPointerUp}
              onPointerCancel={onSeekPointerCancel}
              onClick={(e) => e.stopPropagation()}
              onKeyUp={onSeekKeyUp}
              aria-label="Track progress"
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={Math.round(displayPos)}
              aria-valuetext={`${formatSeconds(displayPos)} of ${formatSeconds(
                duration
              )}`}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10 disabled:cursor-default"
            />
          </div>
          <span className="text-[10px] font-bold tabular-nums text-white orbit-keep-white w-7 text-left shrink-0">
            {formatSeconds(duration)}
          </span>
        </div>

        {/* Bottom Row — Full-Width Music Frequency Waves + Increased Gap Transport Controls */}
        <div className={`relative flex items-center justify-center w-full shrink-0 ${config.mediaCompactMode ? "h-[31px]" : "h-[38px]"}`}>
          {/* Full-Width Music Frequency Waves */}
          {config.mediaVisualizerMode !== "off" && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[34px] flex items-end justify-between px-0.5 z-0">
            {Array.from({ length: 40 }).map((_, idx) => {
              const isPlaying = mediaSession.playback_status === "playing";
              const isCenter = idx >= 12 && idx <= 27;
              const mirroredIndex = Math.min(idx, 39 - idx);
              const envelope = 0.92 - (mirroredIndex / 19) * 0.45;
              let height = 0.12;
              if (isPlaying) {
                if (hasAudioSignal && audioSpectrum?.waveBars && audioSpectrum.waveBars.length > 0) {
                  const sourceIdx = Math.floor((mirroredIndex / 19) * (audioSpectrum.waveBars.length - 1));
                  const val = config.mediaVisualizerMode === "beats"
                    ? audioSpectrum.compactBars[Math.min(3, Math.floor(mirroredIndex / 5))]
                    : audioSpectrum.waveBars[sourceIdx] ?? 0;
                  height = Math.max(0.16, Math.min(0.96, (0.12 + Math.pow(val, 0.72) * 0.95) * envelope));
                } else {
                  height = 0.12;
                }
              }

              if (isCenter) {
                height = height * 0.28;
              }

              const opacity = isCenter ? 0.22 : isPlaying ? 0.95 : 0.35;

              return (
                <div
                  key={idx}
                  className="w-[2.5px] h-full rounded-full origin-bottom transition-transform duration-100"
                  style={{
                    transform: `scaleY(${height.toFixed(2)})`,
                    opacity,
                    background: "linear-gradient(180deg, color-mix(in srgb, var(--theme-accent) 45%, white) 0%, var(--theme-accent) 55%, color-mix(in srgb, var(--theme-accent-secondary) 30%, transparent) 100%)",
                    boxShadow: "0 0 6px color-mix(in srgb, var(--theme-accent) 65%, transparent)",
                  }}
                />
              );
            })}
          </div>}

          {/* Center Transport Buttons with Shuffle + Favorite (gap-4 = 16px) */}
          <div className="relative z-10 flex items-center justify-center gap-4">
            <button
              type="button"
              title={
                mediaSession.controls.can_shuffle
                  ? mediaSession.controls.is_shuffle_active
                    ? "Shuffle On — Click to turn off"
                    : "Shuffle Off — Click to shuffle"
                  : "Shuffle not supported by this player"
              }
              aria-label="Toggle shuffle"
              disabled={isMediaCommandPending || !mediaSession.controls.can_shuffle}
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand("shuffle");
              }}
              className={`w-7 h-7 rounded-full border shadow-[0_2px_8px_rgba(0,0,0,0.45),inset_0_1px_1px_rgba(255,255,255,0.22)] flex items-center justify-center transition-all duration-150 cursor-pointer hover:scale-110 active:scale-90 disabled:opacity-30 disabled:cursor-not-allowed ${
                mediaSession.controls.is_shuffle_active
                  ? "text-white ring-1 ring-white/40"
                  : "text-white/75 hover:text-white"
              } ${isMediaCommandPending ? "pointer-events-none opacity-40" : ""}`}
              style={{
                background: mediaSession.controls.is_shuffle_active
                  ? "color-mix(in srgb, var(--theme-accent) 45%, #0f172a)"
                  : "color-mix(in srgb, var(--theme-accent-secondary) 28%, #0f172a)",
                borderColor: mediaSession.controls.is_shuffle_active
                  ? "var(--theme-accent)"
                  : "color-mix(in srgb, var(--theme-accent) 35%, transparent)",
              }}
            >
              <Shuffle className="w-3.5 h-3.5" strokeWidth={2.3} />
            </button>

            <button
              type="button"
              title="Previous"
              aria-label="Previous track"
              disabled={
                isMediaCommandPending || !mediaSession.controls.can_skip_previous
              }
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand("previous");
              }}
              className={`w-8 h-8 rounded-full border shadow-[0_2px_8px_rgba(0,0,0,0.45),inset_0_1px_1px_rgba(255,255,255,0.28)] flex items-center justify-center text-white orbit-keep-white hover:scale-110 active:scale-90 transition-transform duration-150 cursor-pointer disabled:opacity-35 ${
                isMediaCommandPending ? "pointer-events-none opacity-40" : ""
              }`}
              style={{ background: "color-mix(in srgb, var(--theme-accent-secondary) 35%, #0f172a)", borderColor: "color-mix(in srgb, var(--theme-accent) 45%, transparent)" }}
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
                <polyline points="11 17 6 12 11 7" />
                <polyline points="18 17 13 12 18 7" />
              </svg>
            </button>

            <button
              type="button"
              title={
                mediaSession.playback_status === "playing" ? "Pause" : "Play"
              }
              aria-label={
                mediaSession.playback_status === "playing"
                  ? "Pause playback"
                  : "Start playback"
              }
              disabled={
                isMediaCommandPending ||
                (mediaSession.playback_status === "playing"
                  ? !mediaSession.controls.can_pause
                  : !mediaSession.controls.can_play)
              }
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand("toggle");
              }}
              className={`w-10 h-10 rounded-full border-[1.5px] shadow-[0_0_18px_color-mix(in_srgb,var(--theme-accent)_85%,transparent),inset_0_1.5px_2px_rgba(255,255,255,0.65)] flex items-center justify-center text-white orbit-keep-white hover:scale-110 active:scale-90 transition-transform duration-150 cursor-pointer disabled:opacity-35 ${
                isMediaCommandPending
                  ? "opacity-60 cursor-wait pointer-events-none"
                  : ""
              }`}
              style={{ background: "linear-gradient(180deg, color-mix(in srgb, var(--theme-accent) 65%, white), color-mix(in srgb, var(--theme-accent-secondary) 75%, #111827))", borderColor: "color-mix(in srgb, var(--theme-accent) 80%, white)" }}
            >
              {mediaSession.playback_status === "playing" ? (
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <rect x="6" y="5" width="4" height="14" rx="1.5" />
                  <rect x="14" y="5" width="4" height="14" rx="1.5" />
                </svg>
              ) : (
                <svg className="w-5 h-5 fill-current translate-x-0.5" viewBox="0 0 24 24">
                  <polygon points="6 4 20 12 6 20 6 4" />
                </svg>
              )}
            </button>

            <button
              type="button"
              title="Next"
              aria-label="Next track"
              disabled={
                isMediaCommandPending || !mediaSession.controls.can_skip_next
              }
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand("next");
              }}
              className={`w-8 h-8 rounded-full border shadow-[0_2px_8px_rgba(0,0,0,0.45),inset_0_1px_1px_rgba(255,255,255,0.28)] flex items-center justify-center text-white orbit-keep-white hover:scale-110 active:scale-90 transition-transform duration-150 cursor-pointer disabled:opacity-35 ${
                isMediaCommandPending ? "pointer-events-none opacity-40" : ""
              }`}
              style={{ background: "color-mix(in srgb, var(--theme-accent-secondary) 35%, #0f172a)", borderColor: "color-mix(in srgb, var(--theme-accent) 45%, transparent)" }}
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
                <polyline points="13 17 18 12 13 7" />
                <polyline points="6 17 11 12 6 7" />
              </svg>
            </button>

            <button
              type="button"
              title={isTrackFavorite ? "Remove from ORBIT Favorites" : "Favorite in ORBIT"}
              aria-label={isTrackFavorite ? "Remove track from favorites" : "Favorite track in ORBIT"}
              onClick={(e) => {
                e.stopPropagation();
                toggleTrackFavorite();
              }}
              className={`w-7 h-7 rounded-full border shadow-[0_2px_8px_rgba(0,0,0,0.45),inset_0_1px_1px_rgba(255,255,255,0.22)] flex items-center justify-center transition-all duration-150 cursor-pointer hover:scale-110 active:scale-90 ${
                isTrackFavorite
                  ? "text-rose-400 border-rose-400/75 bg-rose-500/25 shadow-[0_0_12px_rgba(244,63,94,0.45)]"
                  : "text-white/75 hover:text-rose-300"
              }`}
              style={
                isTrackFavorite
                  ? undefined
                  : {
                      background: "color-mix(in srgb, var(--theme-accent-secondary) 28%, #0f172a)",
                      borderColor: "color-mix(in srgb, var(--theme-accent) 35%, transparent)",
                    }
              }
            >
              <Heart
                className={`w-3.5 h-3.5 ${isTrackFavorite ? "fill-rose-400" : ""}`}
                strokeWidth={2.3}
              />
            </button>
          </div>
        </div>
      </div>
    );
  }

  /* Expanded Idle Home: restrained clock, date, and privacy controls. */
  return (
    <div className="flex flex-col justify-between h-full text-center select-none relative pt-0.5 pb-1">
      {/* Top Header Row with Left, Center (Privacy Pill / Indicator), and Right Controls */}
      <div className="relative z-10 flex items-center justify-between w-full h-6 shrink-0 px-0.5">
        {/* Top-Left File Shelf Toggle Pill & Optional Back-to-Music Pill */}
        <div className="flex items-center space-x-1.5 min-w-0">
          {isMediaActive && mediaSession && (showTimerOverlay || homeSubView === "clock") && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowTimerOverlay(false);
                setHomeSubView("auto");
              }}
              className="px-2.5 py-0.5 rounded-full orbit-pill-badge-3d flex items-center space-x-1.5 text-amber-300 border border-amber-400/40 hover:bg-white/10 hover:text-white transition-all cursor-pointer shadow-sm shrink-0"
              title="Return to Media Player"
            >
              <span className="text-[10.5px]">←</span>
              <span className="text-[11px] font-bold">Music</span>
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
            </button>
          )}
          {isCallOrPrivacyActive && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHomeSubView("call");
              }}
              className="px-2.5 py-0.5 rounded-full orbit-pill-badge-3d flex items-center space-x-1 text-emerald-300 border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 transition-colors cursor-pointer shrink-0"
              title="Active Call / Sensor — Click to view Call Deck"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-[11px] font-bold">Call</span>
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowFileShelf?.(true);
            }}
            className="px-2.5 py-0.5 rounded-full orbit-top-control-pill orbit-pill-badge-3d flex items-center space-x-1 hover:brightness-110 transition-colors cursor-pointer shrink-0"
            style={{ color: activeThemeMeta.accent || "var(--theme-accent)" }}
            title={`Open File Shelf (${shelfItems.length} item${
              shelfItems.length === 1 ? "" : "s"
            })`}
          >
            <svg
              className="w-3.5 h-3.5"
              style={{ color: activeThemeMeta.accent || "var(--theme-accent)" }}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span
              className="text-[11px] font-bold tabular-nums"
              style={{ color: "var(--island-text)" }}
            >
              Shelf {shelfItems.length > 0 ? `(${shelfItems.length})` : ""}
            </span>
          </button>
        </div>

        {/* Optional Center Today's Schedule Event Pill (uses empty header gap cleanly) */}
        {todayNextEvent && placeEventInHeader && (
          <div className="flex-1 min-w-0 flex justify-center px-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCalendarSection?.();
              }}
              className="px-2.5 py-0.5 rounded-full orbit-pill-badge-3d flex items-center space-x-1 hover:bg-white/15 transition-colors cursor-pointer max-w-full min-w-0"
              style={{
                color:
                  todayNextEvent.category === "exam"
                    ? "#fb7185"
                    : todayNextEvent.category === "deadline"
                    ? "#f97316"
                    : todayNextEvent.category === "holiday"
                    ? "#34d399"
                    : todayNextEvent.category === "meeting" || todayNextEvent.category === "event"
                    ? "#fbbf24"
                    : todayNextEvent.category === "class"
                    ? "#38bdf8"
                    : activeThemeMeta.color,
              }}
              title={`Today's Schedule: ${todayNextEvent.title} — Click to open Calendar`}
            >
              <span className="text-[10px] shrink-0">📅</span>
              <span className="text-[10.5px] font-bold truncate">
                {todayNextEvent.title}
              </span>
            </button>
          </div>
        )}

        {/* Top-Right Notifications & Visible Settings Button */}
        <div className="flex items-center space-x-1.5 shrink-0">
          {notificationSnapshot &&
            notificationSnapshot.totalCount > 0 &&
            config.notificationsEnabled && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (
                    notificationSnapshot?.notifications &&
                    notificationSnapshot.notifications.length > 0
                  ) {
                    onViewNotification(notificationSnapshot.notifications[0]);
                  } else {
                    setShowHomeNotifications(true);
                  }
                }}
                className="px-2.5 py-0.5 rounded-full orbit-top-control-pill orbit-pill-badge-3d flex items-center space-x-1 hover:brightness-110 transition-colors cursor-pointer"
                style={{ color: activeThemeMeta.accent || "var(--theme-accent)" }}
                title={`${notificationSnapshot.totalCount} unread notification${
                  notificationSnapshot.totalCount > 1 ? "s" : ""
                }`}
              >
                <svg
                  className="w-3.5 h-3.5"
                  style={{ color: activeThemeMeta.accent || "var(--theme-accent)" }}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
                <span
                  className="text-[11px] font-bold tabular-nums"
                  style={{ color: "var(--island-text)" }}
                >
                  {notificationSnapshot.totalCount}
                </span>
              </button>
            )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              ipc.openSettingsWindow().catch(() => {});
            }}
            className="px-2 py-0.5 rounded-full orbit-top-control-pill orbit-pill-badge-3d flex items-center space-x-1 hover:brightness-110 transition-colors cursor-pointer shrink-0"
            style={{ color: activeThemeMeta.accent || "var(--theme-accent)" }}
            title="Open ORBIT Settings (or Right-Click Island)"
          >
            <svg
              className="w-3.5 h-3.5"
              style={{ color: activeThemeMeta.accent || "var(--theme-accent)" }}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Main Center Stage: 3D Floating Clock Typography & Date Subtitle */}
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center relative">
        {/* 3D Floating Clock Typography (steps down cleanly when bottom privacy/event pills are active) */}
        <div
          className={`relative z-10 ${
            hasBottomExtraPill ? "text-[38px]" : "text-[48px]"
          } font-bold tracking-tight flex items-baseline justify-center leading-none select-none tabular-nums orbit-clock-3d transition-[font-size] duration-150`}
          style={{
            color: "var(--island-text)",
          }}
        >
          <span>{timeDisplay.timeStr}</span>
          {timeDisplay.ampm && (
            <span
              className={`${
                hasBottomExtraPill ? "text-[13px] ml-1.5" : "text-[15px] ml-2"
              } font-semibold uppercase align-baseline`}
              style={{ color: "var(--island-muted)" }}
            >
              {timeDisplay.ampm}
            </span>
          )}
        </div>

        {/* Date Subtitle */}
        <div
          className={`relative z-10 ${
            hasBottomExtraPill ? "text-[12.5px] mt-0" : "text-[13.5px] mt-0.5"
          } font-bold tracking-normal leading-tight`}
          style={{ color: "var(--island-text)", opacity: 0.92 }}
        >
          {formattedDate}
        </div>
      </div>

      {/* Bottom Controls Area: Compact Event/Privacy Pill (when needed) AND Pinned Focus Timers */}
      <div className="relative z-10 flex flex-col items-center justify-center space-y-1 shrink-0 pb-0.5">
        {hasBottomExtraPill && (
          <div className="flex items-center justify-center gap-1.5 max-w-[332px] w-full">
            {todayNextEvent && !placeEventInHeader && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenCalendarSection?.();
                }}
                className="px-2.5 py-0.5 rounded-full orbit-pill-badge-3d flex items-center space-x-1 hover:bg-white/15 transition-colors cursor-pointer min-w-0 max-w-[160px]"
                style={{
                  color:
                    todayNextEvent.category === "exam"
                      ? "#fb7185"
                      : todayNextEvent.category === "deadline"
                      ? "#f97316"
                      : todayNextEvent.category === "holiday"
                      ? "#34d399"
                      : todayNextEvent.category === "meeting" || todayNextEvent.category === "event"
                      ? "#fbbf24"
                      : todayNextEvent.category === "class"
                      ? "#38bdf8"
                      : activeThemeMeta.color,
                }}
                title={`Today's Schedule: ${todayNextEvent.title} — Click to open Calendar`}
              >
                <span className="text-[10px] shrink-0">📅</span>
                <span className="text-[10px] font-bold truncate">
                  {todayNextEvent.title}
                </span>
              </button>
            )}
            {expandedPrivacySentence && (
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  const app = privacyState?.microphoneApp || privacyState?.cameraApp || "";
                  if (app) {
                    ipc.activateAppSource("", app, null).catch(() => {});
                  }
                }}
                className="px-2.5 py-0.5 rounded-full orbit-pill-badge-3d flex items-center space-x-1 text-[10px] font-semibold min-w-0 max-w-[300px] truncate cursor-pointer hover:bg-white/15 transition-colors"
                style={{ color: "var(--island-muted)" }}
                title="Click to jump to active call/app window"
              >
                {privacyState?.cameraActive && (
                  <svg
                    className="w-3 h-3 shrink-0"
                    style={{ color: "#22c55e", filter: "drop-shadow(0 0 4px #22c55e80)" }}
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d="M4 7a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1.6l3.4-2.1a.8.8 0 0 1 1.2.7v9.6a.8.8 0 0 1-1.2.7L15 15.4V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z" />
                  </svg>
                )}
                {privacyState?.microphoneActive && (
                  <svg
                    className="w-3 h-3 shrink-0"
                    style={{ color: "#facc15", filter: "drop-shadow(0 0 4px #facc1580)" }}
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zm-6 8a1 1 0 1 1 2 0 4 4 0 0 0 8 0 1 1 0 1 1 2 0 6 6 0 0 1-5 5.9V20h2a1 1 0 1 1 0 2H9a1 1 0 1 1 0-2h2v-3.1A6 6 0 0 1 6 11z" />
                  </svg>
                )}
                <span className="truncate">{expandedPrivacySentence}</span>
                {callDurationSecs !== null && callDurationSecs !== undefined && callDurationSecs > 0 && (
                  <span className="text-[10px] font-bold text-emerald-400 tabular-nums ml-0.5 pl-1 border-l border-white/20 shrink-0">
                    📞 {formatSeconds(callDurationSecs)}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Quick-Timer Bar / Active Countdown Bar */}
        <div className="flex items-center justify-center">
        {timerRemainingSecs > 0 ? (
          <div className="flex items-center space-x-1.5 px-3 py-0.5 rounded-full orbit-pill-badge-3d text-[11px] font-bold text-amber-300 shadow-[0_0_8px_rgba(245,158,11,0.25)] select-none">
            {/* Cycle label button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const labels = ["Focus", "Break", "Workout"];
                const nextIdx = (labels.indexOf(timerLabel) + 1) % labels.length;
                onChangeTimerLabel?.(labels[nextIdx]);
              }}
              className="px-2 py-0.5 rounded text-[10px] uppercase font-extrabold tracking-wider bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 transition-colors cursor-pointer"
              title="Click to cycle timer label"
            >
              {timerLabel}
            </button>

            <span className={`w-2 h-2 rounded-full ${isTimerPaused ? "bg-amber-400" : "bg-amber-400 animate-pulse"}`} />
            <span className="tabular-nums font-bold tracking-tight">
              {formatSeconds(timerRemainingSecs)}
            </span>

            {/* Pause / Resume */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (isTimerPaused) {
                  onResumeTimer?.();
                } else {
                  onPauseTimer?.();
                }
              }}
              className="p-1 rounded hover:bg-white/10 text-white/80 hover:text-white transition-colors cursor-pointer"
              title={isTimerPaused ? "Resume timer" : "Pause timer"}
            >
              {isTimerPaused ? (
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              ) : (
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                </svg>
              )}
            </button>

            {/* Reset */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onResetTimer?.();
              }}
              className="p-1 rounded hover:bg-white/10 text-white/80 hover:text-white transition-colors cursor-pointer"
              title="Reset countdown"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            </button>

            {/* Stop */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onStopTimer?.();
              }}
              className="p-1 rounded hover:bg-rose-500/20 text-white/60 hover:text-rose-300 transition-colors cursor-pointer"
              title="Stop timer"
            >
              ✕
            </button>
          </div>
        ) : (
          <div className="flex items-center space-x-1.5 py-0.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const labels = ["Focus", "Break", "Workout"];
                const nextIdx = (labels.indexOf(timerLabel) + 1) % labels.length;
                onChangeTimerLabel?.(labels[nextIdx]);
              }}
              className="px-2 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wider orbit-pill-badge-3d hover:bg-white/20 transition-colors cursor-pointer"
              style={{ color: "var(--island-text)" }}
              title="Click to cycle timer category"
            >
              {timerLabel}:
            </button>
            {[
              { label: "5m", secs: 300 },
              { label: "15m", secs: 900 },
            ].map(({ label, secs }) => {
              const isPresetActive = timerRemainingSecs > 0 && timerTotalSecs === secs;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onStartTimer?.(secs, timerLabel);
                  }}
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold orbit-pill-badge-3d transition-all cursor-pointer group ${
                    isPresetActive
                      ? "orbit-keep-white !text-white shadow-md ring-1 ring-white/60"
                      : "hover:!bg-[var(--theme-accent)] hover:!text-white hover:border-transparent hover:orbit-keep-white"
                  }`}
                  style={{
                    color: isPresetActive ? "#ffffff" : "var(--island-text)",
                    backgroundColor: isPresetActive
                      ? (activeThemeMeta.accent || "var(--theme-accent)")
                      : undefined,
                  }}
                  title={`Start ${label} ${timerLabel.toLowerCase()} timer`}
                >
                  <span className={isPresetActive ? "orbit-keep-white" : "group-hover:orbit-keep-white"}>
                    {label}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowCustomTimerPicker(true);
              }}
              className="px-2.5 py-0.5 rounded-full text-[11px] font-bold orbit-pill-badge-3d hover:!bg-sky-500/35 hover:!border-sky-300/80 hover:!text-white transition-all cursor-pointer flex items-center space-x-1"
              style={{ color: "var(--island-text)" }}
              title="Set custom round-clock timer (hours & minutes)"
            >
              <Clock className="w-3 h-3" strokeWidth={2.2} />
              <span>Custom</span>
            </button>
          </div>
        )}
      </div>
    </div>
  </div>
  );
};
