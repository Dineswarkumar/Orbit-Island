import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { StartupCapsule } from "./components/island/StartupCapsule";
import "./styles/globals.css";

const IslandApp = React.lazy(() =>
  import("./components/IslandApp").then((module) => ({ default: module.IslandApp }))
);
const SettingsApp = React.lazy(() =>
  import("./components/SettingsApp").then((module) => ({ default: module.SettingsApp }))
);

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode; isSettings: boolean },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode; isSettings: boolean }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          className={`h-full w-full flex flex-col items-center justify-center p-4 text-center ${
            this.props.isSettings
              ? "bg-[#0a0e17] text-slate-100"
              : "bg-slate-950/90 text-white rounded-full"
          }`}
        >
          <p className="text-xs font-bold text-rose-400">
            ORBIT encountered a UI error
          </p>
          <p className="text-[11px] text-slate-400 mt-1 max-w-md break-words">
            {this.state.error.message}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-3 px-3 py-1 rounded-lg bg-cyan-500 text-slate-950 text-xs font-bold cursor-pointer"
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const detectIsSettingsWindow = (): boolean => {
  if (typeof window !== "undefined" && window.location.search.includes("window=settings")) {
    return true;
  }
  try {
    return getCurrentWebviewWindow().label === "settings";
  } catch {
    return false;
  }
};

const Root: React.FC = () => {
  const isSettings = detectIsSettingsWindow();

  return (
    <RootErrorBoundary isSettings={isSettings}>
      <Suspense
        fallback={
          isSettings ? (
            <div
              className="h-full w-full bg-[#0a0e17] text-slate-200 flex flex-col items-center justify-center gap-3 select-none"
              aria-label="Loading ORBIT Settings"
            >
              <div className="w-7 h-7 rounded-full border-2 border-cyan-400/25 border-t-cyan-400 animate-spin" />
              <span className="text-xs font-medium tracking-wide text-slate-400">
                Loading ORBIT Settings...
              </span>
            </div>
          ) : (
            <StartupCapsule />
          )
        }
      >
        {isSettings ? <SettingsApp /> : <IslandApp />}
      </Suspense>
    </RootErrorBoundary>
  );
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);
