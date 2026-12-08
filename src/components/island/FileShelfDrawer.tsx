import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  LayoutGrid,
  Link2,
  MoreHorizontal,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { ShelfItem } from "../../core/types/shelf";
import { ipc } from "../../core/ipc/client";
import { useConfigStore } from "../../core/stores/useConfigStore";

interface FileShelfDrawerProps {
  items: ShelfItem[];
  onBack: () => void;
  onRefresh: () => void;
  onMeasuredHeight?: (height: number | null) => void;
}

type ShelfTab = "all" | "files" | "links" | "text";

interface SavedSnippet {
  id: string;
  text: string;
  keepAfterRestart: boolean;
  savedAt: number;
}

const readSavedSnippets = (): SavedSnippet[] => {
  try {
    const saved = JSON.parse(localStorage.getItem("orbit_shelf_snippets") || "[]");
    const temporary = JSON.parse(sessionStorage.getItem("orbit_shelf_temporary_snippets") || "[]");
    return [...(Array.isArray(saved) ? saved : []), ...(Array.isArray(temporary) ? temporary : [])];
  } catch {
    return [];
  }
};

const isSnippetUrl = (text: string): boolean => /^https?:\/\//i.test(text.trim());

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const FileShelfDrawer: React.FC<FileShelfDrawerProps> = ({
  items,
  onBack,
  onRefresh,
  onMeasuredHeight,
}) => {
  const { config, updateConfig } = useConfigStore();
  const [activeTab, setActiveTab] = useState<ShelfTab>("all");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const processingRef = useRef(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [snippets, setSnippets] = useState<SavedSnippet[]>(readSavedSnippets);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showSnippetEditor, setShowSnippetEditor] = useState(false);
  const [snippetText, setSnippetText] = useState("");
  const [keepSnippet, setKeepSnippet] = useState(true);
  const dragOutStartRef = useRef<{ x: number; y: number; path: string } | null>(null);
  const shelfContainerRef = useRef<HTMLDivElement | null>(null);
  const lastReportedShelfHeightRef = useRef<number | null>(null);

  React.useEffect(() => {
    const syncSnippets = () => setSnippets(readSavedSnippets());
    window.addEventListener("orbit-shelf-snippets-updated", syncSnippets);
    return () => window.removeEventListener("orbit-shelf-snippets-updated", syncSnippets);
  }, []);

  const linkSnippets = useMemo(
    () => snippets.filter((s) => isSnippetUrl(s.text)),
    [snippets]
  );
  const textSnippets = useMemo(
    () => snippets.filter((s) => !isSnippetUrl(s.text)),
    [snippets]
  );

  const counts: Record<ShelfTab, number> = {
    all: items.length + snippets.length,
    files: items.length,
    links: linkSnippets.length,
    text: textSnippets.length,
  };

  const storeSnippets = (next: SavedSnippet[]) => {
    try {
      localStorage.setItem(
        "orbit_shelf_snippets",
        JSON.stringify(next.filter((item) => item.keepAfterRestart))
      );
      sessionStorage.setItem(
        "orbit_shelf_temporary_snippets",
        JSON.stringify(next.filter((item) => !item.keepAfterRestart))
      );
      setSnippets(next);
    } catch {
      setActionError("Could not save this item. Local browser storage may be full.");
    }
  };

  const handleSaveSnippet = () => {
    const text = snippetText.trim();
    if (!text) return;
    if (text.length > 50_000) {
      setActionError("Text is too long to save (50,000 character limit).");
      return;
    }
    const nextItem: SavedSnippet = {
      id: crypto.randomUUID(),
      text,
      keepAfterRestart: keepSnippet,
      savedAt: Date.now(),
    };
    storeSnippets([nextItem, ...snippets]);
    setSnippetText("");
    setShowSnippetEditor(false);
    setActionError(null);
    if (activeTab === "files") {
      setActiveTab(isSnippetUrl(text) ? "links" : "text");
    }
  };

  const handleCopyText = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1600);
    } catch (err) {
      setActionError("Failed to copy: " + String(err));
      setTimeout(() => setActionError(null), 3000);
    }
  };

  const handleToggleStorageMode = async () => {
    const nextMode = config.shelfStorageMode === "copy" ? "reference" : "copy";
    try {
      await updateConfig({ ...config, shelfStorageMode: nextMode });
      setShowMoreMenu(false);
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 3000);
    }
  };

  const handleAddFile = async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    setShowAddMenu(false);
    setActionError(null);
    setIsProcessing(true);
    try {
      const picked = await ipc.pickShelfFile();
      if (picked) {
        await ipc.addShelfItem(picked);
        onRefresh();
        if (activeTab === "links" || activeTab === "text") {
          setActiveTab("files");
        }
      }
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 3500);
    } finally {
      processingRef.current = false;
      setIsProcessing(false);
    }
  };

  const handleOpen = async (id: string) => {
    if (processingRef.current) return;
    processingRef.current = true;
    setActionError(null);
    try {
      await ipc.openShelfFile(id);
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 3500);
    } finally {
      setTimeout(() => {
        processingRef.current = false;
      }, 350);
    }
  };

  const handleSendToApp = async (filePath: string, displayName: string) => {
    if (processingRef.current) return;
    processingRef.current = true;
    setActionError(null);
    setActionNotice(null);
    try {
      const [result] = await ipc.handleFileDrop([filePath], "open_with");
      if (result?.error) throw new Error(result.error);
      setActionNotice(`Choose an app for ${displayName} in Windows Open with.`);
      setTimeout(() => setActionNotice(null), 4500);
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 4000);
    } finally {
      setTimeout(() => {
        processingRef.current = false;
      }, 350);
    }
  };

  const handleSendToPinnedSite = async (shelfItemId: string, destinationId: string) => {
    if (processingRef.current) return;
    processingRef.current = true;
    setActionError(null);
    try {
      const destination = config.pinnedDestinations.find((item) => item.id === destinationId);
      if (!destination) return;
      await ipc.openExternalUrl(destination.url);
      await ipc.showShelfFileInFolder(shelfItemId);
      setActionNotice(`Opened ${destination.name} and revealed the file.`);
      setTimeout(() => setActionNotice(null), 5000);
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 4000);
    } finally {
      setTimeout(() => {
        processingRef.current = false;
      }, 350);
    }
  };

  const handleReveal = async (id: string) => {
    if (processingRef.current) return;
    processingRef.current = true;
    setActionError(null);
    try {
      await ipc.showShelfFileInFolder(id);
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 3500);
    } finally {
      setTimeout(() => {
        processingRef.current = false;
      }, 350);
    }
  };

  const handleRemove = async (id: string) => {
    if (processingRef.current) return;
    processingRef.current = true;
    setActionError(null);
    try {
      await ipc.removeShelfItem(id);
      onRefresh();
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 3500);
    } finally {
      setTimeout(() => {
        processingRef.current = false;
      }, 350);
    }
  };

  const handleClear = async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    setShowMoreMenu(false);
    setActionError(null);
    try {
      await ipc.clearShelf();
      storeSnippets([]);
      onRefresh();
    } catch (err) {
      setActionError(String(err));
      setTimeout(() => setActionError(null), 3500);
    } finally {
      setTimeout(() => {
        processingRef.current = false;
      }, 350);
    }
  };

  const visibleSnippets =
    activeTab === "all"
      ? snippets
      : activeTab === "links"
      ? linkSnippets
      : activeTab === "text"
      ? textSnippets
      : [];

  const visibleFiles = activeTab === "all" || activeTab === "files" ? items : [];
  const isEmpty = visibleSnippets.length === 0 && visibleFiles.length === 0;

  const emptyLabel =
    activeTab === "files"
      ? "No saved files"
      : activeTab === "links"
      ? "No saved links"
      : activeTab === "text"
      ? "No saved text snippets"
      : "Shelf is empty";

  const visibleCount = visibleSnippets.length + visibleFiles.length;

  useLayoutEffect(() => {
    if (!onMeasuredHeight) return;
    const measure = () => {
      const el = shelfContainerRef.current;
      if (!el) return;
      // Add 24px for outer container vertical padding; default >= 248px fits 3 items comfortably
      const rawH = Math.ceil(el.scrollHeight + 24);
      const clampedH = Math.max(256, Math.min(324, rawH));
      if (
        lastReportedShelfHeightRef.current === null ||
        Math.abs(lastReportedShelfHeightRef.current - clampedH) >= 2
      ) {
        lastReportedShelfHeightRef.current = clampedH;
        onMeasuredHeight(clampedH);
      }
    };
    measure();
    const el = shelfContainerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => {
      ro.disconnect();
      lastReportedShelfHeightRef.current = null;
      onMeasuredHeight(null);
    };
  }, [onMeasuredHeight, visibleCount, showSnippetEditor, activeTab]);

  const tabs: { id: ShelfTab; label: string; icon: React.ReactNode }[] = [
    { id: "all", label: "All", icon: <LayoutGrid className="w-3.5 h-3.5" /> },
    { id: "files", label: "Files", icon: <Folder className="w-3.5 h-3.5" /> },
    { id: "links", label: "Links", icon: <Link2 className="w-3.5 h-3.5" /> },
    { id: "text", label: "Text", icon: <FileText className="w-3.5 h-3.5" /> },
  ];

  return (
    <div
      ref={shelfContainerRef}
      onWheel={(e) => e.stopPropagation()}
      className="flex flex-col justify-between min-h-full w-full select-none relative px-1 py-1 gap-2"
      onClick={() => {
        if (showAddMenu) setShowAddMenu(false);
        if (showMoreMenu) setShowMoreMenu(false);
      }}
    >
      {/* Clean Top Row (mirroring Notifications page): [← Back] | [All/Files/Links/Text pills] | [+] [...] [×] */}
      <div className="flex items-center justify-between gap-2 w-full shrink-0">
        <div className="flex items-center space-x-2 min-w-0 flex-1">
          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              onBack();
            }}
            className="px-3 py-1.5 rounded-xl text-[11.5px] font-semibold orbit-pill-badge-3d backdrop-blur-md hover:!bg-sky-500/25 hover:!border-sky-400/60 hover:!text-white transition-all cursor-pointer flex items-center space-x-1 shrink-0"
            style={{ color: "var(--island-text)" }}
            aria-label="Back to Home"
          >
            <ArrowLeft className="w-3.5 h-3.5" strokeWidth={2.2} />
            <span>Back</span>
          </button>

          <div className="w-px h-4 bg-white/15 shrink-0" />

          <div
            className="flex items-center space-x-1 overflow-x-auto no-scrollbar min-w-0 py-0.5"
            role="tablist"
            aria-label="Filter shelf items"
          >
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveTab(tab.id);
                  }}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-bold flex items-center space-x-1.5 shrink-0 transition-all cursor-pointer border ${
                    isActive
                      ? "hover:brightness-110"
                      : "orbit-pill-badge-3d opacity-85 hover:opacity-100 hover:!bg-white/15"
                  }`}
                  style={
                    isActive
                      ? {
                          color: "var(--island-text)",
                          backgroundColor:
                            "color-mix(in srgb, var(--theme-accent) 22%, rgba(15, 23, 42, 0.55))",
                          borderColor:
                            "color-mix(in srgb, var(--theme-accent) 75%, transparent)",
                          boxShadow:
                            "0 0 12px color-mix(in srgb, var(--theme-accent) 32%, transparent), inset 0 1px 0 rgba(255,255,255,0.22)",
                        }
                      : { color: "var(--island-text)" }
                  }
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {counts[tab.id] > 0 && (
                    <span className="text-[10px] px-1 rounded-full bg-white/15 text-white font-bold tabular-nums">
                      {counts[tab.id]}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Quick Action Icons: + (Add), ... (More), x (Close) */}
        <div className="flex items-center gap-1 shrink-0 relative">
          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              setShowMoreMenu(false);
              setShowAddMenu((prev) => !prev);
            }}
            className="p-1.5 rounded-xl orbit-pill-badge-3d backdrop-blur-md hover:!bg-sky-500/30 hover:!border-sky-400/70 hover:!text-white transition-all cursor-pointer disabled:opacity-50"
            style={{ color: "var(--island-text)" }}
            title="Add file, link, or text"
            aria-label="Add item to Shelf"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowAddMenu(false);
              setShowMoreMenu((prev) => !prev);
            }}
            className="p-1.5 rounded-xl orbit-pill-badge-3d backdrop-blur-md hover:!bg-white/15 transition-all cursor-pointer"
            style={{ color: "var(--island-text)" }}
            title="Shelf options"
            aria-label="Shelf options"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              onBack();
            }}
            className="p-1.5 rounded-xl orbit-pill-badge-3d backdrop-blur-md hover:!bg-rose-500/35 hover:!border-rose-400/75 hover:!text-rose-100 transition-all cursor-pointer"
            style={{ color: "var(--island-text)" }}
            aria-label="Close Shelf view"
          >
            <X className="w-3.5 h-3.5" />
          </button>

          {/* Compact + Add Popover */}
          {showAddMenu && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-8 z-40 w-40 rounded-xl orbit-card-3d bg-slate-950/95 border border-white/20 p-1 shadow-xl space-y-0.5"
            >
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleAddFile}
                className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11.5px] font-semibold text-white hover:bg-sky-500/25 flex items-center gap-2 cursor-pointer"
              >
                <Folder className="w-3.5 h-3.5 text-sky-400" />
                <span>Add File…</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddMenu(false);
                  setShowSnippetEditor(true);
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11.5px] font-semibold text-white hover:bg-emerald-500/25 flex items-center gap-2 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-emerald-400" />
                <span>Add Text / Link</span>
              </button>
            </div>
          )}

          {/* Compact ... Options Popover */}
          {showMoreMenu && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-8 z-40 w-48 rounded-xl orbit-card-3d bg-slate-950/95 border border-white/20 p-1 shadow-xl space-y-0.5"
            >
              <button
                type="button"
                onClick={handleToggleStorageMode}
                className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] font-semibold text-white hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Storage Mode</span>
                <span
                  className={
                    config.shelfStorageMode === "copy" ? "text-emerald-300" : "text-sky-300"
                  }
                >
                  {config.shelfStorageMode === "copy" ? "Copied files" : "Path only"}
                </span>
              </button>
              {(items.length > 0 || snippets.length > 0) && (
                <button
                  type="button"
                  onClick={handleClear}
                  disabled={isProcessing}
                  className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] font-semibold text-rose-300 hover:bg-rose-500/25 flex items-center gap-2 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear Shelf</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Inline Status Banners */}
      {actionError && (
        <div className="text-[11px] text-rose-200 bg-rose-950/70 border border-rose-500/40 rounded-xl px-3 py-1.5 truncate shrink-0">
          {actionError}
        </div>
      )}
      {actionNotice && (
        <div className="text-[11px] text-cyan-100 bg-cyan-950/65 border border-cyan-500/40 rounded-xl px-3 py-1.5 truncate shrink-0">
          {actionNotice}
        </div>
      )}

      {/* Text / Link Editor */}
      {showSnippetEditor && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 rounded-xl border border-white/20 bg-black/30 p-2.5 space-y-2"
        >
          <textarea
            value={snippetText}
            onChange={(event) => setSnippetText(event.target.value)}
            placeholder="Paste text or https:// link to save…"
            maxLength={50000}
            aria-label="Text or URL to save to Shelf"
            className="w-full h-14 resize-none rounded-lg border border-white/15 bg-black/30 px-2.5 py-1.5 text-[11.5px] text-white outline-none placeholder:text-white/45 focus:border-cyan-400/60"
          />
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-white/85 cursor-pointer">
              <input
                type="checkbox"
                checked={keepSnippet}
                onChange={(event) => setKeepSnippet(event.target.checked)}
                className="accent-emerald-500"
              />
              Keep after restart
            </label>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setShowSnippetEditor(false)}
                className="rounded-lg px-3 py-1 text-[11px] font-semibold text-white/80 hover:bg-rose-500/25 hover:text-rose-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveSnippet}
                disabled={!snippetText.trim()}
                className="rounded-lg px-3 py-1 text-[11px] font-bold text-white disabled:opacity-40 hover:brightness-115 cursor-pointer"
                style={{ backgroundColor: "var(--theme-accent, #10b981)" }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Spacious Scrollable Items Area (shows at least 3 files comfortably at a time) */}
      <div className="flex-1 overflow-y-auto space-y-2 pr-0.5 min-h-[158px] max-h-[214px]">
        {isEmpty ? (
          <div className="rounded-xl orbit-card-3d flex flex-col items-center justify-center min-h-[146px] text-center py-5 px-4">
            <span
              className="text-[13px] font-bold"
              style={{ color: "var(--island-text)" }}
            >
              {emptyLabel}
            </span>
            <span
              className="text-[11.5px] mt-1"
              style={{ color: "var(--island-body, var(--island-text))" }}
            >
              Drop files onto ORBIT or click Add File below
            </span>
          </div>
        ) : (
          <>
            {visibleSnippets.map((snippet) => {
              const isUrl = isSnippetUrl(snippet.text);
              const isCopied = copiedId === snippet.id;
              return (
                <div
                  key={snippet.id}
                  className="orbit-card-3d rounded-xl px-3 py-2 flex items-center justify-between gap-2.5 border hover:border-sky-300/35 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                        isUrl
                          ? "bg-sky-500/25 text-sky-200 border border-sky-400/40"
                          : "bg-emerald-500/25 text-emerald-200 border border-emerald-400/40"
                      }`}
                    >
                      {isUrl ? <Link2 className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
                    </span>
                    <div className="min-w-0 flex-1 leading-tight">
                      <div
                        className="text-[12px] font-semibold truncate"
                        style={{ color: "var(--island-text)" }}
                      >
                        {snippet.text}
                      </div>
                      <div
                        className="text-[10.5px] font-medium mt-0.5"
                        style={{ color: "var(--island-muted)" }}
                      >
                        {isUrl ? "Link" : "Text"} · {snippet.keepAfterRestart ? "Kept across restarts" : "Session only"}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      title={isCopied ? "Copied!" : "Copy"}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCopyText(snippet.id, snippet.text);
                      }}
                      className={`p-1.5 rounded-lg transition-all cursor-pointer ${
                        isCopied
                          ? "text-emerald-200 bg-emerald-500/30"
                          : "text-white/80 hover:text-white hover:bg-sky-500/30"
                      }`}
                    >
                      {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    {isUrl && (
                      <button
                        type="button"
                        title="Open link"
                        onClick={(e) => {
                          e.stopPropagation();
                          ipc
                            .openExternalUrl(snippet.text)
                            .catch((error) => setActionError(String(error)));
                        }}
                        className="p-1.5 rounded-lg text-sky-200 hover:text-white hover:bg-sky-500/35 transition-all cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      title="Remove"
                      onClick={(e) => {
                        e.stopPropagation();
                        storeSnippets(snippets.filter((item) => item.id !== snippet.id));
                      }}
                      className="p-1.5 rounded-lg text-white/70 hover:bg-rose-500/35 hover:text-rose-100 transition-all cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}

            {visibleFiles.map((item) => {
              const ext = (item.extension || "FILE").toUpperCase().slice(0, 4);
              const isMissing = item.exists === false;
              const isCopied = copiedId === item.id;
              return (
                <div
                  key={item.id}
                  onPointerDown={(e) => {
                    if (isMissing || e.button !== 0) return;
                    if ((e.target as HTMLElement).closest("button, select, option, input, textarea")) {
                      return;
                    }
                    dragOutStartRef.current = {
                      x: e.clientX,
                      y: e.clientY,
                      path: item.filePath,
                    };
                  }}
                  onPointerMove={(e) => {
                    const start = dragOutStartRef.current;
                    if (!start || start.path !== item.filePath) return;
                    if ((e.buttons & 1) === 0) {
                      dragOutStartRef.current = null;
                      return;
                    }
                    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 6) {
                      dragOutStartRef.current = null;
                      ipc.startShelfFileDrag(start.path).catch((err) => {
                        setActionError(String(err));
                        setTimeout(() => setActionError(null), 3000);
                      });
                    }
                  }}
                  onPointerUp={() => {
                    dragOutStartRef.current = null;
                  }}
                  onPointerCancel={() => {
                    dragOutStartRef.current = null;
                  }}
                  className={`orbit-card-3d rounded-xl px-3 py-2 flex items-center justify-between gap-2.5 border ${
                    isMissing
                      ? "border-rose-500/40 opacity-80"
                      : "cursor-grab active:cursor-grabbing hover:border-sky-300/35"
                  } transition-colors`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span
                      className={`text-[9.5px] font-mono font-bold px-2 py-1 rounded-lg uppercase shrink-0 ${
                        isMissing
                          ? "bg-rose-500/25 text-rose-200 border border-rose-500/40"
                          : "bg-sky-500/25 text-sky-200 border border-sky-400/40"
                      }`}
                    >
                      {ext}
                    </span>
                    <div className="min-w-0 flex-1 leading-tight">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`text-[12px] font-semibold truncate ${
                            isMissing ? "text-rose-200 line-through" : ""
                          }`}
                          style={isMissing ? undefined : { color: "var(--island-text)" }}
                        >
                          {item.displayName}
                        </span>
                        {isMissing && (
                          <span className="text-[8.5px] px-1.5 py-0.5 rounded bg-rose-500/30 text-rose-200 font-bold uppercase shrink-0">
                            Missing
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[10.5px] font-medium mt-0.5"
                        style={{ color: "var(--island-muted)" }}
                      >
                        {formatFileSize(item.fileSize)}
                        {!isMissing && item.isManagedCopy ? " · Copied · Drag out" : " · Drag out"}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCopyText(item.id, item.filePath);
                      }}
                      className={`p-1.5 rounded-lg transition-all cursor-pointer ${
                        isCopied
                          ? "text-emerald-200 bg-emerald-500/30"
                          : "text-white/80 hover:text-white hover:bg-sky-500/30"
                      }`}
                      title={isCopied ? "Copied path!" : "Copy file path"}
                    >
                      {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSendToApp(item.filePath, item.displayName);
                      }}
                      className="p-1.5 rounded-lg text-cyan-200/85 hover:text-white hover:bg-sky-500/30 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      title={isMissing ? "File missing" : "Send to app"}
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                    {config.pinnedDestinations.length > 0 && !isMissing && (
                      <select
                        aria-label={`Open ${item.displayName} with a pinned destination`}
                        defaultValue=""
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => {
                          if (event.target.value) {
                            handleSendToPinnedSite(item.id, event.target.value);
                          }
                          event.target.value = "";
                        }}
                        className="max-w-[58px] rounded-md border border-cyan-500/30 bg-slate-950/85 px-1.5 py-0.5 text-[9.5px] text-cyan-100"
                        title="Open pinned website"
                      >
                        <option value="">Web…</option>
                        {config.pinnedDestinations.map((destination) => (
                          <option key={destination.id} value={destination.id}>
                            {destination.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpen(item.id);
                      }}
                      className="p-1.5 rounded-lg text-sky-200 hover:text-white hover:bg-sky-500/35 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      title={isMissing ? "File missing" : "Open file"}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleReveal(item.id);
                      }}
                      className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-sky-500/25 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      title={isMissing ? "File missing" : "Reveal in File Explorer"}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemove(item.id);
                      }}
                      className="p-1.5 rounded-lg text-white/70 hover:text-rose-100 hover:bg-rose-500/35 transition-all cursor-pointer"
                      title="Remove from Shelf (never deletes original file)"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Bottom Footer Row (matching Notifications page) */}
      <div className="flex items-center justify-between pt-2 border-t border-white/15 text-[11.5px] shrink-0">
        <span className="font-semibold truncate" style={{ color: "var(--island-muted)" }}>
          {visibleCount} {visibleCount === 1 ? "item" : "items"} ·{" "}
          {config.shelfStorageMode === "copy" ? "Copied" : "Path only"}
        </span>
        <div className="flex items-center space-x-2 shrink-0">
          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              handleAddFile();
            }}
            className="px-3 py-1 rounded-xl font-bold backdrop-blur-md transition-all cursor-pointer text-[11.5px] flex items-center space-x-1 border hover:!bg-sky-500/45 hover:!border-sky-300/85 hover:!text-white hover:shadow-[0_0_16px_rgba(56,189,248,0.55)] disabled:opacity-50"
            style={{
              color: "var(--island-text)",
              backgroundColor:
                "color-mix(in srgb, var(--theme-accent) 24%, rgba(15, 23, 42, 0.55))",
              borderColor:
                "color-mix(in srgb, var(--theme-accent) 72%, transparent)",
              boxShadow:
                "0 0 12px color-mix(in srgb, var(--theme-accent) 30%, transparent), inset 0 1px 0 rgba(255,255,255,0.2)",
            }}
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={2.3} />
            <span>Add File</span>
          </button>
          {(items.length > 0 || snippets.length > 0) && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={(e) => {
                e.stopPropagation();
                handleClear();
              }}
              className="px-3 py-1 rounded-xl orbit-pill-badge-3d font-semibold backdrop-blur-md hover:!bg-rose-500/32 hover:!border-rose-400/75 hover:!text-rose-100 hover:shadow-[0_0_14px_rgba(244,63,94,0.4)] transition-all cursor-pointer text-[11.5px]"
              style={{ color: "var(--island-text)" }}
            >
              Clear all
            </button>
          )}
          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              onBack();
            }}
            className="px-3 py-1 rounded-xl font-semibold orbit-pill-badge-3d backdrop-blur-md hover:!bg-rose-500/35 hover:!border-rose-400/75 hover:!text-rose-100 transition-all cursor-pointer text-[11.5px]"
            style={{ color: "var(--island-text)" }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
