import { useEffect, useMemo, useRef } from "react";
import { cappedFps } from "./frame-cap";
import type { Line } from "./types";

function snowflake() {
  const path = new Path2D();
  for (let arm = 0; arm < 6; arm++) {
    const angle = (arm * Math.PI) / 3;
    const x = Math.sin(angle);
    const y = -Math.cos(angle);
    path.moveTo(0, 0);
    path.lineTo(x * 0.45, y * 0.45);
    path.moveTo(x * 0.35 + y * 0.1, y * 0.35 - x * 0.1);
    path.lineTo(x * 0.25, y * 0.25);
    path.lineTo(x * 0.35 - y * 0.1, y * 0.35 + x * 0.1);
  }
  return path;
}

function lastStartBefore(starts: number[], ms: number) {
  let low = 0;
  let high = starts.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= ms) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found < 0 ? undefined : starts[found];
}

/** Snow drifting behind the lyrics. It keeps falling while paused and
 *  swells a little as each sung line starts. */
export function LyricsSnowfall({
  playing,
  lines,
  read,
}: {
  playing: boolean;
  lines?: Line[];
  /** Song time in ms, as the lyrics see it. */
  read?: () => number;
}) {
  const surface = useRef<HTMLCanvasElement>(null);
  const cues = useMemo(
    () =>
      (lines ?? [])
        .filter(
          (line) =>
            !line.background &&
            Number.isFinite(line.start_ms) &&
            line.end_ms > line.start_ms,
        )
        .map((line) => line.start_ms)
        .sort((a, b) => a - b),
    [lines],
  );
  const playback = useRef({ playing, cues, read });
  playback.current = { playing, cues, read };
  useEffect(() => {
    const canvas = surface.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const shape = snowflake();
    const flakes = Array.from({ length: 72 }, () => {
      const depth = Math.random();
      return {
        x: Math.random(),
        y: Math.random(),
        phase: Math.random() * Math.PI * 2,
        size: 6 + depth * depth * 8,
        speed: 14 + depth * 30,
        sway: 7 + depth * 20,
        opacity: 0.18 + depth * 0.38,
        spin: (0.35 + Math.random() * 0.7) * (Math.random() < 0.5 ? -1 : 1),
      };
    });
    let width = 0;
    let height = 0;
    let frame = 0;
    let last = -Infinity;
    let drift = 0;
    let pulse = 0;
    let colour = "";
    let colourChecked = 0;
    const pulseAt = () => {
      const { playing, cues, read } = playback.current;
      if (!playing || !read || !cues.length) return 0;
      const ms = read();
      const start = Number.isFinite(ms) ? lastStartBefore(cues, ms) : undefined;
      return start === undefined
        ? 0
        : Math.max(0, 1 - (ms - start) / 300) ** 2 * 0.65;
    };
    const draw = (elapsed: number) => {
      drift += elapsed;
      // Near display resolution, but bounded on large windows.
      const scale = Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(4_194_304 / (width * height)),
        4096 / Math.max(width, height),
      );
      const pixelWidth = Math.max(1, Math.round(width * scale));
      const pixelHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.resetTransform();
      context.clearRect(0, 0, canvas.width, canvas.height);
      const target = pulseAt();
      const response = target > pulse ? 0.18 : 0.42;
      pulse += (target - pulse) * (1 - Math.exp(-elapsed / response));
      const travel = height + 28;
      const count = Math.max(
        22,
        Math.min(flakes.length, Math.round((width * height) / 19_000)),
      );
      const now = performance.now();
      if (!colour || now - colourChecked > 500) {
        colour = getComputedStyle(canvas).color || "#e9f5ff";
        colourChecked = now;
      }
      context.strokeStyle = colour;
      context.lineCap = "round";
      context.lineJoin = "round";
      for (let index = 0; index < count; index++) {
        const flake = flakes[index];
        const y = ((flake.y * travel + drift * flake.speed) % travel) - 14;
        const x =
          flake.x * width + Math.sin(drift * 0.6 + flake.phase) * flake.sway;
        const size = flake.size * (1 + pulse * 0.06) * scale;
        const angle = flake.phase + drift * flake.spin;
        const cos = Math.cos(angle) * size;
        const sin = Math.sin(angle) * size;
        context.setTransform(cos, sin, -sin, cos, x * scale, y * scale);
        context.lineWidth = Math.max(0.072, 0.85 / size);
        context.globalAlpha = flake.opacity * (0.78 + pulse * 0.22);
        context.stroke(shape);
      }
      context.resetTransform();
    };
    const tick = (now: number) => {
      frame = 0;
      if (document.hidden || reduced.matches || !width || !height) return;
      if (now - last >= 1000 / cappedFps(30) - 1) {
        const elapsed = Number.isFinite(last)
          ? Math.min((now - last) / 1000, 0.1)
          : 0;
        last = now;
        draw(elapsed);
      }
      frame = requestAnimationFrame(tick);
    };
    const update = () => {
      if (document.hidden || reduced.matches) {
        cancelAnimationFrame(frame);
        frame = 0;
        if (reduced.matches)
          context.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      last = -Infinity;
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const size = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      update();
    });
    size.observe(canvas);
    document.addEventListener("visibilitychange", update);
    reduced.addEventListener("change", update);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      document.removeEventListener("visibilitychange", update);
      reduced.removeEventListener("change", update);
    };
  }, []);
  return (
    <canvas ref={surface} className="lyrics-snowfall" aria-hidden="true" />
  );
}
