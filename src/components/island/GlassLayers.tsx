import React, { useEffect, useId, useMemo, useRef } from "react";

export type GlassMode = "glass" | "frosted" | "smoked";
export type GlassTone = "dark" | "light";

/** Size (in CSS px) of the native window the live desktop capture was taken from. */
export const CAPTURE_WINDOW_WIDTH = 860;
export const CAPTURE_WINDOW_HEIGHT = 190;

// Dynamic SVG filter padding around the shell size (avoids oversized 940x380 GPU filter surfaces in compact mode).
const REGION_PAD = 24;

// Width of the rim band (px) where the lens bends the backdrop.
const LENS_EDGE = 15;
const LENS_STEPS = [0, 0.18, 0.38, 0.62, 1];

interface LensProfile {
  /** Peak refraction at the rim, in px. */
  scale: number;
  blur: number;
  saturate: number;
  brightness: number;
}

const LENS: Record<GlassMode, LensProfile> = {
  // Optical liquid glass profile tuned for crisp edge refraction (~0.69), ultra-low blur (~0.25), zero center distortion.
  glass: { scale: 11, blur: 0.75, saturate: 1.12, brightness: 1.02 },
  // Blurred: strong privacy frost that visibly softens the desktop behind the island.
  frosted: { scale: 4, blur: 10, saturate: 1.16, brightness: 1.03 },
  // Realistic / Tint: moderate softness with rich theme-colored crystal tint.
  smoked: { scale: 7, blur: 3.5, saturate: 1.28, brightness: 1.01 },
};

const profile = (t: number) => Math.pow(1 - t, 2.2);

/**
 * Builds one channel of the displacement map as an SVG gradient. Neutral (128) in the
 * middle of the shell, ramping towards the rim so only the edge of the glass bends light,
 * exactly like the bevel of a thick lens.
 */
const buildChannelStops = (
  regionLen: number,
  shellLen: number,
  channel: "r" | "g",
): string => {
  const a = REGION_PAD; // shell start inside the region
  const b = REGION_PAD + shellLen; // shell end
  const edge = Math.min(LENS_EDGE, shellLen / 2 - 1);
  const D = 127;
  const color = (v: number) => {
    const c = Math.max(0, Math.min(255, Math.round(v)));
    return channel === "r" ? `rgb(${c},0,0)` : `rgb(0,${c},0)`;
  };
  const stops: Array<[number, number]> = [[0, 128 - D]];
  for (const t of LENS_STEPS) {
    stops.push([a + edge * t, 128 - D * profile(t)]);
  }
  for (const t of [...LENS_STEPS].reverse()) {
    stops.push([b - edge * t, 128 + D * profile(t)]);
  }
  stops.push([regionLen, 128 + D]);
  return stops
    .map(
      ([pos, v]) =>
        `<stop offset="${Math.max(0, Math.min(1, pos / regionLen)).toFixed(4)}" stop-color="${color(v)}"/>`,
    )
    .join("");
};

const buildLensMap = (
  shellLen: number,
  axis: "x" | "y",
  regionW: number,
  regionH: number,
): string => {
  const regionLen = axis === "x" ? regionW : regionH;
  const stops = buildChannelStops(regionLen, shellLen, axis === "x" ? "r" : "g");
  const [x2, y2] = axis === "x" ? ["1", "0"] : ["0", "1"];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${regionW}" height="${regionH}" viewBox="0 0 ${regionW} ${regionH}">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops}</linearGradient></defs>` +
    `<rect width="${regionW}" height="${regionH}" fill="url(#g)"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
};

interface GlassLayersProps {
  mode: GlassMode;
  tone: GlassTone;
  /** Current rendered size of the island shell, in px. */
  width: number;
  height: number;
  /** Live capture of the desktop behind the island window (null until first sample). */
  backdropUrl: string | null;
  /** Position of the shell inside the 860x188 native window the capture was taken of. */
  offsetX: number;
  offsetY: number;
  /**
   * When the host surface is an ordinary opaque window (Settings preview), the browser can
   * blur what is behind it natively - no capture needed.
   */
  nativeBackdrop?: boolean;
  /** Toggle visibility smoothly without unmounting the SVG filter stack. */
  visible?: boolean;
}

/**
 * The full liquid-glass stack for the island shell, bottom to top:
 *  1. backdrop  - live, lens-refracted, blurred capture of the desktop behind the island
 *  2. scrim     - density + tint, tone aware so ink always has contrast
 *  3. sheen     - top light falloff and lower caustic for volume
 *  4. rim       - thin directional specular edge
 */
export const GlassLayers: React.FC<GlassLayersProps> = React.memo(({
  mode,
  tone,
  width,
  height,
  backdropUrl,
  offsetX,
  offsetY,
  nativeBackdrop = false,
  visible = true,
}) => {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "_");
  const filterId = `orbit-lens-${rawId}`;
  const lens = LENS[mode];

  // Quantize into 16px buckets so smooth expand/collapse animations never churn <feImage> SVG data URLs per frame.
  const qWidth = Math.max(48, Math.round(width / 16) * 16);
  const qHeight = Math.max(32, Math.round(height / 16) * 16);
  const regionW = qWidth + REGION_PAD * 2;
  const regionH = qHeight + REGION_PAD * 2;

  const mapX = useMemo(
    () => buildLensMap(qWidth, "x", regionW, regionH),
    [qWidth, regionW, regionH]
  );
  const mapY = useMemo(
    () => buildLensMap(qHeight, "y", regionW, regionH),
    [qHeight, regionW, regionH]
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasLiveBackdrop = !nativeBackdrop && !!backdropUrl;

  useEffect(() => {
    if (!hasLiveBackdrop || !backdropUrl) return;
    let active = true;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (!active) return;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
      img.onload = null;
      img.onerror = null;
      img.src = "";
    };
    img.onerror = () => {
      img.onload = null;
      img.onerror = null;
      img.src = "";
    };
    img.src = backdropUrl;
    return () => {
      active = false;
      img.onload = null;
      img.onerror = null;
      img.src = "";
    };
  }, [backdropUrl, hasLiveBackdrop]);

  return (
    <div
      className="pointer-events-none absolute inset-0 rounded-[inherit]"
      aria-hidden="true"
      style={{
        opacity: visible ? 1 : 0,
        transition: "opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
    >
      {hasLiveBackdrop && (
        <>
          <svg
            aria-hidden="true"
            focusable="false"
            style={{ position: "absolute", width: 0, height: 0, overflow: "hidden", pointerEvents: "none" }}
          >
            <filter
              id={filterId}
              filterUnits="userSpaceOnUse"
              x={-REGION_PAD}
              y={-REGION_PAD}
              width={regionW}
              height={regionH}
              colorInterpolationFilters="sRGB"
            >
              <feImage
                href={mapX}
                x={-REGION_PAD}
                y={-REGION_PAD}
                width={regionW}
                height={regionH}
                preserveAspectRatio="none"
                result="lensX"
              />
              <feImage
                href={mapY}
                x={-REGION_PAD}
                y={-REGION_PAD}
                width={regionW}
                height={regionH}
                preserveAspectRatio="none"
                result="lensY"
              />
              <feComposite
                in="lensX"
                in2="lensY"
                operator="arithmetic"
                k1={0}
                k2={1}
                k3={1}
                k4={0}
                result="lensMap"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="lensMap"
                scale={lens.scale}
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
          </svg>

          <div
            className="orbit-glass-backdrop"
            aria-hidden="true"
            style={{
              filter: `url(#${filterId}) blur(${lens.blur}px) saturate(${lens.saturate}) brightness(${lens.brightness})`,
            }}
          >
            {/* Single reusable GPU canvas texture updated in-place instead of retaining decoded base64 <img> bitmaps */}
            <canvas
              ref={canvasRef}
              width={516}
              height={113}
              style={{
                position: "absolute",
                left: -offsetX,
                top: -offsetY,
                width: CAPTURE_WINDOW_WIDTH,
                height: Math.max(CAPTURE_WINDOW_HEIGHT, height + offsetY + 12),
                maxWidth: "none",
              }}
            />
          </div>
        </>
      )}

      {nativeBackdrop && (
        <div
          className="orbit-glass-native"
          aria-hidden="true"
          style={{
            backdropFilter: `blur(${mode === "glass" ? 1 : mode === "smoked" ? 6 : 16}px) saturate(${lens.saturate})`,
            WebkitBackdropFilter: `blur(${mode === "glass" ? 1 : mode === "smoked" ? 6 : 16}px) saturate(${lens.saturate})`,
          }}
        />
      )}

      <div className="orbit-glass-scrim" aria-hidden="true" data-tone={tone} />
      <div className="orbit-glass-sheen" aria-hidden="true" />
      <div className="orbit-glass-rim" aria-hidden="true" />
    </div>
  );
});

GlassLayers.displayName = "GlassLayers";

/**
 * Picks light/dark ink from the measured luminance of the desktop behind the island.
 * Hysteresis keeps the ink from flickering when the backdrop hovers around mid-grey.
 */
export const nextGlassTone = (previous: GlassTone, luminance: number): GlassTone => {
  if (previous === "dark") {
    return luminance > 0.6 ? "light" : "dark";
  }
  return luminance < 0.47 ? "dark" : "light";
};
