import { useEffect, useRef, type RefObject } from "react";
import { rpc } from "./bridge";
import { shape } from "./level-bars";
import { VISUALISER_BAR_FILL, type VisualiserFrame } from "./visualiser-frame";

/** Frequency bars behind the lyrics, following what this computer plays and
 * tinted by the cover colour. Spectrum data is only computed while this
 * polls. */
export function LyricsVisualiser({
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
  useEffect(() => {
    let targets: number[] = [];
    let shown: number[] = [];
    let peaks: number[] = [];
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const bytes = await rpc<number[]>("audio_spectrum");
        if (Array.isArray(bytes)) {
          if (peaks.length !== bytes.length) {
            peaks = bytes.map(() => 0.6);
            shown = bytes.map(() => 0);
          }
          targets = bytes.map((byte, index) => {
            const level = live.current ? byte / 255 : 0;
            // Scaled to each bar's recent peak, as the level bars are, so
            // loud, compressed songs still show their beats. The curve and
            // headroom keep a bar at its peak from pinning to the top.
            peaks[index] = Math.max(level, peaks[index] * 0.997, 0.5);
            return shape(level / peaks[index], 0.3);
          });
        }
      } catch {
        // Not running natively; the bars settle.
        targets = targets.map(() => 0);
      }
      if (!stopped) timer = setTimeout(poll, 33);
    };
    void poll();
    let colour = "";
    let checked = 0;
    let drawnAt = 0;
    let surface: VisualiserFrame | undefined;
    let frame = requestAnimationFrame(function draw(time) {
      const element = canvas.current;
      if (element) {
        const ratio = window.devicePixelRatio || 1;
        const width = Math.round(element.clientWidth * ratio);
        const height = Math.round(element.clientHeight * ratio);
        const resized = element.width !== width || element.height !== height;
        if (resized) {
          element.width = width;
          element.height = height;
        }
        if (motion && (surface?.canvas !== element || surface.heights.length !== shown.length)) {
          surface = {
            canvas: element,
            heights: new Float32Array(shown.length),
            rise: new Float32Array(shown.length),
          };
          motion.current = surface;
        }
        const seconds =
          drawnAt && !resized ? Math.max(0.004, (time - drawnAt) / 1000) : 0;
        drawnAt = time;
        // The cover colour changes with the song, not every frame.
        if (!colour || time - checked > 500) {
          colour = getComputedStyle(element).color;
          checked = time;
        }
        const context = element.getContext("2d");
        if (context && shown.length) {
          context.clearRect(0, 0, width, height);
          context.fillStyle = colour;
          const slot = width / shown.length;
          const bar = Math.max(1, slot * VISUALISER_BAR_FILL);
          shown.forEach((value, index) => {
            const gap = (targets[index] ?? 0) - value;
            shown[index] = value + gap * (gap > 0 ? 0.5 : 0.12);
            const tall = Math.round(shown[index] * height);
            if (surface && height) {
              const fraction = tall / height;
              surface.rise[index] = seconds
                ? (fraction - surface.heights[index]) / seconds
                : 0;
              surface.heights[index] = fraction;
            }
            if (tall < 1) return;
            const wide = Math.round(bar);
            const round = Math.min(wide * 0.3, 4 * ratio, tall / 2);
            context.beginPath();
            context.roundRect(
              Math.round(index * slot + (slot - bar) / 2),
              height - tall,
              wide,
              tall,
              [round, round, 0, 0],
            );
            context.fill();
          });
        }
      }
      frame = requestAnimationFrame(draw);
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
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
}
