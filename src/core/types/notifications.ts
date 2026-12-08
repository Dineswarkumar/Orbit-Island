export interface NotificationAction {
  id: string;
  label: string;
  isSupported: boolean;
}

export interface NotificationMessageEntry {
  id: number;
  title: string;
  body: string;
  timestampMs: number;
  isCritical: boolean;
}

export interface NotificationItem {
  id: number;
  appName: string;
  appId: string;
  title: string;
  body: string;
  timestampMs: number;
  isCritical: boolean;
  count: number;
  actions: NotificationAction[];
  appIcon?: string | null;
  iconKey?: string | null;
  underlyingIds?: number[];
  messages?: NotificationMessageEntry[];
  sourceKind?: "native" | "web";
  originHost?: string | null;
  webService?: string | null;
}

export type ActivationTier = "titleMatch" | "uiAutomation" | "deepLink";

export type ActivationOutcome =
  | { kind: "chatOpened"; tier: ActivationTier }
  | { kind: "tabFocused" }
  | { kind: "appFocused" }
  | { kind: "launched" }
  | { kind: "notFound" };

export function formatActivationOutcome(outcome: ActivationOutcome): string {
  switch (outcome.kind) {
    case "chatOpened":
      return "Opened chat";
    case "tabFocused":
      return "Opened tab";
    case "appFocused":
    case "launched":
      return "Opened app";
    case "notFound":
      return "Couldn't find app";
  }
}

export interface NotificationSnapshot {
  accessStatus: "allowed" | "denied" | "unspecified" | "unsupported";
  activeNotification: NotificationItem | null;
  notifications: NotificationItem[];
  overflowCount: number;
  totalCount: number;
}

export interface PrivacyState {
  cameraActive: boolean;
  cameraApp: string | null;
  microphoneActive: boolean;
  microphoneApp: string | null;
  isReliable: boolean;
}
