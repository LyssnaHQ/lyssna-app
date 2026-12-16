import { useEffect, useRef, useState } from "react";
import { cappedFps } from "./frame-cap";
import type { Season } from "./types";

/** Lyssna's season edges are local wall-clock times with no zone. */
const localTime = (value: string) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)
    ? new Date(value).getTime()
    : NaN;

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

/** Whether now falls in the season, rechecked as either edge passes. */
function useInSeason(season?: Season) {
  const [now, setNow] = useState(Date.now);
  const starts = season ? localTime(season.starts) : NaN;
  const ends = season ? localTime(season.ends) : NaN;
  useEffect(() => {
    if (!Number.isFinite(starts) || !Number.isFinite(ends)) return;
    const next = [starts, ends].find((edge) => edge > now);
    if (next === undefined) return;
    // Long timers overflow; a daily check is plenty that far out.
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(next - now + 50, 86_400_000),
    );
    return () => window.clearTimeout(timer);
  }, [starts, ends, now]);
  return starts <= now && now < ends;
}

/** Snow drifting behind a winter song's lyrics while Lyssna's winter
 *  season runs. It falls with the song: paused, it holds still. */
export function LyricsSnowfall({
  season,
  playing,
}: {
  season?: Season;
  playing: boolean;
}) {
  const inSeason = useInSeason(season);
  const surface = useRef<HTMLCanvasElement>(null);
  const live = useRef(playing);
  live.current = playing;
  const wake = useRef<() => void>(undefined);
  useEffect(() => wake.current?.(), [playing]);
  useEffect(() => {
    const canvas = surface.current;
    const context = canvas?.getContext("2d");
    if (!inSeason || !canvas || !context) return;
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
    let clock = 0;
    let previous: number | undefined;
    let colour = "";
    let colourChecked = 0;
    const draw = () => {
      const scale = Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(4_194_304 / (width * height)),
      );
      const pixelWidth = Math.max(1, Math.round(width * scale));
      const pixelHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.resetTransform();
      context.clearRect(0, 0, canvas.width, canvas.height);
      const second = clock / 1000;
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
      for (const flake of flakes.slice(0, count)) {
        const y = ((flake.y * travel + second * flake.speed) % travel) - 14;
        const x =
          flake.x * width + Math.sin(second * 0.6 + flake.phase) * flake.sway;
        const size = flake.size * scale;
        const angle = flake.phase + second * flake.spin;
        const cos = Math.cos(angle) * size;
        const sin = Math.sin(angle) * size;
        context.setTransform(cos, sin, -sin, cos, x * scale, y * scale);
        context.lineWidth = Math.max(0.072, 0.85 / size);
        context.globalAlpha = flake.opacity * 0.85;
        context.stroke(shape);
      }
      context.resetTransform();
    };
    const tick = (now: number) => {
      frame = 0;
      if (document.hidden || reduced.matches || !width || !height) return;
      if (live.current && previous !== undefined)
        clock += Math.min(250, now - previous);
      previous = now;
      if (now - last >= 1000 / cappedFps(30) - 1) {
        last = now;
        draw();
      }
      if (live.current) frame = requestAnimationFrame(tick);
    };
    const update = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      previous = undefined;
      if (reduced.matches) {
        context.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      if (document.hidden) return;
      last = -Infinity;
      frame = requestAnimationFrame(tick);
    };
    const size = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      update();
    });
    size.observe(canvas);
    document.addEventListener("visibilitychange", update);
    reduced.addEventListener("change", update);
    wake.current = update;
    return () => {
      wake.current = undefined;
      cancelAnimationFrame(frame);
      size.disconnect();
      document.removeEventListener("visibilitychange", update);
      reduced.removeEventListener("change", update);
    };
  }, [inSeason]);
  return inSeason ? (
    <canvas ref={surface} className="lyrics-snowfall" aria-hidden="true" />
  ) : null;
}
