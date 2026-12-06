import React, { useMemo, useRef, useState } from "react";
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

  const tabs: { id: ShelfTab; label: string; icon: React.ReactNode }[] = [
    { id: "all", label: "All", icon: <LayoutGrid className="w-3 h-3" /> },
    { id: "files", label: "Files", icon: <Folder className="w-3 h-3" /> },
    { id: "links", label: "Links", icon: <Link2 className="w-3 h-3" /> },
    { id: "text", label: "Text", icon: <FileText className="w-3 h-3" /> },
  ];

  return (
    <div
      className="flex flex-col h-full w-full select-none relative"
      onClick={() => {
        if (showAddMenu) setShowAddMenu(false);
        if (showMoreMenu) setShowMoreMenu(false);
      }}
    >
      {/* Clean Single-Row Header: [<-] Shelf | [All | Files | Links | Text] | [+] [...] */}
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/10 shrink-0">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              onBack();
            }}
            className="w-6 h-6 rounded-full orbit-pill-badge-3d flex items-center justify-center hover:brightness-110 transition-all cursor-pointer shrink-0"
            style={{ color: "var(--island-text)" }}
            title="Back to Home"
            aria-label="Back to Home"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <span
            className="text-[12px] font-bold tracking-tight"
            style={{ color: "var(--island-text)" }}
          >
            Shelf
          </span>
        </div>

        {/* Integrated Segmented Filter Bar in Header with Smooth Sliding Pill */}
        {(() => {
          const activeTabIndex = Math.max(0, tabs.findIndex((t) => t.id === activeTab));
          return (
            <div
              className="flex-1 mx-1.5 max-w-[216px] orbit-well-3d rounded-full p-0.5 grid grid-cols-4 relative items-center"
              role="tablist"
              aria-label="Filter shelf items"
            >
              <div
                aria-hidden="true"
                className="absolute top-0.5 bottom-0.5 left-0.5 rounded-full shadow-sm pointer-events-none"
                style={{
                  width: "calc((100% - 4px) / 4)",
                  transform: `translate3d(${activeTabIndex * 100}%, 0, 0)`,
                  backgroundColor: "var(--theme-accent, #10b981)",
                  transition: "transform 280ms cubic-bezier(0.22, 1.18, 0.36, 1)",
                }}
              />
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
                    title={`${tab.label} (${counts[tab.id]})`}
                    className={`relative z-10 h-6 rounded-full flex items-center justify-center gap-1 text-[10px] font-bold transition-colors duration-200 cursor-pointer ${
                      isActive
                        ? "orbit-keep-white text-white"
                        : "opacity-70 hover:opacity-100"
                    }`}
                    style={{
                      color: isActive ? "#ffffff" : "var(--island-muted)",
                    }}
                  >
                    {tab.icon}
                    {isActive && (
                      <span className="tabular-nums leading-none text-[9.5px] font-extrabold">
                        {counts[tab.id]}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })()}

        {/* Right Quick Action Icons: + (Add) and ... (More) */}
        <div className="flex items-center gap-1 shrink-0 relative">
          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              setShowMoreMenu(false);
              setShowAddMenu((prev) => !prev);
            }}
            className="w-6 h-6 rounded-full orbit-pill-badge-3d flex items-center justify-center hover:brightness-110 transition-all cursor-pointer disabled:opacity-50"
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
            className="w-6 h-6 rounded-full orbit-pill-badge-3d flex items-center justify-center hover:brightness-110 transition-all cursor-pointer"
            style={{ color: "var(--island-text)" }}
            title="Shelf options"
            aria-label="Shelf options"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          {/* Compact + Add Popover */}
          {showAddMenu && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-7 z-40 w-36 rounded-xl orbit-card-3d bg-slate-950/95 border border-white/15 p-1 shadow-xl space-y-0.5"
            >
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleAddFile}
                className="w-full px-2.5 py-1.5 rounded-lg text-left text-[10.5px] font-semibold text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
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
                className="w-full px-2.5 py-1.5 rounded-lg text-left text-[10.5px] font-semibold text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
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
              className="absolute right-0 top-7 z-40 w-44 rounded-xl orbit-card-3d bg-slate-950/95 border border-white/15 p-1 shadow-xl space-y-0.5"
            >
              <button
                type="button"
                onClick={handleToggleStorageMode}
                className="w-full px-2.5 py-1.5 rounded-lg text-left text-[10px] font-semibold text-white hover:bg-white/10 flex items-center justify-between cursor-pointer"
              >
                <span>Mode</span>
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
                  className="w-full px-2.5 py-1.5 rounded-lg text-left text-[10px] font-semibold text-rose-300 hover:bg-rose-500/20 flex items-center gap-2 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear Shelf</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Inline Status Banners */}
      {actionError && (
        <div className="text-[9.5px] text-rose-300 bg-rose-950/60 border border-rose-800/40 rounded-lg px-2.5 py-1 truncate mt-1 shrink-0">
          {actionError}
        </div>
      )}
      {actionNotice && (
        <div className="text-[9.5px] text-cyan-100 bg-cyan-950/55 border border-cyan-700/40 rounded-lg px-2.5 py-1 truncate mt-1 shrink-0">
          {actionNotice}
        </div>
      )}

      {/* Text / Link Editor */}
      {showSnippetEditor && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 mt-1.5 rounded-xl border border-white/15 bg-black/25 p-2 space-y-1.5"
        >
          <textarea
            value={snippetText}
            onChange={(event) => setSnippetText(event.target.value)}
            placeholder="Paste text or https:// link to save…"
            maxLength={50000}
            aria-label="Text or URL to save to Shelf"
            className="w-full h-12 resize-none rounded-lg border border-white/10 bg-black/25 px-2.5 py-1.5 text-[10.5px] text-white outline-none placeholder:text-white/35 focus:border-cyan-400/50"
          />
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[9.5px] text-white/75 cursor-pointer">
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
                className="rounded-md px-2.5 py-1 text-[9.5px] font-semibold text-white/65 hover:bg-white/10 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveSnippet}
                disabled={!snippetText.trim()}
                className="rounded-md px-2.5 py-1 text-[9.5px] font-bold text-white disabled:opacity-40 cursor-pointer"
                style={{ backgroundColor: "var(--theme-accent, #10b981)" }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Spacious Scrollable Items Area */}
      <div className="flex-1 overflow-y-auto space-y-1.5 pt-1.5 pr-0.5 min-h-0">
        {isEmpty ? (
          <div className="flex flex-col items-center justify-center h-full text-center py-3">
            <span
              className="text-[11.5px] font-semibold"
              style={{ color: "var(--island-muted)" }}
            >
              {emptyLabel}
            </span>
            <span className="text-[9.5px] opacity-55 mt-0.5" style={{ color: "var(--island-muted)" }}>
              Drop files onto ORBIT or click + to add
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
                  className="orbit-card-3d rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
                        isUrl
                          ? "bg-sky-500/20 text-sky-300 border border-sky-400/30"
                          : "bg-emerald-500/20 text-emerald-300 border border-emerald-400/30"
                      }`}
                    >
                      {isUrl ? <Link2 className="w-3 h-3" /> : <FileText className="w-3 h-3" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[10.5px] font-medium truncate"
                        style={{ color: "var(--island-text)" }}
                        title={snippet.text}
                      >
                        {snippet.text}
                      </div>
                      <div
                        className="text-[8.5px] uppercase tracking-wider"
                        style={{ color: "var(--island-muted)" }}
                      >
                        {isUrl ? "Link" : "Text"} · {snippet.keepAfterRestart ? "Kept" : "Session"}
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
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        isCopied
                          ? "text-emerald-300 bg-emerald-500/20"
                          : "text-white/65 hover:text-white hover:bg-white/10"
                      }`}
                    >
                      {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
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
                        className="p-1 rounded-md text-sky-300 hover:bg-white/10 cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      title="Remove"
                      onClick={(e) => {
                        e.stopPropagation();
                        storeSnippets(snippets.filter((item) => item.id !== snippet.id));
                      }}
                      className="p-1 rounded-md text-white/45 hover:bg-rose-500/20 hover:text-rose-300 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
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
                  title={isMissing ? "File missing" : "Hold & drag out to any app"}
                  className={`orbit-card-3d rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                    isMissing ? "border-rose-500/35 opacity-80" : "cursor-grab active:cursor-grabbing"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      className={`text-[8px] font-mono font-bold px-1.5 py-0.5 rounded-md uppercase shrink-0 ${
                        isMissing
                          ? "bg-rose-500/20 text-rose-300 border border-rose-500/30"
                          : "bg-blue-500/20 text-blue-300 border border-blue-400/30"
                      }`}
                    >
                      {ext}
                    </span>
                    <div className="min-w-0 flex-1 leading-tight">
                      <div className="flex items-center gap-1 min-w-0">
                        <span
                          className={`text-[10.5px] font-semibold truncate ${
                            isMissing ? "text-rose-200 line-through" : ""
                          }`}
                          style={isMissing ? undefined : { color: "var(--island-text)" }}
                          title={item.filePath}
                        >
                          {item.displayName}
                        </span>
                        {isMissing && (
                          <span className="text-[7.5px] px-1 rounded bg-rose-500/25 text-rose-300 font-bold uppercase shrink-0">
                            Missing
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[8.5px] font-mono"
                        style={{ color: "var(--island-muted)" }}
                      >
                        {formatFileSize(item.fileSize)}
                        {!isMissing && item.isManagedCopy ? " · Copy" : ""}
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
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        isCopied
                          ? "text-emerald-300 bg-emerald-500/20"
                          : "text-white/65 hover:text-white hover:bg-white/10"
                      }`}
                      title={isCopied ? "Copied path!" : `Copy path: ${item.filePath}`}
                    >
                      {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    </button>
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSendToApp(item.filePath, item.displayName);
                      }}
                      className="p-1 rounded-md text-cyan-200/75 hover:text-cyan-100 hover:bg-cyan-500/15 transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      title={isMissing ? "File missing" : "Send to app"}
                    >
                      <Send className="w-3 h-3" />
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
                        className="max-w-[54px] rounded border border-cyan-500/20 bg-slate-950/80 px-1 py-0.5 text-[8px] text-cyan-100"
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
                      className="p-1 rounded-md text-white/65 hover:text-white hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      title={isMissing ? "File missing" : "Open file"}
                    >
                      <ExternalLink className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleReveal(item.id);
                      }}
                      className="p-1 rounded-md text-white/65 hover:text-white hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      title={isMissing ? "File missing" : "Reveal in File Explorer"}
                    >
                      <FolderOpen className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemove(item.id);
                      }}
                      className="p-1 rounded-md text-white/45 hover:text-rose-300 hover:bg-rose-500/20 transition-colors cursor-pointer"
                      title="Remove from Shelf (never deletes original file)"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
};
