import React, { useEffect, useRef, useState } from "react";
import { listen, emit } from "@tauri-apps/api/event";
import orbitIcon from "../../src-tauri/icons/128x128.png";
import {
  RefreshCw,
  X,
  Check,
  Cpu,
  Bell,
  Shield,
  Sparkles,
  Type,
  HelpCircle,
  RotateCcw,
  FolderOpen,
  Keyboard,
  EyeOff,
  Video,
  Activity,
  Image as ImageIcon,
  Calendar,
  Upload,
  FileText,
  Trash2,
  GraduationCap,
  Briefcase,
  Palette,
  Music,
  ExternalLink,
  ShieldCheck,
  Sliders,
  Zap,
  Globe,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { useConfigStore } from "../core/stores/useConfigStore";
import { ipc } from "../core/ipc/client";
import { MemoryReport } from "../core/types/telemetry";
import { AppConfig, createDefaultAppConfig, normalizeGlassPreset } from "../core/types/config";
import { HardwareMetrics } from "../core/types/hardware";
import { PrivacyState } from "../core/types/notifications";
import { THEMES, getThemeMeta } from "../core/theme";
import packageJson from "../../package.json";
import { GlassLayers } from "./island/GlassLayers";

type SettingsTab =
  | "appearance"
  | "island"
  | "media"
  | "privacy"
  | "shortcuts"
  | "shelf"
  | "performance";

const NAV_ITEMS: {
  id: SettingsTab;
  label: string;
  subtitle: string;
  Icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: "appearance", label: "Appearance", subtitle: "Themes, glass & fonts", Icon: Palette },
  { id: "island", label: "Island & Controls", subtitle: "Position, tray & top", Icon: Sliders },
  { id: "media", label: "Media Player", subtitle: "Artwork & visualizer", Icon: Music },
  { id: "privacy", label: "Notifications & Privacy", subtitle: "Alerts, stealth & sensors", Icon: ShieldCheck },
  { id: "shortcuts", label: "Shortcuts & Schedule", subtitle: "Hotkeys & calendar sync", Icon: Keyboard },
  { id: "shelf", label: "Shelf & Storage", subtitle: "Files, pins & resets", Icon: FolderOpen },
  { id: "performance", label: "Performance & About", subtitle: "RAM boost & diagnostics", Icon: Cpu },
];

const FONT_PRESETS: {
  id: AppConfig["fontFamily"];
  name: string;
  desc: string;
  preview: string;
  className: string;
}[] = [
  { id: "inter", name: "Modern UI", desc: "Clean geometric sans", preview: "12:30 PM · Focus", className: "orbit-font-inter" },
  { id: "bold", name: "SF Pro Bold", desc: "High-impact bold display", preview: "12:30 PM · Focus", className: "orbit-font-bold" },
  { id: "claude", name: "Claude Editorial", desc: "Warm book serif", preview: "12:30 PM · Focus", className: "orbit-font-claude" },
  { id: "mono", name: "Developer Mono", desc: "Code-grade precision", preview: "12:30 PM · Focus", className: "orbit-font-mono" },
  { id: "rounded", name: "Soft Rounded", desc: "Friendly curved geometry", preview: "12:30 PM · Focus", className: "orbit-font-rounded" },
  { id: "cyber", name: "Cyber HUD", desc: "Wide futuristic display", preview: "12:30 PM · Focus", className: "orbit-font-cyber" },
];

const GLASS_STYLES: {
  id: "normal" | "realistic" | "blurred" | "opaque";
  mode: "glass" | "smoked" | "frosted" | "solid";
  opacity: 20 | 50 | 80 | 100;
  name: string;
  description: string;
  sample: string;
}[] = [
  { id: "normal", mode: "glass", opacity: 20, name: "Normal", description: "Clear surface · light blur", sample: "from-cyan-100 via-white to-slate-200" },
  { id: "realistic", mode: "smoked", opacity: 50, name: "Realistic", description: "Soft depth · theme tint", sample: "from-sky-200 via-indigo-100 to-slate-300" },
  { id: "blurred", mode: "frosted", opacity: 80, name: "Blurred", description: "Frosted · stronger blur", sample: "from-slate-300 via-slate-100 to-cyan-100" },
  { id: "opaque", mode: "solid", opacity: 100, name: "Opaque", description: "Solid · lowest CPU/GPU", sample: "from-slate-700 via-slate-800 to-slate-950" },
];

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  accentClass?: string;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  label,
  accentClass = "bg-cyan-500",
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:ring-offset-1 ${
      checked ? accentClass : "bg-slate-600/70"
    }`}
  >
    <span
      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
        checked ? "translate-x-6" : "translate-x-1"
      }`}
    />
  </button>
);

export const SettingsApp: React.FC = () => {
  const { config, loadConfig, updateConfig, isSaving } = useConfigStore();
  const [formData, setFormData] = useState<AppConfig>(config);
  const formDataRef = useRef<AppConfig>(config);
  formDataRef.current = formData;

  const [activeTab, setActiveTab] = useState<SettingsTab>("appearance");
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "success" | "error">("idle");
  const [saveErrorText, setSaveErrorText] = useState<string | null>(null);
  const saveStatusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textDebounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSavesRef = useRef(0);

  const [settingsAppearance, setSettingsAppearance] = useState<"system" | "light" | "dark" | "orbit">(() => {
    try {
      const saved = localStorage.getItem("orbit_settings_appearance");
      if (saved === "system" || saved === "light" || saved === "dark" || saved === "orbit") return saved;
      const legacy = localStorage.getItem("orbit_settings_ui_mode");
      return legacy === "light" ? "light" : "system";
    } catch {
      return "system";
    }
  });
  const [systemIsLight, setSystemIsLight] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches === true
  );

  const [telemetry, setTelemetry] = useState<MemoryReport | null>(null);
  const [hardwareStatus, setHardwareStatus] = useState<HardwareMetrics | null>(null);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);
  const [privacyState, setPrivacyState] = useState<PrivacyState | null>(null);
  const [isTestingPrivacy, setIsTestingPrivacy] = useState(false);
  const privacyTestUntilRef = useRef(0);
  const [notifAccessStatus, setNotifAccessStatus] = useState<string>("unspecified");
  const [isRequestingNotif, setIsRequestingNotif] = useState(false);
  const [clearNotifMessage, setClearNotifMessage] = useState<string | null>(null);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [logPathMessage, setLogPathMessage] = useState<string | null>(null);
  const [calendarImportMsg, setCalendarImportMsg] = useState<string | null>(null);
  const [isImportingCalendar, setIsImportingCalendar] = useState(false);
  const [showPrivacyTerms, setShowPrivacyTerms] = useState(false);
  const [destinationName, setDestinationName] = useState("");
  const [destinationUrl, setDestinationUrl] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [isBoostingRam, setIsBoostingRam] = useState(false);
  const [ramBoostMessage, setRamBoostMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!window.matchMedia) return;
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (event: MediaQueryListEvent) => setSystemIsLight(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    return () => {
      if (saveStatusTimer.current) clearTimeout(saveStatusTimer.current);
      if (textDebounceTimer.current) clearTimeout(textDebounceTimer.current);
    };
  }, []);

  const persistConfig = (next: AppConfig): Promise<void> => {
    pendingSavesRef.current += 1;
    const run = async () => {
      if (saveStatusTimer.current) clearTimeout(saveStatusTimer.current);
      setSaveStatus("saving");
      setSaveErrorText(null);
      const ok = await updateConfig(next);
      pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
      if (pendingSavesRef.current > 0) return;
      if (ok) {
        setSaveStatus("success");
        saveStatusTimer.current = setTimeout(() => setSaveStatus("idle"), 2000);
      } else {
        setSaveStatus("error");
        setSaveErrorText(useConfigStore.getState().error || "Failed to save setting");
        saveStatusTimer.current = setTimeout(() => {
          setSaveStatus("idle");
          setSaveErrorText(null);
        }, 3500);
      }
    };
    saveChainRef.current = saveChainRef.current.then(run, run);
    return saveChainRef.current;
  };

  // Instant apply & persist for toggles, buttons, selects, and theme picks
  const applyPatch = (patch: Partial<AppConfig>) => {
    if (textDebounceTimer.current) {
      clearTimeout(textDebounceTimer.current);
      textDebounceTimer.current = null;
    }
    const next = normalizeGlassPreset({ ...formDataRef.current, ...patch });
    setFormData(next);
    formDataRef.current = next;
    void persistConfig(next);
  };

  // Debounced persist for free-text / numeric inputs
  const applyPatchDebounced = (patch: Partial<AppConfig>, delayMs = 350) => {
    const next = normalizeGlassPreset({ ...formDataRef.current, ...patch });
    setFormData(next);
    formDataRef.current = next;
    if (textDebounceTimer.current) clearTimeout(textDebounceTimer.current);
    textDebounceTimer.current = setTimeout(() => {
      textDebounceTimer.current = null;
      void persistConfig(formDataRef.current);
    }, delayMs);
  };

  const selectSettingsAppearance = (appearance: "system" | "light" | "dark" | "orbit") => {
    setSettingsAppearance(appearance);
    try {
      localStorage.setItem("orbit_settings_appearance", appearance);
    } catch {}
  };

  useEffect(() => {
    loadConfig();
    ipc.getHardwareMetrics().then(setHardwareStatus).catch(() => {});
    ipc
      .getMemoryMetrics()
      .then((report) => {
        setTelemetry(report);
        setTelemetryError(null);
      })
      .catch((err) => setTelemetryError(String(err)));
    ipc.getNotificationAccessStatus().then(setNotifAccessStatus).catch(() => {});
    ipc.getPrivacyState().then(setPrivacyState).catch(() => {});

    const unlistenPrivacy = listen<PrivacyState>("privacy-state-changed", (event) => {
      if (event.payload.cameraApp?.includes("(Test)") || event.payload.microphoneApp?.includes("(Test)")) {
        privacyTestUntilRef.current = Date.now() + 5000;
      } else if (Date.now() < privacyTestUntilRef.current) {
        return;
      }
      setPrivacyState(event.payload);
    });

    const unlistenPrivacyTestFinished = listen<PrivacyState>("privacy-test-finished", (event) => {
      privacyTestUntilRef.current = 0;
      setPrivacyState(event.payload);
    });

    const unlistenConfig = listen<AppConfig>("config-changed", (event) => {
      const normalized = normalizeGlassPreset(event.payload);
      useConfigStore.setState({ config: normalized });
      // Do not overwrite local in-progress edits while serialized saves or debounced inputs are pending.
      if (pendingSavesRef.current > 0 || textDebounceTimer.current !== null) {
        return;
      }
      setFormData(normalized);
      formDataRef.current = normalized;
    });

    const unlistenHardware = listen<HardwareMetrics>("hardware-metrics-changed", (event) => {
      setHardwareStatus(event.payload);
    });

    return () => {
      unlistenConfig.then((u) => u());
      unlistenPrivacy.then((u) => u());
      unlistenPrivacyTestFinished.then((u) => u());
      unlistenHardware.then((u) => u());
    };
  }, [loadConfig]);

  useEffect(() => {
    if (pendingSavesRef.current > 0 || textDebounceTimer.current !== null) {
      return;
    }
    setFormData(config);
    formDataRef.current = config;
  }, [config]);

  const handleClose = async () => {
    try {
      await ipc.closeSettingsWindow();
    } catch (err) {
      console.error(err);
    }
  };

  const handleRequestNotifAccess = async () => {
    setIsRequestingNotif(true);
    try {
      const res = await ipc.requestNotificationAccess();
      setNotifAccessStatus(res);
    } catch (err) {
      console.error("Failed to request notification access:", err);
    } finally {
      setIsRequestingNotif(false);
    }
  };

  const handleClearNotifications = async () => {
    try {
      await ipc.clearAllNotifications();
      setClearNotifMessage("Cleared all queued notifications.");
      setTimeout(() => setClearNotifMessage(null), 3000);
    } catch {
      setClearNotifMessage("Failed to clear notifications.");
      setTimeout(() => setClearNotifMessage(null), 3000);
    }
  };

  const handleTestPrivacy = async () => {
    if (isTestingPrivacy) return;
    setIsTestingPrivacy(true);
    try {
      await ipc.triggerPrivacyTest();
    } catch (err) {
      console.error("Failed to trigger privacy test:", err);
    } finally {
      setTimeout(() => setIsTestingPrivacy(false), 4500);
    }
  };

  const handleCustomImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, 64, 64);
          const dataUrl = canvas.toDataURL("image/png");
          applyPatch({ customRightImageBase64: dataUrl });
        }
      };
      if (typeof event.target?.result === "string") {
        img.src = event.target.result;
      }
    };
    reader.readAsDataURL(file);
  };

  const handleResetDefaults = async () => {
    const defaults: AppConfig = { ...createDefaultAppConfig(), onboardingCompleted: true };
    setFormData(defaults);
    formDataRef.current = defaults;
    await persistConfig(defaults);
    setResetMessage("Settings restored to defaults and saved.");
    setTimeout(() => setResetMessage(null), 4000);
  };

  const handleClearLocalData = async () => {
    try {
      await ipc.clearLocalData();
      localStorage.removeItem("orbit_shelf_snippets");
      sessionStorage.removeItem("orbit_shelf_temporary_snippets");
      setResetMessage("Local reminders, Shelf items, and saved snippets cleared.");
      setTimeout(() => setResetMessage(null), 4000);
    } catch (err) {
      setResetMessage(`Failed to clear local data: ${err}`);
      setTimeout(() => setResetMessage(null), 4000);
    }
  };

  const handleFullReset = async () => {
    try {
      await ipc.clearLocalData();
      localStorage.removeItem("orbit_onboarding_seen");
      localStorage.removeItem("orbit_timer_state");
      localStorage.removeItem("orbit_weather_cache");
      localStorage.removeItem("orbit_shelf_snippets");
      sessionStorage.removeItem("orbit_shelf_temporary_snippets");
      const defaults = createDefaultAppConfig();
      setFormData(defaults);
      formDataRef.current = defaults;
      await persistConfig(defaults);
      await emit("replay-onboarding", {});
      setResetMessage("Full reset complete! Guided tour started on the island.");
      setTimeout(() => setResetMessage(null), 5000);
    } catch (err) {
      setResetMessage(`Reset failed: ${err}`);
      setTimeout(() => setResetMessage(null), 4000);
    }
  };

  const handleReplayTour = async () => {
    try {
      localStorage.removeItem("orbit_onboarding_seen");
      applyPatch({ onboardingCompleted: false });
      await emit("replay-onboarding", {});
      setResetMessage("Guided tour started on the ORBIT Island.");
      setTimeout(() => setResetMessage(null), 4500);
    } catch (err) {
      console.error(err);
    }
  };

  const handleImportCalendar = async (sourceTag: "academic" | "office" | "ics") => {
    setIsImportingCalendar(true);
    try {
      const count = await ipc.pickAndImportCalendar(sourceTag);
      setCalendarImportMsg(
        count > 0
          ? `Imported ${count} schedule event${count === 1 ? "" : "s"}.`
          : "No events imported (cancelled or empty file)."
      );
      setTimeout(() => setCalendarImportMsg(null), 5000);
    } catch (err) {
      setCalendarImportMsg(`Import failed: ${err}`);
      setTimeout(() => setCalendarImportMsg(null), 5000);
    } finally {
      setIsImportingCalendar(false);
    }
  };

  const handleClearImportedCalendar = async () => {
    try {
      const count = await ipc.clearImportedCalendar(null);
      setCalendarImportMsg(
        `Cleared ${count} imported event${count === 1 ? "" : "s"} (manual tasks kept).`
      );
      setTimeout(() => setCalendarImportMsg(null), 5000);
    } catch (err) {
      setCalendarImportMsg(`Clear failed: ${err}`);
      setTimeout(() => setCalendarImportMsg(null), 5000);
    }
  };

  const copyCsvTemplate = async () => {
    const sample =
      "Title,Date,Time,Category\nData Structures Final Exam,2026-11-15,09:30,Exam\nOperating Systems Lab,2026-11-18,14:00,Class\nSprint Review & Demo,2026-11-20,11:00,Meeting\nProject Milestone Submission,2026-11-22,23:59,Deadline\nThanksgiving Break,2026-11-26,09:00,Holiday\n";
    try {
      await navigator.clipboard.writeText(sample);
      setCalendarImportMsg("Copied sample CSV template to clipboard.");
    } catch {
      setCalendarImportMsg("Could not access clipboard.");
    }
    setTimeout(() => setCalendarImportMsg(null), 4000);
  };

  const handleRevealLogs = async () => {
    try {
      const path = await ipc.revealDiagnosticLog();
      setLogPathMessage(`Revealed: ${path}`);
      setTimeout(() => setLogPathMessage(null), 6000);
    } catch (err) {
      setLogPathMessage(`Failed to reveal log: ${err}`);
      setTimeout(() => setLogPathMessage(null), 4000);
    }
  };

  const handleRefreshMemory = async () => {
    try {
      const report = await ipc.getMemoryMetrics();
      setTelemetry(report);
      setTelemetryError(null);
    } catch (err) {
      setTelemetryError(String(err));
    }
  };

  const handleRamBoost = async () => {
    if (isBoostingRam) return;
    setIsBoostingRam(true);
    setRamBoostMessage(null);
    try {
      const res = await ipc.freeUpMemory();
      setRamBoostMessage(
        `Trimmed ${res.trimmedProcesses} process${res.trimmedProcesses === 1 ? "" : "es"} · ~${res.freedMb.toFixed(1)} MB reclaimed`
      );
      await handleRefreshMemory();
    } catch (err) {
      setRamBoostMessage(`RAM Boost failed: ${err}`);
    } finally {
      setIsBoostingRam(false);
    }
  };

  // Theme & Palette tokens for Settings Shell
  const orbitThemeId = config.theme === "system" ? (systemIsLight ? "light" : "black") : config.theme;
  const isOrbitTheme = settingsAppearance === "orbit";
  const isLight =
    settingsAppearance === "light" ||
    (settingsAppearance === "system" && systemIsLight) ||
    (isOrbitTheme && orbitThemeId === "light");
  const settingsThemeMeta = getThemeMeta(isOrbitTheme ? orbitThemeId : isLight ? "light" : "black");

  const shellStyle = {
    backgroundColor: isOrbitTheme ? `rgb(${settingsThemeMeta.surfaceBase})` : isLight ? "#f8fafc" : "#0a0e17",
    color: isOrbitTheme ? settingsThemeMeta.text : isLight ? "#0f172a" : "#f1f5f9",
  } as React.CSSProperties;

  const sidebarCls = isOrbitTheme
    ? "border-white/10 bg-black/25"
    : isLight
    ? "border-slate-200 bg-white"
    : "border-slate-800/80 bg-[#0d1220]";

  const panelCls = isOrbitTheme
    ? "border-white/15 bg-white/[0.06]"
    : isLight
    ? "border-slate-200/90 bg-white shadow-sm"
    : "border-slate-800/80 bg-[#111827]/85";

  const subPanelCls = isOrbitTheme
    ? "border-white/10 bg-black/25"
    : isLight
    ? "border-slate-200 bg-slate-50"
    : "border-slate-800 bg-slate-950/60";

  const dividerCls = isLight ? "border-slate-200/80" : "border-white/10";
  const textPrimary = isLight ? "text-slate-900" : "text-slate-100";
  const textSecondary = isLight ? "text-slate-600" : "text-slate-400";
  const inputCls = isLight
    ? "bg-white border-slate-300 text-slate-900 focus:border-cyan-500"
    : "bg-slate-900/90 border-slate-700 text-slate-100 focus:border-cyan-400";
  const optionCls = isLight ? "bg-white text-slate-900" : "bg-slate-900 text-slate-100";
  const btnSecondaryCls = isLight
    ? "bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800"
    : "bg-slate-800/90 hover:bg-slate-700 border-slate-700 text-slate-100";

  const glassFallbackReasons = [
    hardwareStatus?.batterySaverActive ? "Battery Saver is on" : null,
    hardwareStatus?.osTransparencyEnabled === false ? "Windows transparency effects are off" : null,
  ].filter((reason): reason is string => reason !== null);

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const renderToggleRow = (
    title: string,
    description: string,
    checked: boolean,
    onChange: (val: boolean) => void,
    icon?: React.ReactNode,
    accentClass?: string
  ) => (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <div className={`text-[13px] font-semibold flex items-center gap-2 ${textPrimary}`}>
          {icon}
          <span>{title}</span>
        </div>
        <p className={`text-[11.5px] mt-0.5 leading-snug ${textSecondary}`}>{description}</p>
      </div>
      <ToggleSwitch checked={checked} onChange={onChange} label={title} accentClass={accentClass} />
    </div>
  );

  return (
    <div
      style={shellStyle}
      className={`h-full w-full flex flex-col md:flex-row font-sans select-none overflow-hidden ${
        isOrbitTheme ? `theme-${orbitThemeId}` : ""
      }`}
    >
      {/* Left Sidebar Navigation */}
      <aside className={`shrink-0 md:w-[232px] border-b md:border-b-0 md:border-r flex flex-col ${sidebarCls}`}>
        {/* Brand Header */}
        <div className={`px-4 py-4 border-b flex items-center justify-between gap-2 ${dividerCls}`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <img src={orbitIcon} alt="ORBIT" className="w-8 h-8 rounded-xl shadow-sm shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className={`text-sm font-extrabold tracking-tight ${textPrimary}`}>ORBIT</span>
                <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md bg-cyan-500/15 text-cyan-500 border border-cyan-500/25">
                  v{packageJson.version}
                </span>
              </div>
              <p className={`text-[10.5px] truncate ${textSecondary}`}>Control Center</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className={`md:hidden p-1.5 rounded-lg cursor-pointer ${textSecondary} hover:bg-white/10`}
            aria-label="Close Settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Links */}
        <nav
          aria-label="Settings categories"
          className="flex md:flex-col gap-1 p-2.5 overflow-x-auto md:overflow-y-auto md:flex-1"
        >
          {NAV_ITEMS.map(({ id, label, subtitle, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`group flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-left transition-all cursor-pointer shrink-0 md:w-full ${
                  isActive
                    ? isLight
                      ? "bg-cyan-50 text-cyan-700 border border-cyan-200 shadow-sm"
                      : "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 shadow-sm"
                    : isLight
                    ? "text-slate-600 hover:bg-slate-100 border border-transparent"
                    : "text-slate-300 hover:bg-white/5 border border-transparent"
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive
                      ? isLight
                        ? "text-cyan-600"
                        : "text-cyan-400"
                      : textSecondary
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold leading-tight truncate">{label}</div>
                  <div className={`hidden md:block text-[10px] truncate mt-0.5 ${textSecondary}`}>
                    {subtitle}
                  </div>
                </div>
              </button>
            );
          })}
        </nav>

        {/* Sidebar Footer: Appearance Mode */}
        <div className={`hidden md:block p-3 border-t space-y-2 ${dividerCls}`}>
          <div className={`text-[10px] font-bold uppercase tracking-wider ${textSecondary}`}>
            Window Theme
          </div>
          <div className="grid grid-cols-4 gap-1">
            {(["system", "light", "dark", "orbit"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => selectSettingsAppearance(mode)}
                className={`py-1 rounded-lg text-[10px] font-bold capitalize transition-all cursor-pointer border ${
                  settingsAppearance === mode
                    ? "bg-cyan-500 text-slate-950 border-cyan-400 shadow-sm"
                    : isLight
                    ? "bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200"
                    : "bg-slate-800/70 border-slate-700/70 text-slate-300 hover:bg-slate-700"
                }`}
              >
                {mode === "orbit" ? "Sync" : mode}
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Top Utility Header */}
        <header className={`shrink-0 px-6 py-3.5 border-b flex items-center justify-between gap-4 ${dividerCls}`}>
          <div className="min-w-0">
            <h1 className={`text-base font-extrabold tracking-tight truncate ${textPrimary}`}>
              {activeNav.label}
            </h1>
            <p className={`text-[11.5px] truncate ${textSecondary}`}>
              Changes save and apply to the island automatically
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Live Auto-Save Pill */}
            {(saveStatus === "saving" || isSaving) && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-cyan-500/15 text-cyan-400 border border-cyan-500/25">
                <RefreshCw className="w-3 h-3 animate-spin" />
                Saving…
              </span>
            )}
            {saveStatus === "success" && !isSaving && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-500 border border-emerald-500/25">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Saved
              </span>
            )}
            {saveStatus === "error" && (
              <span
                title={saveErrorText || "Save failed"}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-400 border border-rose-500/30 max-w-[200px] truncate"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{saveErrorText || "Save failed"}</span>
              </span>
            )}

            <button
              type="button"
              onClick={handleClose}
              className={`hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${btnSecondaryCls}`}
              title="Close Settings Window"
            >
              <X className="w-3.5 h-3.5" />
              <span>Done</span>
            </button>
          </div>
        </header>

        {/* Scrollable Section Content */}
        <main className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-7 py-5">
          <div className="max-w-3xl mx-auto space-y-5 pb-6">
            {/* ===================== TAB 1: APPEARANCE ===================== */}
            {activeTab === "appearance" && (
              <>
                {/* Live Capsule Preview Card */}
                {(() => {
                  const previewMeta = getThemeMeta(formData.theme);
                  const opacity = (formData.surfaceOpacity ?? 20) / 100;
                  const modeClass = `transparency-${formData.transparencyMode}`;
                  const themeClass = `theme-${previewMeta.id}`;
                  return (
                    <section className={`rounded-2xl border p-4 space-y-3 ${panelCls}`}>
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ backgroundColor: previewMeta.accent, boxShadow: `0 0 8px ${previewMeta.accent}` }}
                          />
                          <span className={`text-xs font-bold ${textPrimary}`}>{previewMeta.label}</span>
                        </div>
                        <span className={`text-[11px] font-mono ${textSecondary}`}>
                          {GLASS_STYLES.find((s) => s.mode === formData.transparencyMode)?.name ?? "Glass"} ·{" "}
                          {formData.surfaceOpacity ?? 20}%
                        </span>
                      </div>
                      <div className="relative rounded-xl overflow-hidden p-4 border border-white/10 flex items-center justify-center min-h-[104px]">
                        <div className="absolute inset-y-0 left-0 w-1/2 bg-gradient-to-br from-sky-100 via-white to-slate-200 p-2">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-slate-600 bg-white/85 px-1.5 py-0.5 rounded">
                            Light Desktop
                          </span>
                        </div>
                        <div className="absolute inset-y-0 right-0 w-1/2 bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-2 flex justify-end border-l border-white/15">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-slate-300 bg-slate-900/85 px-1.5 py-0.5 rounded h-fit">
                            Dark Desktop
                          </span>
                        </div>
                        <div className="relative z-10 w-full max-w-[330px]">
                          <div
                            className={`orbit-shell-3d settings-preview-pill ${modeClass} ${themeClass} ${
                              formData.transparencyMode === "solid"
                                ? ""
                                : previewMeta.id === "light"
                                ? "glass-tone-light"
                                : "glass-tone-dark"
                            } rounded-[22px] px-4 py-2.5 border flex items-center justify-between relative overflow-hidden`}
                            style={
                              {
                                "--surface-alpha": opacity,
                                "--theme-accent": previewMeta.accent,
                                "--theme-accent-secondary": previewMeta.accentSecondary,
                              } as React.CSSProperties
                            }
                          >
                            {formData.transparencyMode !== "solid" && (
                              <GlassLayers
                                mode={formData.transparencyMode as "glass" | "frosted" | "smoked"}
                                tone={previewMeta.id === "light" ? "light" : "dark"}
                                width={330}
                                height={44}
                                backdropUrl={null}
                                offsetX={0}
                                offsetY={0}
                                nativeBackdrop
                              />
                            )}
                            <div className="relative z-10 flex items-baseline gap-1.5">
                              <span className={`orbit-clock-3d text-base font-bold tabular-nums orbit-font-${formData.fontFamily || "inter"}`}>
                                10:08
                              </span>
                              <span className="text-[11px] font-bold" style={{ color: previewMeta.accent }}>
                                AM
                              </span>
                            </div>
                            <div className="relative z-10 flex items-center gap-2">
                              <span className="orbit-pill-badge-3d px-2 py-0.5 rounded-full text-[10px] font-semibold flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: previewMeta.accent }} />
                                Live Preview
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </section>
                  );
                })()}

                {/* Glass Material */}
                <section className={`rounded-2xl border p-5 space-y-3.5 ${panelCls}`}>
                  <div className="flex items-center justify-between">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <Sparkles className="w-4 h-4 text-cyan-500" />
                      <span>Glass Material</span>
                    </h2>
                    <span className={`text-[11px] ${textSecondary}`}>Opaque uses lowest GPU</span>
                  </div>
                  <div role="radiogroup" aria-label="Glass style" className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {GLASS_STYLES.map((style) => {
                      const isSelected =
                        formData.transparencyMode === style.mode &&
                        (formData.surfaceOpacity ?? 20) === style.opacity;
                      return (
                        <button
                          key={style.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() =>
                            applyPatch({ transparencyMode: style.mode, surfaceOpacity: style.opacity })
                          }
                          className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                            isSelected
                              ? "border-cyan-500 bg-cyan-500/10 ring-1 ring-cyan-500/40"
                              : isLight
                              ? "border-slate-200 bg-slate-50 hover:border-cyan-300"
                              : "border-slate-700/80 bg-slate-900/60 hover:border-cyan-600"
                          }`}
                        >
                          <span className={`relative mb-2 block h-8 overflow-hidden rounded-lg border ${isLight ? "border-slate-200" : "border-white/10"}`}>
                            <span className={`absolute inset-0 bg-gradient-to-br ${style.sample}`} />
                            <span className={`absolute inset-x-3 top-1.5 h-[18px] rounded-full border ${style.mode === "solid" ? "border-white/30 bg-slate-900" : "border-white/40 bg-slate-900/45 backdrop-blur-[2px]"}`} />
                          </span>
                          <span className={`block text-xs font-bold ${textPrimary}`}>{style.name}</span>
                          <span className={`mt-0.5 block text-[10px] leading-snug ${textSecondary}`}>{style.description}</span>
                        </button>
                      );
                    })}
                  </div>
                  {glassFallbackReasons.length > 0 && (
                    <p role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-400">
                      Glass is temporarily paused because {glassFallbackReasons.join(" and ")}.
                    </p>
                  )}
                </section>

                {/* Theme Showcase */}
                <section className={`rounded-2xl border p-5 space-y-3.5 ${panelCls}`}>
                  <div className="flex items-center justify-between">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <Palette className="w-4 h-4 text-cyan-500" />
                      <span>Theme Gallery</span>
                    </h2>
                    <span className={`text-[11px] font-mono ${textSecondary}`}>{THEMES.length} themes</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {THEMES.map((t) => {
                      const isSelected = formData.theme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => applyPatch({ theme: t.id })}
                          className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                            isSelected
                              ? "border-cyan-500 bg-cyan-500/10 ring-1 ring-cyan-500/40"
                              : isLight
                              ? "border-slate-200 bg-slate-50 hover:bg-slate-100"
                              : "border-slate-800 bg-slate-950/50 hover:bg-white/5"
                          }`}
                        >
                          <div
                            className="w-full h-7 rounded-full border px-2.5 flex items-center justify-between mb-2"
                            style={{
                              backgroundColor: `rgba(${t.surfaceBase}, 0.96)`,
                              borderColor: t.borderGlow,
                            }}
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.accent }} />
                              <span className="text-[9.5px] font-bold tabular-nums" style={{ color: t.text }}>
                                9:41
                              </span>
                            </div>
                            <span
                              className="text-[8.5px] font-semibold px-1.5 rounded-full"
                              style={{ backgroundColor: t.surfaceElevated, color: t.accent }}
                            >
                              ORBIT
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className={`text-xs font-bold truncate ${textPrimary}`}>{t.label}</span>
                            {isSelected && <Check className="w-3.5 h-3.5 text-cyan-500 shrink-0" />}
                          </div>
                          <div className="flex items-center gap-1 mt-2">
                            {t.swatches.map((color, idx) => (
                              <span
                                key={idx}
                                className="w-3 h-3 rounded-full border border-white/20"
                                style={{ backgroundColor: color }}
                              />
                            ))}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Typography */}
                <section className={`rounded-2xl border p-5 space-y-3.5 ${panelCls}`}>
                  <div className="flex items-center justify-between">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <Type className="w-4 h-4 text-violet-500" />
                      <span>Typography</span>
                    </h2>
                    <span className={`text-[11px] font-mono ${textSecondary}`}>6 presets</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {FONT_PRESETS.map((font) => {
                      const isSelected = (formData.fontFamily || "inter") === font.id;
                      return (
                        <button
                          key={font.id}
                          type="button"
                          onClick={() => applyPatch({ fontFamily: font.id })}
                          className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                            isSelected
                              ? "border-violet-500 bg-violet-500/10 ring-1 ring-violet-500/40"
                              : isLight
                              ? "border-slate-200 bg-slate-50 hover:bg-slate-100"
                              : "border-slate-800 bg-slate-950/50 hover:bg-white/5"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className={`text-xs font-bold ${textPrimary}`}>{font.name}</span>
                            {isSelected && <Check className="w-3.5 h-3.5 text-violet-400" />}
                          </div>
                          <span className={`text-[10.5px] block mt-0.5 ${textSecondary}`}>{font.desc}</span>
                          <div
                            className={`text-xs mt-2 px-2 py-1 rounded-lg truncate ${font.className} ${
                              isLight ? "bg-slate-200/70 text-slate-800" : "bg-black/30 text-slate-200"
                            }`}
                          >
                            {font.preview}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              </>
            )}

            {/* ===================== TAB 2: ISLAND & CONTROLS ===================== */}
            {activeTab === "island" && (
              <>
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                    <Sliders className="w-4 h-4 text-cyan-500" />
                    <span>Placement & Behavior</span>
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className={`block text-xs font-semibold mb-1.5 ${textPrimary}`}>
                        Screen Position
                      </label>
                      <select
                        value={formData.position}
                        onChange={(e) => applyPatch({ position: e.target.value as AppConfig["position"] })}
                        className={`w-full rounded-xl px-3 py-2 text-xs border focus:outline-none cursor-pointer ${inputCls}`}
                      >
                        <option value="top-center" className={optionCls}>Top Center (Default)</option>
                        <option value="top-left" className={optionCls}>Top Left</option>
                        <option value="top-right" className={optionCls}>Top Right</option>
                      </select>
                    </div>
                    <div>
                      <label className={`block text-xs font-semibold mb-1.5 ${textPrimary}`}>
                        Time Format
                      </label>
                      <select
                        value={formData.timeFormat}
                        onChange={(e) => applyPatch({ timeFormat: e.target.value as AppConfig["timeFormat"] })}
                        className={`w-full rounded-xl px-3 py-2 text-xs border focus:outline-none cursor-pointer ${inputCls}`}
                      >
                        <option value="12h" className={optionCls}>12-Hour (AM/PM)</option>
                        <option value="24h" className={optionCls}>24-Hour</option>
                      </select>
                    </div>
                  </div>

                  {/* Top Edge Gap Slider (1px - 15px) */}
                  <div className={`pt-3 border-t space-y-2 ${dividerCls}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className={`text-[13px] font-semibold ${textPrimary}`}>
                          Top Edge Gap
                        </div>
                        <p className={`text-[11.5px] mt-0.5 leading-snug ${textSecondary}`}>
                          Vertical clearance from the top of the screen (or top taskbar)
                        </p>
                      </div>
                      <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-400 border border-cyan-500/25 shrink-0">
                        {formData.topGapPx ?? 10} px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={15}
                      step={1}
                      aria-label="Top Edge Gap in pixels"
                      value={formData.topGapPx ?? 10}
                      onChange={(e) => applyPatchDebounced({ topGapPx: Number(e.target.value) }, 80)}
                      className="w-full accent-cyan-500 cursor-pointer"
                    />
                    <div className={`flex justify-between text-[10px] font-mono ${textSecondary}`}>
                      <span>1px (Flush)</span>
                      <span>8px</span>
                      <span>15px (Lower)</span>
                    </div>
                  </div>

                  <div className={`divide-y pt-2 border-t ${dividerCls}`}>
                    {renderToggleRow(
                      "Always on Top",
                      "Keep the island floating above normal desktop windows",
                      formData.alwaysOnTop,
                      (val) => applyPatch({ alwaysOnTop: val })
                    )}
                    {renderToggleRow(
                      "Show System Tray Icon",
                      "Display ORBIT in the Windows taskbar notification area for quick toggle & restore",
                      formData.showSystemTrayIcon,
                      (val) => applyPatch({ showSystemTrayIcon: val })
                    )}
                    {renderToggleRow(
                      "Expand on Click Only",
                      "Require a click to expand the island instead of expanding on mouse hover",
                      formData.expandTrigger === "click",
                      (val) => applyPatch({ expandTrigger: val ? "click" : "hover" })
                    )}
                    {renderToggleRow(
                      "Auto-Hide in Fullscreen Video",
                      "Automatically hide the island during fullscreen videos and games",
                      formData.pauseInFullscreen ?? true,
                      (val) => applyPatch({ pauseInFullscreen: val })
                    )}
                    {renderToggleRow(
                      "Auto-Hide at Top (Minimal Line)",
                      "Collapse the idle pill into a slim top bar; hover to reveal the pill and expand normally",
                      formData.autoHideAtTop ?? false,
                      (val) => applyPatch({ autoHideAtTop: val })
                    )}
                  </div>

                  {formData.autoHideAtTop && (
                    <div className={`rounded-xl border p-3.5 space-y-3 ${subPanelCls}`}>
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className={`text-xs font-semibold ${textPrimary}`}>
                            Time to Show Pill on Hover
                          </span>
                          <span className="text-[11px] font-mono font-bold text-cyan-400">
                            {formData.autoHideShowDelayMs ?? 150} ms
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1000}
                          step={50}
                          aria-label="Time to show pill on hover in milliseconds"
                          value={formData.autoHideShowDelayMs ?? 150}
                          onChange={(e) =>
                            applyPatchDebounced({ autoHideShowDelayMs: Number(e.target.value) }, 120)
                          }
                          className="w-full accent-cyan-500 cursor-pointer"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className={`text-xs font-semibold ${textPrimary}`}>
                            Time Before Returning to Auto-Hide
                          </span>
                          <span className="text-[11px] font-mono font-bold text-cyan-400">
                            {formData.autoHideDelaySec ?? 3} s
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={15}
                          step={1}
                          aria-label="Time before returning to auto-hide in seconds"
                          value={formData.autoHideDelaySec ?? 3}
                          onChange={(e) =>
                            applyPatchDebounced({ autoHideDelaySec: Number(e.target.value) }, 120)
                          }
                          className="w-full accent-cyan-500 cursor-pointer"
                        />
                      </div>
                    </div>
                  )}
                </section>

                {/* Compact Right Slot & Weather */}
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                    <Globe className="w-4 h-4 text-sky-500" />
                    <span>Compact Capsule Right Slot & Weather</span>
                  </h2>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { id: "weather", label: "Weather", desc: "Live Temp" },
                      { id: "orbit_logo", label: "3D ORBIT", desc: "Orbital Core" },
                      { id: "windows_logo", label: "Windows", desc: "4-Tile Logo" },
                      { id: "apple_logo", label: "Apple", desc: "Silhouette" },
                      { id: "linux_logo", label: "Linux", desc: "Tux Icon" },
                      { id: "custom_text", label: "Text Badge", desc: "1–5 Chars" },
                      { id: "custom_image", label: "Avatar", desc: "Circular Photo" },
                      { id: "smart", label: "Smart Auto", desc: "Weather/Logo" },
                    ].map((opt) => {
                      const active = formData.compactRightSlot === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            const patch: Partial<AppConfig> = {
                              compactRightSlot: opt.id as AppConfig["compactRightSlot"],
                            };
                            if (opt.id === "weather") {
                              patch.showWeather = true;
                              patch.onlineWeatherEnabled = true;
                            }
                            applyPatch(patch);
                          }}
                          className={`p-2.5 rounded-xl text-left border transition-all cursor-pointer ${
                            active
                              ? "border-cyan-500 bg-cyan-500/12 ring-1 ring-cyan-500/35"
                              : isLight
                              ? "border-slate-200 bg-slate-50 hover:bg-slate-100"
                              : "border-slate-800 bg-slate-950/50 hover:bg-white/5"
                          }`}
                        >
                          <div className={`text-xs font-bold ${active ? "text-cyan-500" : textPrimary}`}>
                            {opt.label}
                          </div>
                          <div className={`text-[10px] mt-0.5 ${textSecondary}`}>{opt.desc}</div>
                        </button>
                      );
                    })}
                  </div>

                  {formData.compactRightSlot === "custom_text" && (
                    <div className={`p-3.5 rounded-xl border space-y-3 ${subPanelCls}`}>
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className={`text-xs font-semibold ${textPrimary}`}>Badge Text (Max 5 Chars)</div>
                          <p className={`text-[10.5px] ${textSecondary}`}>e.g. ORBIT, PRO, DEV, AI</p>
                        </div>
                        <input
                          type="text"
                          maxLength={5}
                          value={formData.customRightText || ""}
                          onChange={(e) =>
                            applyPatchDebounced({ customRightText: e.target.value.slice(0, 5).toUpperCase() })
                          }
                          placeholder="ORBIT"
                          className={`w-24 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-center border uppercase focus:outline-none ${inputCls}`}
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          { id: "neon_glow", label: "Neon Glow" },
                          { id: "cyber_badge", label: "Cyber Badge" },
                          { id: "aurora_pill", label: "Aurora Pill" },
                          { id: "liquid_gold", label: "Liquid Gold" },
                        ].map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() =>
                              applyPatch({
                                customRightTextStyle: st.id as AppConfig["customRightTextStyle"],
                              })
                            }
                            className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center justify-between cursor-pointer ${
                              formData.customRightTextStyle === st.id
                                ? "border-cyan-500 bg-cyan-500/15 text-cyan-400"
                                : `${btnSecondaryCls}`
                            }`}
                          >
                            <span>{st.label}</span>
                            {formData.customRightTextStyle === st.id && <Check className="w-3.5 h-3.5" />}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {formData.compactRightSlot === "custom_image" && (
                    <div className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${subPanelCls}`}>
                      <div className="flex items-center gap-3">
                        {formData.customRightImageBase64 ? (
                          <img
                            src={formData.customRightImageBase64}
                            alt="Avatar"
                            className="w-9 h-9 rounded-full object-cover border border-white/20"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full border border-dashed border-slate-500 flex items-center justify-center">
                            <ImageIcon className="w-4 h-4 text-slate-400" />
                          </div>
                        )}
                        <div>
                          <div className={`text-xs font-semibold ${textPrimary}`}>Avatar Photo</div>
                          <p className={`text-[10.5px] ${textSecondary}`}>Scaled to 64×64 circular icon</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${btnSecondaryCls}`}>
                          Browse…
                          <input type="file" accept="image/*" onChange={handleCustomImageUpload} className="sr-only" />
                        </label>
                        {formData.customRightImageBase64 && (
                          <button
                            type="button"
                            onClick={() => applyPatch({ customRightImageBase64: "" })}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Weather Controls */}
                  <div className={`pt-3 border-t space-y-3 ${dividerCls}`}>
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className={`text-[13px] font-semibold ${textPrimary}`}>Show Weather in Compact Pill</div>
                        <p className={`text-[11.5px] ${textSecondary}`}>Live temperature and sky icon beside the clock</p>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <div className={`flex rounded-lg border p-0.5 ${dividerCls}`}>
                          {(["C", "F"] as const).map((u) => (
                            <button
                              key={u}
                              type="button"
                              onClick={() => applyPatch({ weatherUnit: u })}
                              className={`px-2 py-0.5 text-xs font-bold rounded-md cursor-pointer ${
                                formData.weatherUnit === u
                                  ? "bg-cyan-500 text-slate-950"
                                  : `${textSecondary}`
                              }`}
                            >
                              °{u}
                            </button>
                          ))}
                        </div>
                        <ToggleSwitch
                          checked={formData.showWeather}
                          onChange={(val) =>
                            applyPatch({
                              showWeather: val,
                              ...(val ? { onlineWeatherEnabled: true } : {}),
                            })
                          }
                          label="Show Weather in Compact Pill"
                        />
                      </div>
                    </div>
                    {renderToggleRow(
                      "Allow Online Weather (wttr.in)",
                      "Optional network request to fetch live local weather. Turn off to stay 100% offline.",
                      formData.onlineWeatherEnabled,
                      (val) => applyPatch({ onlineWeatherEnabled: val })
                    )}
                  </div>
                </section>
              </>
            )}

            {/* ===================== TAB 3: MEDIA PLAYER ===================== */}
            {activeTab === "media" && (
              <section className={`rounded-2xl border p-5 space-y-5 ${panelCls}`}>
                <div>
                  <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                    <Music className="w-4 h-4 text-blue-400" />
                    <span>Media Player & Visualizer</span>
                  </h2>
                  <p className={`text-xs mt-1 ${textSecondary}`}>
                    Reads playback metadata locally from Windows; never records microphone audio.
                  </p>
                </div>

                <div>
                  <span className={`block text-xs font-semibold mb-2 ${textPrimary}`}>Player Background</span>
                  <div className="grid grid-cols-3 gap-2.5">
                    {([
                      ["cover", "Cover Art", "Blurred album backdrop"],
                      ["theme", "Theme", "Active island theme"],
                      ["solid", "Solid", "Clean matte surface"],
                    ] as const).map(([mode, title, desc]) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={formData.mediaBackgroundMode === mode}
                        onClick={() => applyPatch({ mediaBackgroundMode: mode })}
                        className={`rounded-xl border p-3 text-left transition-all cursor-pointer ${
                          formData.mediaBackgroundMode === mode
                            ? "border-blue-500 bg-blue-500/12 ring-1 ring-blue-500/35"
                            : isLight
                            ? "border-slate-200 bg-slate-50 hover:bg-slate-100"
                            : "border-slate-800 bg-slate-950/50 hover:bg-white/5"
                        }`}
                      >
                        <span className={`block text-xs font-bold ${textPrimary}`}>{title}</span>
                        <span className={`mt-0.5 block text-[10.5px] ${textSecondary}`}>{desc}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className={`block text-xs font-semibold mb-2 ${textPrimary}`}>Audio Visualization</span>
                  <div className="grid grid-cols-3 gap-2.5">
                    {([
                      ["spectrum", "Spectrum", "20 frequency bands"],
                      ["beats", "Bass Pulse", "Low-end reactive"],
                      ["off", "Off", "Hide visualizer"],
                    ] as const).map(([mode, title, desc]) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={formData.mediaVisualizerMode === mode}
                        onClick={() => applyPatch({ mediaVisualizerMode: mode })}
                        className={`rounded-xl border p-3 text-left transition-all cursor-pointer ${
                          formData.mediaVisualizerMode === mode
                            ? "border-blue-500 bg-blue-500/12 ring-1 ring-blue-500/35"
                            : isLight
                            ? "border-slate-200 bg-slate-50 hover:bg-slate-100"
                            : "border-slate-800 bg-slate-950/50 hover:bg-white/5"
                        }`}
                      >
                        <span className={`block text-xs font-bold ${textPrimary}`}>{title}</span>
                        <span className={`mt-0.5 block text-[10.5px] ${textSecondary}`}>{desc}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className={`divide-y pt-2 border-t ${dividerCls}`}>
                  {renderToggleRow(
                    "Show Cover Art",
                    "Display album artwork in the expanded player and compact capsule",
                    formData.mediaShowCoverArt,
                    (val) => applyPatch({ mediaShowCoverArt: val }),
                    undefined,
                    "bg-blue-500"
                  )}
                  {renderToggleRow(
                    "Compact Expanded Player",
                    "Use a tighter layout when media is expanded",
                    formData.mediaCompactMode,
                    (val) => applyPatch({ mediaCompactMode: val }),
                    undefined,
                    "bg-blue-500"
                  )}
                  {renderToggleRow(
                    "Match Accent to Artwork",
                    "Dynamically adapt island glow and controls to current album colors",
                    formData.adaptiveAlbumAccent,
                    (val) => applyPatch({ adaptiveAlbumAccent: val }),
                    undefined,
                    "bg-blue-500"
                  )}
                </div>
              </section>
            )}

            {/* ===================== TAB 4: NOTIFICATIONS & PRIVACY ===================== */}
            {activeTab === "privacy" && (
              <>
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <div className="flex items-center justify-between">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <Bell className="w-4 h-4 text-emerald-500" />
                      <span>Notifications & Privacy Sensors</span>
                    </h2>
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          notifAccessStatus === "allowed"
                            ? "bg-emerald-500"
                            : notifAccessStatus === "denied"
                            ? "bg-rose-500"
                            : "bg-amber-400"
                        }`}
                      />
                      <span className={`capitalize ${textSecondary}`}>{notifAccessStatus}</span>
                    </span>
                  </div>

                  {notifAccessStatus !== "allowed" && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs space-y-2">
                      <p className={isLight ? "text-amber-900" : "text-amber-200"}>
                        ORBIT needs Windows Notification Listener access to show compact alerts and app badges.
                      </p>
                      <button
                        type="button"
                        onClick={handleRequestNotifAccess}
                        disabled={isRequestingNotif}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        {isRequestingNotif ? "Requesting…" : "Grant Windows Permission"}
                      </button>
                    </div>
                  )}

                  <div className={`divide-y ${dividerCls}`}>
                    {renderToggleRow(
                      "Enable Island Notifications",
                      "Surface interactive compact alerts with brand icons",
                      formData.notificationsEnabled,
                      (val) => applyPatch({ notificationsEnabled: val }),
                      undefined,
                      "bg-emerald-500"
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className={`text-[13px] font-semibold flex items-center gap-2 ${textPrimary}`}>
                          <Shield className="w-3.5 h-3.5 text-emerald-500" />
                          <span>Notification Message Privacy</span>
                        </div>
                        <p className={`text-[11.5px] mt-0.5 leading-snug ${textSecondary}`}>
                          Choose where sender and message details are hidden.
                        </p>
                      </div>
                      <select
                        value={formData.notificationPrivacyScope}
                        onChange={(event) => {
                          const scope = event.target.value as AppConfig["notificationPrivacyScope"];
                          applyPatch({ notificationPrivacyScope: scope, privacyMode: scope !== "off" });
                        }}
                        aria-label="Notification message privacy"
                        className={`min-w-[190px] rounded-xl px-3 py-2 text-xs border focus:outline-none cursor-pointer ${inputCls}`}
                      >
                        <option value="off" className={optionCls}>Show message details</option>
                        <option value="previews_only" className={optionCls}>Hide in previews only</option>
                        <option value="everywhere" className={optionCls}>Hide across the island</option>
                      </select>
                    </div>
                    {renderToggleRow(
                      "Camera & Microphone Privacy Light",
                      "Real-time hardware indicator: Green (Camera), Yellow (Mic), Cyan (Both)",
                      formData.showPrivacyIndicators,
                      (val) => applyPatch({ showPrivacyIndicators: val }),
                      undefined,
                      "bg-emerald-500"
                    )}
                  </div>

                  {/* Privacy Light Test + Live Telemetry */}
                  <div className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${subPanelCls}`}>
                    <div className="text-xs flex items-center gap-2">
                      <span className={textSecondary}>Live Sensor:</span>
                      {privacyState === null ? (
                        <span className={`italic ${textSecondary}`}>Checking…</span>
                      ) : privacyState.cameraActive && privacyState.microphoneActive ? (
                        <span className="text-cyan-400 font-semibold">
                          Cam & Mic Active ({privacyState.cameraApp || "In Use"})
                        </span>
                      ) : privacyState.cameraActive ? (
                        <span className="text-emerald-400 font-semibold">
                          Camera Active ({privacyState.cameraApp || "In Use"})
                        </span>
                      ) : privacyState.microphoneActive ? (
                        <span className="text-amber-400 font-semibold">
                          Mic Active ({privacyState.microphoneApp || "In Use"})
                        </span>
                      ) : (
                        <span className={textSecondary}>Idle</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleTestPrivacy}
                      disabled={isTestingPrivacy || !formData.showPrivacyIndicators}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 cursor-pointer disabled:opacity-40 ${btnSecondaryCls}`}
                    >
                      <Video className="w-3.5 h-3.5 text-cyan-400" />
                      <span>{isTestingPrivacy ? "Testing (4s)…" : "Test Privacy Light"}</span>
                    </button>
                  </div>

                  {/* Preview Duration & Clear Queue */}
                  <div className={`pt-3 border-t flex flex-wrap items-center justify-between gap-4 ${dividerCls}`}>
                    <div className="flex items-center gap-3">
                      <span className={`text-xs font-semibold ${textPrimary}`}>Preview Duration</span>
                      <input
                        type="number"
                        min={2}
                        max={30}
                        value={formData.notificationPreviewDurationSec}
                        onChange={(e) =>
                          applyPatchDebounced({
                            notificationPreviewDurationSec: Math.max(
                              2,
                              Math.min(30, parseInt(e.target.value) || 4)
                            ),
                          })
                        }
                        className={`w-16 rounded-lg px-2 py-1 text-xs text-center border focus:outline-none ${inputCls}`}
                      />
                      <span className={`text-xs font-mono ${textSecondary}`}>sec</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {clearNotifMessage && (
                        <span className="text-xs text-emerald-500 font-medium">{clearNotifMessage}</span>
                      )}
                      <button
                        type="button"
                        onClick={handleClearNotifications}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${btnSecondaryCls}`}
                      >
                        Clear Queue
                      </button>
                    </div>
                  </div>
                </section>

                {/* Screen Capture Stealth & Network */}
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                    <EyeOff className="w-4 h-4 text-emerald-500" />
                    <span>Screen Capture & Network</span>
                  </h2>

                  <div className={`divide-y ${dividerCls}`}>
                    {renderToggleRow(
                      "Hide in Screen Recording & Share (Alt+S)",
                      "When ON, excludes ORBIT from screenshots, OBS, Teams, Zoom & Discord. When OFF, ORBIT stays consistently visible.",
                      formData.hideFromScreenCapture ?? false,
                      (val) => applyPatch({ hideFromScreenCapture: val }),
                      <EyeOff className="w-3.5 h-3.5 text-emerald-500" />,
                      "bg-emerald-500"
                    )}
                    {renderToggleRow(
                      "Auto-Hide During Video Calls & Meetings",
                      "Suppress idle pill when both mic and camera are active (unless privacy lights are enabled)",
                      formData.autoHideInMeetings ?? true,
                      (val) => applyPatch({ autoHideInMeetings: val }),
                      <Video className="w-3.5 h-3.5 text-emerald-500" />,
                      "bg-emerald-500"
                    )}
                  </div>

                  <div className={`pt-3 border-t space-y-2 ${dividerCls}`}>
                    <span className={`text-xs font-semibold flex items-center gap-1.5 ${textPrimary}`}>
                      <Activity className="w-3.5 h-3.5 text-emerald-500" />
                      <span>Compact Network Transfer Display</span>
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { id: "off", label: "Hidden", desc: "Full privacy" },
                        { id: "speed_only", label: "Speeds Only", desc: "Live KB/s & MB/s" },
                        { id: "full", label: "Speeds + Alerts", desc: "Download done" },
                      ].map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            applyPatch({ networkActivityMode: m.id as AppConfig["networkActivityMode"] })
                          }
                          className={`p-2.5 rounded-xl border text-left cursor-pointer ${
                            formData.networkActivityMode === m.id
                              ? "border-emerald-500 bg-emerald-500/12 ring-1 ring-emerald-500/35"
                              : isLight
                              ? "border-slate-200 bg-slate-50 hover:bg-slate-100"
                              : "border-slate-800 bg-slate-950/50 hover:bg-white/5"
                          }`}
                        >
                          <div className={`text-xs font-bold ${textPrimary}`}>{m.label}</div>
                          <div className={`text-[10px] mt-0.5 ${textSecondary}`}>{m.desc}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* ===================== TAB 5: SHORTCUTS & SCHEDULE ===================== */}
            {activeTab === "shortcuts" && (
              <>
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <div className="flex items-center justify-between">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <Keyboard className="w-4 h-4 text-indigo-400" />
                      <span>Global Keyboard Shortcuts</span>
                    </h2>
                    <span className="text-[10.5px] font-mono font-semibold px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-400 border border-indigo-500/25">
                      {formData.shortcutsEnabled ? "Active" : "Gaming Mode (Off)"}
                    </span>
                  </div>

                  {renderToggleRow(
                    "Enable Global Alt Shortcuts",
                    "Turn off while gaming so Alt combinations pass directly to full-screen apps",
                    formData.shortcutsEnabled ?? true,
                    (val) => applyPatch({ shortcutsEnabled: val }),
                    undefined,
                    "bg-indigo-500"
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { key: "Alt + O", label: "Expand / Collapse Island", desc: "Instant toggle" },
                      { key: "Alt + H", label: "Hide / Show Island", desc: "Retract to system tray" },
                      { key: "Alt + S", label: "Screen-Share Stealth", desc: "Toggle capture hiding" },
                      { key: "Alt + M", label: "Play / Pause Media", desc: "Global media control" },
                    ].map((hk) => (
                      <div
                        key={hk.key}
                        className={`p-3 rounded-xl border flex items-center justify-between gap-2 ${subPanelCls} ${
                          !formData.shortcutsEnabled ? "opacity-45" : ""
                        }`}
                      >
                        <div>
                          <div className={`text-xs font-semibold ${textPrimary}`}>{hk.label}</div>
                          <div className={`text-[10.5px] ${textSecondary}`}>{hk.desc}</div>
                        </div>
                        <kbd
                          className={`px-2 py-1 rounded-lg text-[10.5px] font-mono font-bold border shrink-0 ${
                            isLight
                              ? "bg-white border-slate-300 text-slate-800"
                              : "bg-slate-900 border-slate-700 text-indigo-300"
                          }`}
                        >
                          {hk.key}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </section>

                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <Calendar className="w-4 h-4 text-sky-400" />
                      <span>Academic & Office Schedule Sync</span>
                    </h2>
                    {calendarImportMsg && (
                      <span className="text-xs text-sky-400 font-semibold">{calendarImportMsg}</span>
                    )}
                  </div>

                  <p className={`text-xs ${textSecondary}`}>
                    Import .ICS, .CSV, or .JSON calendars into ORBIT. Upcoming events alert 15 minutes before start.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      disabled={isImportingCalendar}
                      onClick={() => handleImportCalendar("academic")}
                      className="p-3.5 rounded-xl border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 flex flex-col items-center text-center cursor-pointer disabled:opacity-50"
                    >
                      <GraduationCap className="w-5 h-5 text-sky-400 mb-1.5" />
                      <span className={`text-xs font-bold ${textPrimary}`}>Academic Schedule</span>
                      <span className={`text-[10px] mt-0.5 ${textSecondary}`}>Exams & Classes</span>
                    </button>
                    <button
                      type="button"
                      disabled={isImportingCalendar}
                      onClick={() => handleImportCalendar("office")}
                      className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 flex flex-col items-center text-center cursor-pointer disabled:opacity-50"
                    >
                      <Briefcase className="w-5 h-5 text-amber-400 mb-1.5" />
                      <span className={`text-xs font-bold ${textPrimary}`}>Office Calendar</span>
                      <span className={`text-[10px] mt-0.5 ${textSecondary}`}>Sprints & Meetings</span>
                    </button>
                    <button
                      type="button"
                      disabled={isImportingCalendar}
                      onClick={() => handleImportCalendar("ics")}
                      className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 flex flex-col items-center text-center cursor-pointer disabled:opacity-50"
                    >
                      <Upload className="w-5 h-5 text-emerald-400 mb-1.5" />
                      <span className={`text-xs font-bold ${textPrimary}`}>Google / Outlook iCal</span>
                      <span className={`text-[10px] mt-0.5 ${textSecondary}`}>.ics / .ical</span>
                    </button>
                  </div>

                  <div className={`pt-3 border-t flex flex-wrap items-center justify-between gap-2 ${dividerCls}`}>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={copyCsvTemplate}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 cursor-pointer ${btnSecondaryCls}`}
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Copy CSV Template</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleClearImportedCalendar}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-rose-500/30 text-rose-400 hover:bg-rose-500/10 flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear Imported</span>
                      </button>
                    </div>
                    <span className={`text-[10.5px] ${textSecondary}`}>
                      Title, Date (YYYY-MM-DD), Time (HH:MM), Category
                    </span>
                  </div>
                </section>
              </>
            )}

            {/* ===================== TAB 6: SHELF & STORAGE ===================== */}
            {activeTab === "shelf" && (
              <>
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                    <FolderOpen className="w-4 h-4 text-cyan-500" />
                    <span>File Shelf & Drop Tray</span>
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                    <div>
                      <label className={`block text-xs font-semibold mb-1.5 ${textPrimary}`}>
                        Shelf Storage Mode
                      </label>
                      <select
                        value={formData.shelfStorageMode ?? "reference"}
                        onChange={(e) =>
                          applyPatch({ shelfStorageMode: e.target.value as AppConfig["shelfStorageMode"] })
                        }
                        className={`w-full rounded-xl px-3 py-2 text-xs border focus:outline-none cursor-pointer ${inputCls}`}
                      >
                        <option value="reference" className={optionCls}>Reference Only (Default)</option>
                        <option value="copy" className={optionCls}>Managed Copy (Local disk copy)</option>
                      </select>
                    </div>
                    <div className="pt-2 sm:pt-0">
                      {renderToggleRow(
                        "Drag-to-Expand Drop Tray",
                        "Drag files onto ORBIT for Shelf, Open, Open with & Print",
                        formData.dragDropEnabled,
                        (val) => applyPatch({ dragDropEnabled: val })
                      )}
                    </div>
                  </div>

                  {/* Pinned Web Destinations */}
                  <div className={`pt-4 border-t space-y-3 ${dividerCls}`}>
                    <div className="flex items-center justify-between">
                      <h3 className={`text-xs font-bold ${textPrimary}`}>Pinned Drop Destinations</h3>
                      <span className={`text-[11px] font-mono ${textSecondary}`}>
                        {formData.pinnedDestinations.length}/6
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <input
                        aria-label="Destination name"
                        value={destinationName}
                        onChange={(e) => {
                          setDestinationName(e.target.value);
                          setPinError(null);
                        }}
                        placeholder="Name (e.g. Drive)"
                        maxLength={32}
                        className={`w-1/3 rounded-xl border px-3 py-1.5 text-xs focus:outline-none ${inputCls}`}
                      />
                      <input
                        aria-label="Destination HTTPS URL"
                        value={destinationUrl}
                        onChange={(e) => {
                          setDestinationUrl(e.target.value);
                          setPinError(null);
                        }}
                        placeholder="https://…"
                        className={`flex-1 rounded-xl border px-3 py-1.5 text-xs focus:outline-none ${inputCls}`}
                      />
                      <button
                        type="button"
                        disabled={formData.pinnedDestinations.length >= 6}
                        onClick={() => {
                          const name = destinationName.trim();
                          const url = destinationUrl.trim();
                          try {
                            const parsed = new URL(url);
                            if (!name || parsed.protocol !== "https:") throw new Error();
                            applyPatch({
                              pinnedDestinations: [
                                ...formData.pinnedDestinations,
                                { id: crypto.randomUUID(), name, url: parsed.href },
                              ],
                            });
                            setDestinationName("");
                            setDestinationUrl("");
                            setPinError(null);
                          } catch {
                            setPinError("Enter a name and a valid https:// URL.");
                          }
                        }}
                        className="shrink-0 rounded-xl bg-cyan-600 hover:bg-cyan-500 px-3.5 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-40"
                      >
                        Pin
                      </button>
                    </div>
                    {pinError && <p className="text-[11px] text-rose-400">{pinError}</p>}

                    <div className="flex flex-wrap gap-1.5">
                      {[
                        ["ChatGPT", "https://chatgpt.com"],
                        ["Gemini", "https://gemini.google.com"],
                        ["Claude", "https://claude.ai"],
                        ["WhatsApp", "https://web.whatsapp.com"],
                        ["Discord", "https://discord.com/app"],
                        ["Instagram", "https://www.instagram.com"],
                      ].map(([name, url]) => (
                        <button
                          key={name}
                          type="button"
                          disabled={
                            formData.pinnedDestinations.length >= 6 ||
                            formData.pinnedDestinations.some((p) => p.name === name)
                          }
                          onClick={() =>
                            applyPatch({
                              pinnedDestinations: [
                                ...formData.pinnedDestinations,
                                { id: crypto.randomUUID(), name, url },
                              ],
                            })
                          }
                          className={`rounded-full border px-2.5 py-1 text-[10.5px] font-semibold cursor-pointer disabled:opacity-35 ${btnSecondaryCls}`}
                        >
                          + {name}
                        </button>
                      ))}
                    </div>

                    {formData.pinnedDestinations.length > 0 && (
                      <div className="space-y-1.5">
                        {formData.pinnedDestinations.map((pin) => (
                          <div
                            key={pin.id}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${subPanelCls}`}
                          >
                            <span className={`min-w-0 truncate text-xs font-medium ${textPrimary}`}>
                              {pin.name}
                              <span className={`ml-2 font-mono text-[10.5px] ${textSecondary}`}>{pin.url}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                applyPatch({
                                  pinnedDestinations: formData.pinnedDestinations.filter((p) => p.id !== pin.id),
                                })
                              }
                              className="shrink-0 px-2 py-0.5 rounded-lg text-xs font-semibold text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>

                {/* Diagnostics & Resets */}
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <RotateCcw className="w-4 h-4 text-rose-400" />
                      <span>Logs, Onboarding & Resets</span>
                    </h2>
                    {resetMessage && <span className="text-xs text-cyan-400 font-semibold">{resetMessage}</span>}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRevealLogs}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-cyan-500/15 text-cyan-400 border border-cyan-500/30 hover:bg-cyan-500/25 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Reveal Diagnostic Log</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReplayTour}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-indigo-500/15 text-indigo-400 border border-indigo-500/30 hover:bg-indigo-500/25 cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                      <span>Replay Guided Tour</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleResetDefaults}
                      className={`px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer ${btnSecondaryCls}`}
                    >
                      Reset Settings
                    </button>
                    <button
                      type="button"
                      onClick={handleClearLocalData}
                      className="px-3 py-2 rounded-xl text-xs font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 border border-amber-500/30 cursor-pointer"
                    >
                      Clear Reminders &amp; Shelf
                    </button>
                    <button
                      type="button"
                      onClick={handleFullReset}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-rose-500/15 text-rose-400 border border-rose-500/35 hover:bg-rose-500/25 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Full Reset</span>
                    </button>
                  </div>
                  {logPathMessage && (
                    <p className="text-[11px] font-mono text-cyan-400 break-all">{logPathMessage}</p>
                  )}
                </section>
              </>
            )}

            {/* ===================== TAB 7: PERFORMANCE & ABOUT ===================== */}
            {activeTab === "performance" && (
              <>
                <section className={`rounded-2xl border p-5 space-y-4 ${panelCls}`}>
                  <div className="flex items-center justify-between">
                    <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                      <Cpu className="w-4 h-4 text-amber-500" />
                      <span>System & Memory</span>
                    </h2>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleRamBoost}
                        disabled={isBoostingRam}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-violet-600 hover:bg-violet-500 text-white cursor-pointer disabled:opacity-50"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        <span>{isBoostingRam ? "Boosting…" : "Boost RAM Now"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleRefreshMemory}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${btnSecondaryCls}`}
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Refresh</span>
                      </button>
                    </div>
                  </div>

                  {ramBoostMessage && (
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-400">
                      {ramBoostMessage}
                    </div>
                  )}

                  {telemetry ? (
                    <div className={`space-y-1.5 text-xs font-mono p-3.5 rounded-xl border ${subPanelCls}`}>
                      <div className="flex justify-between gap-3">
                        <span className={textSecondary}>ORBIT app (PID {telemetry.mainProcess.pid}):</span>
                        <span className={`font-bold ${textPrimary}`}>
                          {telemetry.mainProcess.privateWorkingSetMb?.toFixed(2) ?? "—"} MB
                        </span>
                      </div>
                      {telemetry.webviewProcesses.map((child) => (
                        <div key={child.pid} className={`flex justify-between gap-3 pl-3 ${textSecondary}`}>
                          <span>↳ {child.name} (PID {child.pid})</span>
                          <span>{child.privateWorkingSetMb?.toFixed(2) ?? "—"} MB</span>
                        </div>
                      ))}
                      <div className={`pt-2 mt-1 border-t flex justify-between font-bold ${dividerCls}`}>
                        <span className={textPrimary}>Combined App + WebView2 RAM:</span>
                        <span className="text-amber-500">
                          {telemetry.combinedPrivateWorkingSetMb?.toFixed(2) ?? "Incomplete"} MB
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className={`text-xs ${textSecondary}`}>
                      {telemetryError ? `Telemetry error: ${telemetryError}` : "Measuring memory…"}
                    </p>
                  )}

                  <div className={`divide-y pt-2 border-t ${dividerCls}`}>
                    {renderToggleRow(
                      "Show Hardware Monitor Section",
                      "Display CPU, GPU, RAM Boost, Disk, Network & Battery panel inside the expanded island",
                      formData.showHardwareMonitor,
                      (val) => applyPatch({ showHardwareMonitor: val })
                    )}
                    {renderToggleRow(
                      "Show System Utility Status",
                      "Show colored Wi-Fi, Bluetooth, location, hotspot, and airplane status in the hardware header",
                      formData.showSystemUtilityStatus,
                      (val) => applyPatch({ showSystemUtilityStatus: val })
                    )}
                    {renderToggleRow(
                      "Launch at Windows Sign-In",
                      "Automatically start ORBIT in the background when you sign in to Windows",
                      formData.launchAtStartup,
                      (val) => applyPatch({ launchAtStartup: val })
                    )}
                  </div>
                </section>

                <section className={`rounded-2xl border p-5 space-y-3 ${panelCls}`}>
                  <h2 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${textSecondary}`}>
                    <ShieldCheck className="w-4 h-4 text-cyan-500" />
                    <span>About ORBIT v{packageJson.version}</span>
                  </h2>
                  <p className={`text-xs leading-relaxed ${textSecondary}`}>
                    All settings, Shelf entries, reminders, and media controls stay local on this device. No account or cloud telemetry.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowPrivacyTerms(true)}
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold cursor-pointer ${btnSecondaryCls}`}
                    >
                      Terms &amp; Privacy
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        ipc
                          .openExternalUrl("https://github.com/Dineswarkumar/Orbit-Island")
                          .catch(() => {})
                      }
                      className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/20 px-3 py-2.5 text-xs font-semibold text-cyan-400 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span>GitHub</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        ipc
                          .openExternalUrl("https://github.com/Dineswarkumar/Orbit-Island/releases")
                          .catch(() => {})
                      }
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${btnSecondaryCls}`}
                    >
                      <span>Releases</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className={`text-[10.5px] font-mono pt-1 ${textSecondary}`}>
                    Config: %APPDATA%\com.orbit.island\config.json
                  </p>
                </section>
              </>
            )}
          </div>
        </main>
      </div>

      {/* Terms & Privacy Modal */}
      {showPrivacyTerms && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowPrivacyTerms(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="orbit-privacy-title"
            className={`max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-3xl border p-6 shadow-2xl ${
              isLight ? "border-slate-200 bg-white text-slate-900" : "border-slate-700 bg-slate-900 text-slate-100"
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="orbit-privacy-title" className="text-lg font-bold">
                  ORBIT Terms &amp; Privacy
                </h2>
                <p className={`mt-1 text-xs ${textSecondary}`}>
                  Version {packageJson.version} · stored locally on this PC
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Terms & Privacy"
                onClick={() => setShowPrivacyTerms(false)}
                className="rounded-lg p-2 hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-5 space-y-4 text-sm leading-relaxed">
              <div>
                <h3 className="font-semibold">Terms of use</h3>
                <p className={`mt-1 ${textSecondary}`}>
                  ORBIT is a local desktop utility provided as-is. RAM Boost asks Windows to trim working sets for user-session processes so unused pages can be reclaimed.
                </p>
              </div>
              <div>
                <h3 className="font-semibold">Local data</h3>
                <p className={`mt-1 ${textSecondary}`}>
                  Settings, reminders, file references or managed copies, and saved snippets stay on this PC. ORBIT does not upload them to any cloud service.
                </p>
              </div>
              <div>
                <h3 className="font-semibold">Network and permissions</h3>
                <p className={`mt-1 ${textSecondary}`}>
                  Online weather is optional and uses wttr.in when enabled. Media, notification, and camera/mic privacy indicators are read locally from Windows.
                </p>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
