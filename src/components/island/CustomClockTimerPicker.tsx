import React, { useRef, useState } from "react";
import { ArrowLeft, Play } from "lucide-react";

interface CustomClockTimerPickerProps {
  timerLabel: string;
  onChangeTimerLabel?: (label: string) => void;
  accentColor: string;
  onStart: (totalSecs: number, label: string) => void;
  onCancel: () => void;
}

const DIAL_SIZE = 136;
const DIAL_CENTER = DIAL_SIZE / 2;
const HAND_RADIUS = 46;
const LABEL_RADIUS = 49;

export const CustomClockTimerPicker: React.FC<CustomClockTimerPickerProps> = ({
  timerLabel,
  onChangeTimerLabel,
  accentColor,
  onStart,
  onCancel,
}) => {
  const [step, setStep] = useState<"hours" | "minutes">("hours");
  const [hours, setHours] = useState(0);
  const [minutes, setMinutes] = useState(25);
  const dialRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);

  const computeValueFromPointer = (clientX: number, clientY: number, currentStep: "hours" | "minutes") => {
    const svg = dialRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;
    // Angle in degrees clockwise from 12 o'clock (-90deg)
    const angleRad = Math.atan2(dy, dx);
    let deg = (angleRad * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;

    if (currentStep === "hours") {
      const hr = Math.round(deg / 30) % 12;
      setHours(hr);
    } else {
      const min = Math.round(deg / 6) % 60;
      setMinutes(min);
    }
  };

  const activeAngleDeg = step === "hours" ? hours * 30 : minutes * 6;
  const activeAngleRad = ((activeAngleDeg - 90) * Math.PI) / 180;
  const knobX = DIAL_CENTER + HAND_RADIUS * Math.cos(activeAngleRad);
  const knobY = DIAL_CENTER + HAND_RADIUS * Math.sin(activeAngleRad);

  const totalSecs = hours * 3600 + minutes * 60;
  const labels = ["Focus", "Break", "Workout"];

  const dialValues =
    step === "hours"
      ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      : [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      className="flex items-center justify-between h-full w-full px-1 py-0.5 gap-3 select-none"
    >
      {/* Left: Round Interactive Analog Clock Dial */}
      <div className="relative flex items-center justify-center shrink-0">
        <svg
          ref={dialRef}
          width={DIAL_SIZE}
          height={DIAL_SIZE}
          viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
          onPointerDown={(e) => {
            e.stopPropagation();
            draggingRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            computeValueFromPointer(e.clientX, e.clientY, step);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            e.stopPropagation();
            computeValueFromPointer(e.clientX, e.clientY, step);
          }}
          onPointerUp={(e) => {
            if (!draggingRef.current) return;
            e.stopPropagation();
            draggingRef.current = false;
            computeValueFromPointer(e.clientX, e.clientY, step);
            if (step === "hours") {
              setStep("minutes");
            }
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
          className="cursor-pointer touch-none drop-shadow-[0_4px_14px_rgba(0,0,0,0.45)]"
          aria-label={step === "hours" ? "Select timer hours on round clock" : "Select timer minutes on round clock"}
        >
          {/* Outer Glass Ring */}
          <circle
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={DIAL_CENTER - 3}
            fill="rgba(15, 23, 42, 0.45)"
            stroke="rgba(255, 255, 255, 0.2)"
            strokeWidth="1.25"
          />

          {/* Subtle minute tick dots when picking minutes */}
          {step === "minutes" &&
            Array.from({ length: 60 }, (_, i) => {
              if (i % 5 === 0) return null;
              const rad = ((i * 6 - 90) * Math.PI) / 180;
              const x = DIAL_CENTER + (LABEL_RADIUS + 11) * Math.cos(rad);
              const y = DIAL_CENTER + (LABEL_RADIUS + 11) * Math.sin(rad);
              return (
                <circle
                  key={i}
                  cx={x}
                  cy={y}
                  r={i === minutes ? 1.8 : 0.7}
                  fill={i === minutes ? accentColor : "rgba(255,255,255,0.22)"}
                />
              );
            })}

          {/* Clock Hand */}
          <line
            x1={DIAL_CENTER}
            y1={DIAL_CENTER}
            x2={knobX}
            y2={knobY}
            stroke={accentColor}
            strokeWidth="2.4"
            strokeLinecap="round"
            style={{ filter: `drop-shadow(0 0 6px ${accentColor})` }}
          />
          <circle cx={DIAL_CENTER} cy={DIAL_CENTER} r="3.5" fill={accentColor} />

          {/* Active Knob */}
          <circle
            cx={knobX}
            cy={knobY}
            r="12"
            fill={accentColor}
            fillOpacity={0.28}
            stroke={accentColor}
            strokeWidth="1.5"
          />

          {/* Radial Labels (0-11 Hours or 00-55 Minutes) */}
          {dialValues.map((val, idx) => {
            const rad = ((idx * 30 - 90) * Math.PI) / 180;
            const x = DIAL_CENTER + LABEL_RADIUS * Math.cos(rad);
            const y = DIAL_CENTER + LABEL_RADIUS * Math.sin(rad);
            const isSelected = step === "hours" ? val === hours : val === minutes;
            const labelText = step === "hours" ? String(val) : String(val).padStart(2, "0");
            return (
              <text
                key={val}
                x={x}
                y={y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={step === "hours" ? "11" : "10"}
                fontWeight={isSelected ? "800" : "600"}
                fill={isSelected ? "#ffffff" : "rgba(241, 245, 249, 0.85)"}
                style={{ pointerEvents: "none", fontVariantNumeric: "tabular-nums" }}
              >
                {labelText}
              </text>
            );
          })}
        </svg>
      </div>

      {/* Right: Readout + Step Selector + Start Controls */}
      <div className="flex flex-col justify-between flex-1 h-full py-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCancel();
            }}
            className="px-2.5 py-1 rounded-xl text-[11px] font-semibold orbit-pill-badge-3d hover:!bg-sky-500/25 hover:!text-white transition-all cursor-pointer flex items-center space-x-1"
            style={{ color: "var(--island-text)" }}
          >
            <ArrowLeft className="w-3 h-3" strokeWidth={2.2} />
            <span>Back</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const nextIdx = (labels.indexOf(timerLabel) + 1) % labels.length;
              onChangeTimerLabel?.(labels[nextIdx]);
            }}
            className="px-2.5 py-1 rounded-full text-[10.5px] font-extrabold uppercase tracking-wider orbit-pill-badge-3d hover:bg-white/15 transition-colors cursor-pointer"
            style={{ color: accentColor }}
            title="Cycle timer category"
          >
            {timerLabel}
          </button>
        </div>

        {/* Clickable HH : MM Digital Readout */}
        <div className="flex flex-col items-center my-auto">
          <span
            className="text-[10.5px] font-bold uppercase tracking-wider mb-1"
            style={{ color: "var(--island-muted)" }}
          >
            {step === "hours" ? "Step 1 · Pick Hours" : "Step 2 · Pick Minutes"}
          </span>
          <div className="flex items-center space-x-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setStep("hours");
              }}
              className={`px-3 py-1 rounded-xl font-black text-[24px] leading-none tabular-nums border transition-all cursor-pointer ${
                step === "hours"
                  ? "bg-sky-500/25 border-sky-400/75 text-white shadow-[0_0_12px_rgba(56,189,248,0.3)]"
                  : "orbit-card-3d border-white/15 opacity-75 hover:opacity-100"
              }`}
              style={step === "hours" ? undefined : { color: "var(--island-text)" }}
              title="Set hours"
            >
              {String(hours).padStart(2, "0")}
              <span className="text-[10px] font-bold ml-0.5 opacity-80">h</span>
            </button>
            <span className="text-[20px] font-black" style={{ color: "var(--island-muted)" }}>
              :
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setStep("minutes");
              }}
              className={`px-3 py-1 rounded-xl font-black text-[24px] leading-none tabular-nums border transition-all cursor-pointer ${
                step === "minutes"
                  ? "bg-sky-500/25 border-sky-400/75 text-white shadow-[0_0_12px_rgba(56,189,248,0.3)]"
                  : "orbit-card-3d border-white/15 opacity-75 hover:opacity-100"
              }`}
              style={step === "minutes" ? undefined : { color: "var(--island-text)" }}
              title="Set minutes"
            >
              {String(minutes).padStart(2, "0")}
              <span className="text-[10px] font-bold ml-0.5 opacity-80">m</span>
            </button>
          </div>
        </div>

        {/* Bottom Actions */}
        <div className="flex items-center justify-end space-x-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCancel();
            }}
            className="px-3 py-1.5 rounded-xl text-[11px] font-semibold orbit-pill-badge-3d hover:!bg-rose-500/35 hover:!border-rose-400/75 hover:!text-rose-100 transition-all cursor-pointer"
            style={{ color: "var(--island-text)" }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={totalSecs <= 0}
            onClick={(e) => {
              e.stopPropagation();
              if (totalSecs > 0) {
                onStart(totalSecs, timerLabel);
              }
            }}
            className="px-3.5 py-1.5 rounded-xl text-[11.5px] font-bold flex items-center space-x-1 border backdrop-blur-md transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed hover:!bg-sky-500/45 hover:!border-sky-300/85 hover:!text-white hover:shadow-[0_0_16px_rgba(56,189,248,0.55)]"
            style={{
              color: "var(--island-text)",
              backgroundColor: "color-mix(in srgb, var(--theme-accent) 26%, rgba(15, 23, 42, 0.55))",
              borderColor: "color-mix(in srgb, var(--theme-accent) 72%, transparent)",
            }}
          >
            <Play className="w-3 h-3" fill="currentColor" />
            <span>Start Timer</span>
          </button>
        </div>
      </div>
    </div>
  );
};
