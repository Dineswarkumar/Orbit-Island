import React, { RefObject, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Smartphone,
  X,
} from "lucide-react";
import { PinnedDestination } from "../../core/types/config";
import { LanShareSession } from "../../core/ipc/client";

export type FileDropAction =
  | "shelf"
  | "copy"
  | "lan_share"
  | "onedrive"
  | "share"
  | `website:${string}`;

function renderDropBrandIcon(id: FileDropAction): React.ReactNode {
  if (id === "shelf") {
    return (
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-md border border-amber-300/35"
        style={{ background: "linear-gradient(135deg, rgba(245,158,11,0.32), rgba(217,119,6,0.18))" }}
      >
        <svg className="w-5 h-5 text-amber-300" viewBox="0 0 24 24" fill="currentColor">
          <path d="M20 6h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-2 10H6v-2h12v2z" />
        </svg>
      </div>
    );
  }
  if (id === "copy") {
    return (
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-md border border-emerald-300/35"
        style={{ background: "linear-gradient(135deg, rgba(16,185,129,0.32), rgba(5,150,105,0.18))" }}
      >
        <svg className="w-5 h-5 text-emerald-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <rect x="9" y="9" width="11" height="11" rx="2.5" fill="rgba(16,185,129,0.22)" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" strokeLinecap="round" />
        </svg>
      </div>
    );
  }
  if (id === "lan_share") {
    return (
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-md border border-violet-300/40"
        style={{ background: "linear-gradient(135deg, rgba(168,85,247,0.38), rgba(99,102,241,0.22))" }}
      >
        <svg className="w-5 h-5 text-violet-200" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="6" y="2.5" width="12" height="19" rx="2.5" fill="rgba(168,85,247,0.16)" />
          <rect x="9.2" y="6.5" width="2.2" height="2.2" fill="currentColor" stroke="none" />
          <rect x="12.6" y="6.5" width="2.2" height="2.2" fill="currentColor" stroke="none" />
          <rect x="9.2" y="9.9" width="2.2" height="2.2" fill="currentColor" stroke="none" />
          <rect x="12.6" y="9.9" width="2.2" height="2.2" fill="currentColor" stroke="none" />
          <line x1="10.5" y1="18" x2="13.5" y2="18" strokeLinecap="round" />
        </svg>
      </div>
    );
  }
  if (id === "onedrive") {
    return (
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-md border border-sky-300/35"
        style={{ background: "linear-gradient(135deg, rgba(14,165,233,0.28), rgba(3,105,161,0.2))" }}
      >
        {/* Multi-tone OneDrive cloud emblem */}
        <svg className="w-5.5 h-5.5 w-[22px] h-[22px]" viewBox="0 0 24 24" fill="none">
          <path d="M9.6 8.2a4.6 4.6 0 0 1 8.5 1.3A3.5 3.5 0 0 1 18.5 16H7.2a3.7 3.7 0 0 1-.8-7.3 4.6 4.6 0 0 1 3.2-.5Z" fill="#28A8EA" />
          <path d="M7.2 16h11.3a3.5 3.5 0 0 0 .3-6.98 4.4 4.4 0 0 0-5.4 2.18L9.6 16H7.2Z" fill="#0364B8" opacity="0.85" />
          <path d="M5.2 12.2a3.6 3.6 0 0 0 2 3.8h6.4l-2.3-3.2a3.8 3.8 0 0 0-6.1-.6Z" fill="#50D9FF" opacity="0.9" />
        </svg>
      </div>
    );
  }
  if (id === "share") {
    return (
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-md border border-cyan-300/35"
        style={{ background: "linear-gradient(135deg, rgba(56,189,248,0.32), rgba(37,99,235,0.18))" }}
      >
        <svg className="w-5 h-5 text-sky-200" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <circle cx="18" cy="5.5" r="2.5" fill="currentColor" />
          <circle cx="6" cy="12" r="2.5" fill="currentColor" />
          <circle cx="18" cy="18.5" r="2.5" fill="currentColor" />
          <line x1="8.3" y1="10.8" x2="15.7" y2="6.7" />
          <line x1="8.3" y1="13.2" x2="15.7" y2="17.3" />
        </svg>
      </div>
    );
  }
  return (
    <div
      className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-md border border-teal-300/35"
      style={{ background: "linear-gradient(135deg, rgba(45,212,191,0.32), rgba(13,148,136,0.18))" }}
    >
      <svg className="w-5 h-5 text-teal-200" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="9" />
        <ellipse cx="12" cy="12" rx="4" ry="9" />
        <line x1="3" y1="12" x2="21" y2="12" />
      </svg>
    </div>
  );
}

const CORE_TARGETS: Array<{
  id: FileDropAction;
  title: string;
  detail: string;
}> = [
  { id: "shelf", title: "Save to Shelf", detail: "Keep handy" },
  { id: "copy", title: "Copy File", detail: "Ctrl+V anywhere" },
  { id: "lan_share", title: "Send to Phone", detail: "QR · Wi-Fi" },
  { id: "onedrive", title: "OneDrive", detail: "Save to cloud" },
  { id: "share", title: "Windows Share", detail: "Nearby · Apps" },
];

interface FileDropTrayProps {
  fileCount: number;
  webDropSummary?: string | null;
  storageMode: "reference" | "copy";
  pinnedDestinations: PinnedDestination[];
  selected: FileDropAction;
  message: string | null;
  error: boolean;
  lanShareSession?: LanShareSession | null;
  scrollRef: RefObject<HTMLDivElement>;
  onSelect: (action: FileDropAction) => void;
  onClose: () => void;
}

export const FileDropTray: React.FC<FileDropTrayProps> = ({
  fileCount,
  webDropSummary = null,
  storageMode,
  pinnedDestinations,
  selected,
  message,
  error,
  lanShareSession = null,
  scrollRef,
  onSelect,
  onClose,
}) => {
  const [copiedUrl, setCopiedUrl] = useState(false);

  const handleCopyLanUrl = () => {
    if (!lanShareSession?.url) return;
    navigator.clipboard
      ?.writeText(lanShareSession.url)
      .then(() => {
        setCopiedUrl(true);
        window.setTimeout(() => setCopiedUrl(false), 1800);
      })
      .catch(() => {});
  };

  return (
    <div
      className="absolute inset-0 z-[30] flex flex-col px-5 py-2.5 select-none"
      onWheel={(e) => e.stopPropagation()}
    >
      {/* Top Header */}
      <div className="flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {lanShareSession && (
            <span className="w-6 h-6 rounded-lg bg-violet-500/25 border border-violet-400/50 flex items-center justify-center shrink-0">
              <Smartphone className="w-3.5 h-3.5 text-violet-200" />
            </span>
          )}
          <div className="min-w-0">
            <div className="text-[13.5px] font-bold tracking-tight" style={{ color: "var(--island-text)" }}>
              {lanShareSession ? "Send to Phone via Wi-Fi" : "Drop to send"}
            </div>
            <div className="text-[11px] font-medium truncate" style={{ color: "var(--island-muted)" }}>
              {lanShareSession
                ? `${lanShareSession.primaryName}${
                    lanShareSession.fileCount > 1 ? ` + ${lanShareSession.fileCount - 1} more` : ""
                  } · Auto-stops in 5m`
                : message ??
                  webDropSummary ??
                  `${fileCount} ${fileCount === 1 ? "file" : "files"} · ${
                    storageMode === "copy" ? "Managed copy" : "Reference only"
                  }`}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 rounded-full flex items-center justify-center border border-white/20 bg-black/15 text-white/80 hover:!bg-rose-500/35 hover:!border-rose-400/80 hover:!text-rose-100 transition-all cursor-pointer shrink-0"
          aria-label="Close file drop tray"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Main Content: Either QR Phone Transfer Session OR Clean Colorful Target Strip */}
      {lanShareSession ? (
        <div className="flex items-center gap-4 mt-2 flex-1 min-h-0">
          <div className="p-1.5 rounded-2xl bg-white shadow-lg shrink-0 flex items-center justify-center border border-white/60">
            <img
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(lanShareSession.qrSvg)}`}
              alt="Scan QR to download file on phone"
              draggable={false}
              className="w-[100px] h-[100px] block"
            />
          </div>
          <div className="flex flex-col justify-between flex-1 h-[108px] min-w-0">
            <div>
              <div className="text-[12.5px] font-bold" style={{ color: "var(--island-text)" }}>
                Scan with your phone camera
              </div>
              <div
                className="text-[11px] mt-0.5 leading-snug"
                style={{ color: "var(--island-body, var(--island-text))" }}
              >
                Make sure your phone is on the same Wi-Fi network. File streams at full speed directly from your PC.
              </div>
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <div
                className="flex-1 min-w-0 px-2.5 py-1 rounded-xl border border-white/15 bg-black/25 text-[10.5px] font-mono truncate select-all"
                style={{ color: "var(--island-muted)" }}
                title={lanShareSession.url}
              >
                {lanShareSession.url}
              </div>
              <button
                type="button"
                onClick={handleCopyLanUrl}
                className="px-3 py-1 rounded-xl text-[11px] font-bold border backdrop-blur-md transition-all cursor-pointer flex items-center space-x-1 shrink-0 bg-sky-500/25 border-sky-400/55 text-white hover:!bg-sky-500/45 hover:!border-sky-300/85"
              >
                {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedUrl ? "Copied" : "Copy Link"}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1 rounded-xl text-[11px] font-semibold border border-white/20 bg-white/10 hover:!bg-rose-500/35 hover:!border-rose-400/80 hover:!text-rose-100 transition-all cursor-pointer shrink-0"
                style={{ color: "var(--island-text)" }}
              >
                Stop & Close
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5 mt-2 min-h-0 flex-1">
            <button
              type="button"
              onClick={() => scrollRef.current?.scrollBy({ left: -210, behavior: "smooth" })}
              className="w-7 h-12 shrink-0 rounded-xl border border-white/15 bg-black/15 text-white/75 hover:text-white hover:bg-sky-500/25 hover:border-sky-400/50 transition-all cursor-pointer"
              aria-label="Scroll drop targets left"
            >
              <ChevronLeft className="w-4 h-4 mx-auto" />
            </button>
            <div
              ref={scrollRef}
              data-orbit-drop-scroll="true"
              onWheel={(e) => {
                e.stopPropagation();
                if (scrollRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  scrollRef.current.scrollLeft += e.deltaY * 0.75;
                }
              }}
              className="flex-1 flex items-stretch gap-2.5 overflow-x-auto overscroll-x-contain py-0.5 scroll-smooth"
              style={{ scrollbarWidth: "none" }}
            >
              {[
                ...CORE_TARGETS,
                ...pinnedDestinations.map((destination) => ({
                  id: `website:${destination.id}` as FileDropAction,
                  title: destination.name,
                  detail: "Open & attach",
                })),
              ].map(({ id, title, detail }) => (
                <button
                  type="button"
                  key={id}
                  data-orbit-drop-action={id}
                  onClick={() => onSelect(id)}
                  className={`shrink-0 w-[124px] rounded-2xl border px-2.5 py-2 flex flex-col items-center justify-center text-center gap-1.5 transition-[background-color,border-color,transform,box-shadow] duration-150 cursor-pointer ${
                    selected === id
                      ? "border-[var(--theme-accent)] bg-[color-mix(in_srgb,var(--theme-accent)_24%,rgba(15,23,42,0.45))] shadow-[0_0_18px_color-mix(in_srgb,var(--theme-accent)_30%,transparent)] scale-[1.02]"
                      : "border-white/15 bg-black/15 hover:bg-white/10 hover:border-white/30"
                  }`}
                >
                  {renderDropBrandIcon(id)}
                  <div className="min-w-0 w-full leading-tight">
                    <span
                      className="block text-[11.5px] font-bold truncate"
                      style={{ color: "var(--island-text)" }}
                    >
                      {title}
                    </span>
                    <span
                      className="block text-[9.5px] font-medium truncate mt-0.5"
                      style={{ color: "var(--island-muted)" }}
                    >
                      {detail}
                    </span>
                  </div>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => scrollRef.current?.scrollBy({ left: 210, behavior: "smooth" })}
              className="w-7 h-12 shrink-0 rounded-xl border border-white/15 bg-black/15 text-white/75 hover:text-white hover:bg-sky-500/25 hover:border-sky-400/50 transition-all cursor-pointer"
              aria-label="Scroll drop targets right"
            >
              <ChevronRight className="w-4 h-4 mx-auto" />
            </button>
          </div>
          <div
            className={`h-4 mt-0.5 text-[10px] font-medium flex items-center gap-1 ${
              error ? "text-rose-200" : "text-emerald-200"
            }`}
          >
            {message && !error && <CheckCircle2 className="w-3 h-3 shrink-0" />}
            <span className="truncate">{message && error ? message : message ? "Drop finished" : ""}</span>
          </div>
        </>
      )}
    </div>
  );
};
