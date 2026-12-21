import { useEffect, useRef, useState } from "react";
import { rpc } from "./bridge";
import { cappedFps } from "./frame-cap";
import { LyricsSnowfall } from "./lyrics-snowfall";
import { useSeasonalPreview } from "./seasonal-preview";
import type { Line, Season } from "./types";

/** Lyssna's season edges are local wall-clock times with no zone. */
export const localTime = (value?: string) =>
  value && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)
    ? new Date(value).getTime()
    : NaN;

type Window_ = { starts: number; ends: number; midnight: number };

const span = (season?: Season): Window_ | undefined => {
  if (!season) return;
  const starts = localTime(season.starts);
  const ends = localTime(season.ends);
  if (!(ends > starts)) return;
  return { starts, ends, midnight: localTime(season.countdown_to) };
};

const within = (window?: Window_, now = Date.now()) =>
  !!window && window.starts <= now && now < window.ends;

let calendar: { result: Promise<Season | null>; expires: number } | undefined;

// Lyrics from other sources bring no gimmicks, and New Year goes with
// every song, so the shared calendar fills in.
function newYearCalendar() {
  if (calendar && calendar.expires > Date.now()) return calendar.result;
  const entry = {
    expires: Infinity,
    result: rpc<Season | null>("lyssna_new_year")
      .catch(() => null)
      .then((season) => {
        entry.expires = Math.max(
          Date.now() + 300_000,
          span(season ?? undefined)?.ends ?? 0,
        );
        return season ?? null;
      }),
  };
  calendar = entry;
  return entry.result;
}

function useNewYearCalendar(enabled: boolean) {
  const [season, setSeason] = useState<Season | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () =>
      void newYearCalendar().then((found) => live && setSeason(found));
    load();
    const timer = window.setInterval(load, 300_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [enabled]);
  return season;
}

const PREVIEW_COUNTDOWN_MS = 10_000;

/** Snow behind winter songs, and around New Year a countdown to midnight
 *  followed by fireworks. Admins can preview either out of season. */
export function SeasonalEffects({
  enabled,
  reduceMotion,
  winter,
  newYear,
  playing,
  lines,
  read,
}: {
  enabled: boolean;
  reduceMotion: boolean;
  winter?: Season;
  newYear?: Season;
  playing: boolean;
  lines?: Line[];
  read?: () => number;
}) {
  const { preview, startedAt } = useSeasonalPreview();
  const shared = useNewYearCalendar(enabled && !newYear);
  const snowWindow = span(winter);
  const yearWindow =
    preview === "new-year"
      ? {
          starts: startedAt,
          ends: startedAt + PREVIEW_COUNTDOWN_MS + 60_000,
          midnight: startedAt + PREVIEW_COUNTDOWN_MS,
        }
      : enabled
        ? span(newYear ?? shared ?? undefined)
        : undefined;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer = 0;
    const update = () => {
      window.clearTimeout(timer);
      const time = Date.now();
      setNow(time);
      if (document.hidden) return;
      let delay =
        within(yearWindow, time) && time < (yearWindow?.midnight ?? 0)
          ? 1000 - (time % 1000)
          : 60_000;
      for (const window_ of [snowWindow, yearWindow]) {
        for (const edge of [
          window_?.starts,
          window_?.ends,
          window_?.midnight,
        ]) {
          const remaining = (edge ?? NaN) - time;
          if (remaining > 0) delay = Math.min(delay, remaining);
        }
      }
      timer = window.setTimeout(update, Math.min(delay, 86_400_000));
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [
    snowWindow?.starts,
    snowWindow?.ends,
    yearWindow?.starts,
    yearWindow?.ends,
    yearWindow?.midnight,
  ]);

  if (
    yearWindow &&
    within(yearWindow, now) &&
    Number.isFinite(yearWindow.midnight)
  ) {
    if (now >= yearWindow.midnight)
      return reduceMotion ? null : <NewYearFireworks />;
    const seconds = Math.ceil((yearWindow.midnight - now) / 1000);
    const clock = [
      Math.floor(seconds / 3600),
      Math.floor(seconds / 60) % 60,
      seconds % 60,
    ]
      .map((part) => String(part).padStart(2, "0"))
      .join(":");
    return (
      <div
        className="lyrics-new-year-countdown"
        role="timer"
        aria-label="Countdown to New Year"
      >
        <span>New Year</span> <span>{clock}</span>
      </div>
    );
  }
  const snowing = preview === "snow" || (enabled && within(snowWindow, now));
  return snowing && !reduceMotion ? (
    <LyricsSnowfall playing={playing} lines={lines} read={read} />
  ) : null;
}

function NewYearFireworks() {
  const surface = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = surface.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const colours = ["#ffcf72", "#a7ceff", "#f9aee6", "#9ce6c7"];
    const particles = Array.from({ length: 38 }, (_, index) => {
      const angle = (2 * Math.PI * index) / 38;
      const speed = 42 + Math.random() * 84;
      return { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed };
    });
    let frame = 0;
    let next = 0;
    let last = -Infinity;
    let started = 0;
    let burst = 0;
    let width = 0;
    let height = 0;
    const draw = (time: number) => {
      if (document.hidden || reduced.matches) return;
      const age = (time - started) / 1000;
      if (age >= 1.75) {
        context.clearRect(0, 0, width, height);
        next = window.setTimeout(launch, 700);
        return;
      }
      frame = requestAnimationFrame(draw);
      if (time - last < 1000 / cappedFps(30) - 1) return;
      last = time;
      context.clearRect(0, 0, width, height);
      const horizontal = burst % 2 ? 0.26 : 0.73;
      const vertical = 0.25 + 0.12 * (burst % 3);
      context.strokeStyle = colours[burst % colours.length];
      context.lineWidth = 1.5;
      context.lineCap = "round";
      context.globalAlpha = Math.sin((Math.PI * age) / 1.75) * 0.65;
      const distance = 1 - Math.exp(-age * 1.7);
      context.beginPath();
      for (const particle of particles) {
        const x = width * horizontal + particle.x * distance;
        const y = height * vertical + particle.y * distance + age * age * 12;
        context.moveTo(
          x - particle.x * 0.034,
          y - particle.y * 0.034 - age * 2,
        );
        context.lineTo(x, y);
      }
      context.stroke();
    };
    const launch = () => {
      if (document.hidden || reduced.matches || !width || !height) return;
      burst++;
      last = -Infinity;
      frame = requestAnimationFrame((time) => {
        started = time;
        draw(time);
      });
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(next);
      context.clearRect(0, 0, width, height);
      launch();
    };
    const size = new ResizeObserver(([entry]) => {
      const box = entry.contentRect;
      const scale = Math.min(1, 1280 / Math.max(1, box.width, box.height));
      canvas.width = width = Math.round(box.width * scale);
      canvas.height = height = Math.round(box.height * scale);
      restart();
    });
    size.observe(canvas);
    document.addEventListener("visibilitychange", restart);
    reduced.addEventListener("change", restart);
    return () => {
      size.disconnect();
      document.removeEventListener("visibilitychange", restart);
      reduced.removeEventListener("change", restart);
      cancelAnimationFrame(frame);
      window.clearTimeout(next);
    };
  }, []);
  return (
    <canvas
      ref={surface}
      className="lyrics-new-year-fireworks"
      aria-hidden="true"
    />
  );
}
