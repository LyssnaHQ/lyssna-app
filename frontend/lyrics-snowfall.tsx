import { memo, useEffect, useMemo, useRef } from "react";
import { cappedFps } from "./frame-cap";
import { SLIDE_END } from "./layout-transition";
import { listenToSpectrum } from "./lyrics-visualiser";
import type { SeasonalSettings } from "./new-year";
import { intervalAt, useSongAnalysis } from "./song-analysis";
import type { Line } from "./types";
import { onWindowShown, windowShown } from "./volume-duck";

const FLAKE_SPRITE_SIZE = 64;

function buildSnowflakeSprite(colour: string) {
  const sprite = document.createElement("canvas");
  sprite.width = FLAKE_SPRITE_SIZE;
  sprite.height = FLAKE_SPRITE_SIZE;
  const ctx = sprite.getContext("2d");
  if (!ctx) return sprite;
  const path = snowflake();
  const half = FLAKE_SPRITE_SIZE / 2;
  ctx.translate(half, half);
  ctx.scale(FLAKE_SPRITE_SIZE, FLAKE_SPRITE_SIZE);
  ctx.strokeStyle = colour;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 0.08;
  ctx.stroke(path);
  return sprite;
}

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

/** Snow drifting behind the lyrics. With React to music it brightens,
 *  drifts and falls faster with the bass. When another device plays, it
 *  follows the song's beats instead, or each sung line if those are
 *  unknown. */
export const LyricsSnowfall = memo(function LyricsSnowfall({
  settings,
  playing,
  lines,
  read,
  uri,
}: {
  settings: SeasonalSettings;
  playing: boolean;
  lines?: Line[];
  /** Song time in ms, as the lyrics see it. */
  read?: () => number;
  /** The song, when another device plays it. */
  uri?: string;
}) {
  const beats = useSongAnalysis(uri, settings.music)?.beats;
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
  const playback = useRef({ playing, cues, read, settings, beats });
  playback.current = { playing, cues, read, settings, beats };
  const redraw = useRef<() => void>(undefined);
  useEffect(() => {
    redraw.current?.();
  }, [settings.density, settings.size, settings.music, settings.reduceMotion]);
  useEffect(() => {
    const canvas = surface.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const flakes = Array.from({ length: 144 }, () => {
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
    let scale = 1;
    let frame = 0;
    let last = -Infinity;
    let driftTime = 0;
    let fallTime = 0;
    let wind = 0;
    let pulse = 0;
    let colour = "";
    let colourChecked = 0;
    let sprite: HTMLCanvasElement | undefined;
    let bass: number | undefined;
    let stopSpectrum: (() => void) | undefined;

    const syncSpectrum = () => {
      const { playing: isPlaying, settings: s, beats: b } = playback.current;
      const want =
        windowShown() &&
        width > 0 &&
        height > 0 &&
        isPlaying &&
        s.music &&
        !s.reduceMotion &&
        !reduced.matches &&
        !b;
      if (want) {
        if (!stopSpectrum) {
          stopSpectrum = listenToSpectrum((bytes) => {
            if (!bytes || !bytes.some(Boolean)) {
              bass = undefined;
              return;
            }
            const bands = Math.min(8, bytes.length);
            let sum = 0;
            for (let index = 0; index < bands; index++) sum += bytes[index];
            bass = sum / (bands * 255);
          });
        }
      } else {
        stopSpectrum?.();
        stopSpectrum = undefined;
        bass = undefined;
      }
    };

    const pulseAt = () => {
      const { playing: isPlaying, cues: lineCues, read: readMs, beats: b } =
        playback.current;
      if (!isPlaying) return 0;
      if (b && readMs) {
        const second = readMs() / 1000;
        const beat = intervalAt(b, second);
        return beat ? Math.max(0, 1 - (second - beat.start) / 0.25) ** 2 : 0;
      }
      if (bass !== undefined) return bass;
      if (!readMs || !lineCues.length) return 0;
      const ms = readMs();
      const start = Number.isFinite(ms)
        ? lastStartBefore(lineCues, ms)
        : undefined;
      return start === undefined
        ? 0
        : Math.max(0, 1 - (ms - start) / 300) ** 2 * 0.65;
    };

    const applySize = () => {
      if (!width || !height) return;
      scale = Math.min(
        window.devicePixelRatio || 1,
        1.5,
        Math.sqrt(2_073_600 / (width * height)),
        4096 / Math.max(width, height),
      );
      const pixelWidth = Math.max(1, Math.round(width * scale));
      const pixelHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
    };

    const draw = (elapsed: number, now: number) => {
      driftTime += elapsed;
      context.resetTransform();
      context.clearRect(0, 0, canvas.width, canvas.height);
      const { settings: s } = playback.current;
      const reacting = s.music && !s.reduceMotion && !reduced.matches;
      const target = reacting ? pulseAt() : 0;
      const response = target > pulse ? 0.18 : 0.42;
      pulse =
        elapsed && reacting
          ? pulse + (target - pulse) * (1 - Math.exp(-elapsed / response))
          : 0;
      fallTime += ((elapsed * s.speed) / 100) * (1 + pulse * 0.9);
      wind += elapsed * s.wind * (1 + pulse * 0.5);
      const travel = height + 40;
      const base = Math.max(22, Math.min(72, (width * height) / 19_000));
      const count = Math.min(flakes.length, Math.round((base * s.density) / 100));
      if (!colour || now - colourChecked > 500) {
        const nextColour = getComputedStyle(canvas).color || "#e9f5ff";
        if (nextColour !== colour || !sprite) {
          colour = nextColour;
          sprite = buildSnowflakeSprite(colour);
        }
        colourChecked = now;
      }
      if (!sprite) return;
      const span = width + 40;
      for (let index = 0; index < count; index++) {
        const flake = flakes[index];
        const y = ((flake.y * travel + fallTime * flake.speed) % travel) - 20;
        const sway =
          Math.sin(driftTime * 0.6 + flake.phase) *
          flake.sway *
          (1 + pulse * 0.5);
        const drift = flake.x * span + (wind * flake.speed) / 36 + sway;
        const x = (((drift % span) + span) % span) - 20;
        const size =
          ((flake.size * s.size) / 100) * (1 + pulse * 0.12) * scale;
        const angle = flake.phase + driftTime * flake.spin;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        context.setTransform(cos, sin, -sin, cos, x * scale, y * scale);
        context.globalAlpha = flake.opacity * (0.78 + pulse * 0.22);
        context.drawImage(sprite, -size / 2, -size / 2, size, size);
      }
      context.resetTransform();
    };
    const tick = (now: number) => {
      frame = 0;
      if (!windowShown() || !width || !height) return;
      if (reduced.matches || playback.current.settings.reduceMotion) {
        draw(0, now);
        return;
      }
      if (now - last >= 1000 / cappedFps(30) - 1) {
        const elapsed = Number.isFinite(last)
          ? Math.min((now - last) / 1000, 0.1)
          : 0;
        last = now;
        draw(elapsed, now);
      }
      frame = requestAnimationFrame(tick);
    };
    const update = () => {
      syncSpectrum();
      if (!windowShown() || !width || !height) {
        cancelAnimationFrame(frame);
        frame = 0;
        return;
      }
      last = -Infinity;
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const onSlideEnd = () => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      applySize();
      update();
    };
    redraw.current = update;
    const size = new ResizeObserver(([entry]) => {
      if (canvas.closest(".workspace[data-sliding]")) return;
      ({ width, height } = entry.contentRect);
      applySize();
      update();
    });
    size.observe(canvas);
    window.addEventListener(SLIDE_END, onSlideEnd);
    const stopShown = onWindowShown(update);
    reduced.addEventListener("change", update);
    return () => {
      stopSpectrum?.();
      redraw.current = undefined;
      cancelAnimationFrame(frame);
      size.disconnect();
      window.removeEventListener(SLIDE_END, onSlideEnd);
      stopShown();
      reduced.removeEventListener("change", update);
    };
  }, []);
  return (
    <canvas ref={surface} className="lyrics-snowfall" aria-hidden="true" />
  );
});
