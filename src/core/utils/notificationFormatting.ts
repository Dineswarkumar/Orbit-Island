import { NotificationItem } from "../types/notifications";

const OTP_KEYWORD_PATTERN =
  /(?:otp|one[- ]time(?:\s+(?:passcode|password|code|pin))?|verification\s*(?:code|pin)?|verify(?:\s+code)?|security\s*code|passcode|login\s*code|sign[- ]?in\s*code|auth(?:entication)?\s*code|2fa|pin|token|code)\s*(?:is|:|-|#)?\s*([0-9]{4,8}|[0-9]{3}[-\s][0-9]{3})\b/i;

const OTP_SUFFIX_PATTERN =
  /\b([0-9]{4,8}|[0-9]{3}[-\s][0-9]{3})\b(?=\s+(?:is\s+your|is\s+the)\s+(?:otp|verification|security|login|sign[- ]?in|one[- ]time|2fa|auth)?\s*(?:code|passcode|pin|otp|token))/i;

const STANDALONE_SIX_DIGIT_PATTERN = /\b([0-9]{6})\b/g;
const URL_PATTERN = /https?:\/\/[^\s<>()]+/gi;

function sanitizeForOtpSearch(raw: string): string {
  return raw
    .replace(URL_PATTERN, " ")
    .replace(/[₹$€£¥]\s*[0-9][0-9,.]*/g, " ")
    .replace(/\+[0-9][0-9\s-]{6,}[0-9]/g, " ");
}

/**
 * Extracts a likely one-time verification code (4-8 digits) from notification text,
 * ignoring URLs, phone numbers, currency values, and calendar years.
 */
export function extractOtpCode(title: string, body: string): string | null {
  const combined = sanitizeForOtpSearch(`${title} ${body}`.trim());
  if (!combined) return null;

  const keywordMatch = combined.match(OTP_KEYWORD_PATTERN) ?? combined.match(OTP_SUFFIX_PATTERN);
  if (keywordMatch?.[1]) {
    return keywordMatch[1].replace(/[-\s]+/g, "");
  }

  for (const match of combined.matchAll(STANDALONE_SIX_DIGIT_PATTERN)) {
    const candidate = match[1];
    if (!/^(19|20)\d{4}$/.test(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Extracts unique clickable HTTP/HTTPS links with clean domain labels from notification text.
 */
export function extractLinks(text: string): Array<{ url: string; label: string }> {
  if (!text) return [];
  const matches = text.match(URL_PATTERN) ?? [];
  const seen = new Set<string>();
  const links: Array<{ url: string; label: string }> = [];

  for (const raw of matches) {
    const url = raw.replace(/[.,;:!?)\]}>"']+$/, "");
    if (!url || seen.has(url)) continue;
    seen.add(url);
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/^www\./i, "") || url;
      links.push({ url, label: host });
    } catch {
      links.push({ url, label: url });
    }
  }

  return links;
}

const FALLBACK_HEADING_DARK = [
  "#60a5fa",
  "#4ade80",
  "#38bdf8",
  "#c084fc",
  "#f472b6",
  "#fb923c",
  "#34d399",
  "#a78bfa",
];

const FALLBACK_HEADING_LIGHT = [
  "#1d4ed8",
  "#15803d",
  "#0369a1",
  "#7e22ce",
  "#be185d",
  "#c2410c",
  "#047857",
  "#6d28d9",
];

/**
 * Maps a notification's service/app identity to a readable accent color matching its app icon,
 * used strictly on headings so message bodies keep crisp neutral legibility.
 */
export function getAppHeadingColor(
  notification: Pick<NotificationItem, "webService" | "appId" | "appName">,
  isLightSurface: boolean,
): string {
  const service = (notification.webService ?? "").trim().toLowerCase();
  const id = (notification.appId ?? "").trim().toLowerCase();
  const name = (notification.appName ?? "").trim().toLowerCase();
  const combined = `${service} ${id} ${name}`;

  const pick = (darkHex: string, lightHex: string) => (isLightSurface ? lightHex : darkHex);

  if (service === "whatsapp" || combined.includes("whatsapp")) {
    return pick("#4ade80", "#15803d");
  }
  if (service === "chatgpt" || combined.includes("chatgpt") || combined.includes("openai")) {
    return pick("#34d399", "#047857");
  }
  if (service === "telegram" || combined.includes("telegram")) {
    return pick("#38bdf8", "#0369a1");
  }
  if (service === "discord" || combined.includes("discord")) {
    return pick("#818cf8", "#4338ca");
  }
  if (combined.includes("proton")) {
    return pick("#a78bfa", "#6d28d9");
  }
  if (
    service === "outlook" ||
    service === "teams" ||
    combined.includes("outlook") ||
    combined.includes("teams") ||
    combined.includes("windows security") ||
    combined.includes("defender") ||
    combined.includes("msedge") ||
    combined.includes("edge")
  ) {
    return pick("#60a5fa", "#1d4ed8");
  }
  if (
    service === "gmail" ||
    service === "youtube" ||
    service === "youtube_music" ||
    combined.includes("gmail") ||
    combined.includes("youtube")
  ) {
    return pick("#f87171", "#b91c1c");
  }
  if (service === "slack" || combined.includes("slack")) {
    return pick("#e879f9", "#a21caf");
  }
  if (service === "spotify" || combined.includes("spotify")) {
    return pick("#4ade80", "#15803d");
  }
  if (service === "instagram" || combined.includes("instagram")) {
    return pick("#f472b6", "#be185d");
  }
  if (service === "claude" || combined.includes("claude") || combined.includes("anthropic")) {
    return pick("#fb923c", "#c2410c");
  }
  if (service === "gemini" || combined.includes("gemini")) {
    return pick("#c084fc", "#7e22ce");
  }
  if (
    service === "reddit" ||
    combined.includes("reddit") ||
    combined.includes("brave") ||
    combined.includes("firefox")
  ) {
    return pick("#fb923c", "#c2410c");
  }
  if (combined.includes("chrome")) {
    return pick("#60a5fa", "#1d4ed8");
  }

  let hash = 0;
  const label = notification.appName || notification.appId || "orbit";
  for (let i = 0; i < label.length; i += 1) {
    hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  }
  const palette = isLightSurface ? FALLBACK_HEADING_LIGHT : FALLBACK_HEADING_DARK;
  return palette[hash % palette.length];
}
