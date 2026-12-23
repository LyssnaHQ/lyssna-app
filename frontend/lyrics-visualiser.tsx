import { memo, useEffect, useMemo, useRef, type RefObject } from "react";
import { rpc } from "./bridge";
import { frameDue } from "./frame-cap";
import { shape } from "./level-bars";
import { intervalAt, useSongAnalysis } from "./song-analysis";
import { estimateBars, lyricAccents } from "./visualiser-estimate";
import type { Lyrics } from "./types";
import { VISUALISER_BAR_FILL, type VisualiserFrame } from "./visualiser-frame";
import { onWindowActivity, windowActivity } from "./window-activity";

/** Frequency bars behind the lyrics, following what this computer plays and
 * tinted by the cover colour. Spectrum data is only computed while this
 * polls. */
export const LyricsVisualiser = memo(function LyricsVisualiser({
  playing,
  opacity,
  motion,
  estimate,
}: {
  playing: boolean;
  opacity: number;
  /** Where Space Gravity reads the bars to bounce words off them. */
  motion?: RefObject<VisualiserFrame | null>;
  /** Set while another device plays: bars then follow the song's analysis. */
  estimate?: {
    uri?: string;
    lyrics?: Lyrics | null;
    read?: () => number;
  };
}) {
  const analysis = useSongAnalysis(estimate?.uri, !!estimate);
  const lyrics = estimate?.lyrics;
  const accents = useMemo(() => lyricAccents(lyrics), [lyrics]);
  const remote = useRef<() => number[]>(undefined);
  remote.current =
    estimate?.read &&
    (() => {
      const time = estimate.read!() / 1000;
      return estimateBars(analysis, time, intervalAt(accents, time)?.start);
    });
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(playing);
  live.current = playing;
  const wakeRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (playing) wakeRef.current?.();
  }, [playing]);
  useEffect(() => {
    let targets: number[] = [];
    let shown: number[] = [];
    let peaks: number[] = [];
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let cssWidth = 0;
    let cssHeight = 0;
    const hidden = () => document.hidden || windowActivity().minimized;
    const element = canvas.current;
    const observer = new ResizeObserver(([entry]) => {
      cssWidth = entry.contentRect.width;
      cssHeight = entry.contentRect.height;
    });
    if (element) {
      cssWidth = element.clientWidth;
      cssHeight = element.clientHeight;
      observer.observe(element);
    }
    const poll = async () => {
      timer = undefined;
      if (stopped || hidden()) return;
      if (!live.current) {
        targets = targets.map(() => 0);
        return;
      }
      if (remote.current) {
        targets = remote.current();
        if (shown.length !== targets.length) shown = targets.map(() => 0);
        peaks = [];
        timer = setTimeout(poll, 33);
        return;
      }
      try {
        const bytes = await rpc<number[]>("audio_spectrum");
        if (Array.isArray(bytes)) {
          if (peaks.length !== bytes.length) {
            peaks = bytes.map(() => 0.6);
            if (shown.length !== bytes.length) shown = bytes.map(() => 0);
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
      if (!stopped && !hidden() && live.current) timer = setTimeout(poll, 33);
    };
    let colour = "";
    let checked = 0;
    let drawnAt = 0;
    let surface: VisualiserFrame | undefined;
    const draw = (time: number) => {
      frame = 0;
      if (stopped || hidden()) return;
      if (!frameDue(drawnAt, time)) {
        frame = requestAnimationFrame(draw);
        return;
      }
      const el = canvas.current;
      let active = live.current;
      if (el && cssWidth > 0 && cssHeight > 0) {
        const ratio = window.devicePixelRatio || 1;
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
          drawnAt && !resized ? Math.max(0.004, (time - drawnAt) / 1000) : 0;
        // Timed, so bars move alike at any refresh rate.
        const elapsed = Math.min(0.1, seconds || 1 / 60);
        const rise = 1 - Math.exp(-elapsed / 0.024),
          fall = 1 - Math.exp(-elapsed / 0.13);
        drawnAt = time;
        // The cover colour changes with the song, not every frame.
        if (!colour || time - checked > 500) {
          colour = getComputedStyle(el).color;
          checked = time;
        }
        const context = el.getContext("2d");
        if (context && shown.length) {
          context.clearRect(0, 0, width, height);
          context.fillStyle = colour;
          context.beginPath();
          const slot = width / shown.length;
          const bar = Math.max(1, slot * VISUALISER_BAR_FILL);
          const wide = Math.round(bar);
          for (let index = 0; index < shown.length; index++) {
            const target = live.current ? (targets[index] ?? 0) : 0;
            const gap = target - shown[index];
            shown[index] += gap * (gap > 0 ? rise : fall);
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
      if (stopped || hidden()) return;
      if (live.current && timer === undefined) void poll();
      if (!frame) frame = requestAnimationFrame(draw);
    };
    wakeRef.current = wake;
    const offActivity = onWindowActivity(wake);
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      stopped = true;
      wakeRef.current = null;
      offActivity();
      document.removeEventListener("visibilitychange", wake);
      observer.disconnect();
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
});
