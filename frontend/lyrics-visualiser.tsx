import { memo, useEffect, useRef, type RefObject } from "react";
import { rpc } from "./bridge";
import { frameDue } from "./frame-cap";
import { SLIDE_END } from "./layout-transition";
import { shape } from "./level-bars";
import { VISUALISER_BAR_FILL, type VisualiserFrame } from "./visualiser-frame";
import { onWindowShown, windowShown } from "./volume-duck";

type SpectrumListener = (bytes: number[] | null) => void;
const spectrumListeners = new Set<SpectrumListener>();
let spectrumTimer: ReturnType<typeof setTimeout> | undefined;
let stopSpectrumWatch: (() => void) | undefined;

async function pollSpectrum() {
  spectrumTimer = undefined;
  if (!spectrumListeners.size || !windowShown()) return;
  try {
    const bytes = await rpc<number[]>("audio_spectrum");
    const valid = Array.isArray(bytes) ? bytes : null;
    spectrumListeners.forEach((listener) => listener(valid));
  } catch {
    spectrumListeners.forEach((listener) => listener(null));
  }
  if (spectrumListeners.size && windowShown()) {
    spectrumTimer = setTimeout(pollSpectrum, 33);
  }
}

function wakeSpectrum() {
  if (spectrumListeners.size && windowShown() && !spectrumTimer) {
    spectrumTimer = setTimeout(pollSpectrum, 0);
  }
}

export const hasSpectrumListeners = () => spectrumListeners.size > 0;

/** Shared 30 Hz spectrum subscription so visualiser and snowfall share one IPC poll. */
export function listenToSpectrum(listener: SpectrumListener) {
  spectrumListeners.add(listener);
  if (!stopSpectrumWatch) stopSpectrumWatch = onWindowShown(wakeSpectrum);
  wakeSpectrum();
  return () => {
    spectrumListeners.delete(listener);
    if (!spectrumListeners.size) {
      if (spectrumTimer) {
        clearTimeout(spectrumTimer);
        spectrumTimer = undefined;
      }
      stopSpectrumWatch?.();
      stopSpectrumWatch = undefined;
    }
  };
}

/** Frequency bars behind the lyrics, following what this computer plays and
 * tinted by the cover colour. Spectrum data is only computed while this
 * polls. */
export const LyricsVisualiser = memo(function LyricsVisualiser({
  playing,
  opacity,
  motion,
}: {
  playing: boolean;
  opacity: number;
  /** Where Space Gravity reads the bars to bounce words off them. */
  motion?: RefObject<VisualiserFrame | null>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(playing);
  live.current = playing;
  const wakeRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    wakeRef.current?.();
  }, [playing]);
  useEffect(() => {
    let targets = new Float32Array(0);
    let shown = new Float32Array(0);
    let peaks = new Float32Array(0);
    let stopped = false;
    let stopSpectrum: (() => void) | undefined;
    let frame = 0;
    let cssWidth = 0;
    let cssHeight = 0;
    const element = canvas.current;
    const context = element?.getContext("2d") ?? null;
    const visible = () => windowShown() && cssWidth > 0 && cssHeight > 0;

    const onSpectrum: SpectrumListener = (bytes) => {
      if (!bytes) {
        targets.fill(0);
        return;
      }
      if (peaks.length !== bytes.length) {
        peaks = new Float32Array(bytes.length).fill(0.6);
        shown = new Float32Array(bytes.length);
        targets = new Float32Array(bytes.length);
      }
      for (let index = 0; index < bytes.length; index++) {
        const level = live.current ? bytes[index] / 255 : 0;
        peaks[index] = Math.max(level, peaks[index] * 0.997, 0.5);
        targets[index] = shape(level / peaks[index], 0.3);
      }
    };

    const syncSubscription = () => {
      const want = !stopped && live.current && visible();
      if (want) {
        if (!stopSpectrum) stopSpectrum = listenToSpectrum(onSpectrum);
      } else {
        stopSpectrum?.();
        stopSpectrum = undefined;
        if (!live.current) targets.fill(0);
      }
    };

    let colour = "";
    let checked = 0;
    let drawnAt = 0;
    let surface: VisualiserFrame | undefined;
    const draw = (time: number) => {
      frame = 0;
      if (stopped || !visible()) return;
      if (!frameDue(drawnAt, time)) {
        frame = requestAnimationFrame(draw);
        return;
      }
      const el = canvas.current;
      let active = live.current;
      if (el && context && cssWidth > 0 && cssHeight > 0) {
        const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
        const width = Math.round(cssWidth * ratio);
        const height = Math.round(cssHeight * ratio);
        const resized = el.width !== width || el.height !== height;
        if (resized) {
          el.width = width;
          el.height = height;
        }
        if (
          motion &&
          (surface?.canvas !== el || surface.heights.length !== shown.length)
        ) {
          surface = {
            canvas: el,
            heights: new Float32Array(shown.length),
            rise: new Float32Array(shown.length),
          };
          motion.current = surface;
        }
        const seconds =
          drawnAt && !resized
            ? Math.min(0.1, Math.max(0.004, (time - drawnAt) / 1000))
            : 1 / 60;
        drawnAt = time;
        if (!colour || time - checked > 500) {
          colour = getComputedStyle(el).color;
          checked = time;
        }
        if (shown.length) {
          context.clearRect(0, 0, width, height);
          context.fillStyle = colour;
          context.beginPath();
          const slot = width / shown.length;
          const bar = Math.max(1, slot * VISUALISER_BAR_FILL);
          const wide = Math.round(bar);
          const riseAlpha = 1 - 0.5 ** (seconds * 60);
          const fallAlpha = 1 - 0.88 ** (seconds * 60);
          for (let index = 0; index < shown.length; index++) {
            const target = live.current ? (targets[index] ?? 0) : 0;
            const gap = target - shown[index];
            shown[index] += gap * (gap > 0 ? riseAlpha : fallAlpha);
            if (shown[index] > 0.002) active = true;
            else shown[index] = 0;
            const tall = Math.round(shown[index] * height);
            if (surface && height) {
              const fraction = tall / height;
              surface.rise[index] = seconds
                ? (fraction - surface.heights[index]) / seconds
                : 0;
              surface.heights[index] = fraction;
            }
            if (tall < 1) continue;
            const round = Math.min(wide * 0.3, 4 * ratio, tall / 2);
            context.roundRect(
              Math.round(index * slot + (slot - bar) / 2),
              height - tall,
              wide,
              tall,
              [round, round, 0, 0],
            );
          }
          context.fill();
        }
      } else {
        drawnAt = time;
      }
      if (active) frame = requestAnimationFrame(draw);
    };
    const wake = () => {
      syncSubscription();
      if (stopped || !visible()) {
        cancelAnimationFrame(frame);
        frame = 0;
        return;
      }
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const onResize = () => {
      if (!element || element.closest(".workspace[data-sliding]")) return;
      cssWidth = element.clientWidth;
      cssHeight = element.clientHeight;
      wake();
    };
    const observer = new ResizeObserver(([entry]) => {
      if (element?.closest(".workspace[data-sliding]")) return;
      cssWidth = entry.contentRect.width;
      cssHeight = entry.contentRect.height;
      wake();
    });
    if (element) {
      cssWidth = element.clientWidth;
      cssHeight = element.clientHeight;
      observer.observe(element);
    }
    window.addEventListener(SLIDE_END, onResize);
    wakeRef.current = wake;
    const stopShown = onWindowShown(wake);
    wake();
    return () => {
      stopped = true;
      wakeRef.current = null;
      stopSpectrum?.();
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener(SLIDE_END, onResize);
      stopShown();
      if (motion && motion.current === surface) motion.current = null;
    };
  }, [motion]);
  return (
    <canvas
      ref={canvas}
      className="lyrics-visualiser"
      aria-hidden="true"
      style={{ opacity: opacity / 100 }}
    />
  );
});
