export const timingAssistanceKey = "lyssna.ttml-timing-assistance";

export const timingAssistanceModes = {
  off: "Off",
  spectrum: "Spectrogram assistant",
  beat: "Snap to nearest beatline",
} as const;

export type TimingAssistance = {
  mode: keyof typeof timingAssistanceModes;
  softness: number;
  accuracy: number;
};

export const defaultTimingAssistance: TimingAssistance = {
  mode: "off",
  softness: 35,
  accuracy: 60,
};

export function readTimingAssistance(stored: string | null): TimingAssistance {
  try {
    const saved = JSON.parse(stored ?? "null");
    const percent = (value: unknown, fallback: number) =>
      typeof value === "number" && Number.isFinite(value)
        ? Math.min(100, Math.max(0, Math.round(value)))
        : fallback;
    return {
      mode:
        saved?.mode === "spectrum" || saved?.mode === "beat"
          ? saved.mode
          : "off",
      softness: percent(saved?.softness, defaultTimingAssistance.softness),
      accuracy: percent(saved?.accuracy, defaultTimingAssistance.accuracy),
    };
  } catch {
    return defaultTimingAssistance;
  }
}
