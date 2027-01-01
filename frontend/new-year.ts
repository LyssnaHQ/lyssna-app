import { useEffect, useState, useSyncExternalStore } from "react";
import { rpc } from "./bridge";
import type { Season, Settings } from "./types";

/** Settings with unset values filled in. New Year used to follow Snowfall,
 *  which covered every seasonal effect. */
export function seasonalSettings(settings: Settings) {
  const snowfall = settings.lyrics_snowfall !== false;
  return {
    snowfall,
    offset: settings.seasonal_offset_minutes ?? undefined,
    snowAll: !!settings.lyrics_snow_all,
    density: settings.lyrics_snow_density ?? 100,
    size: settings.lyrics_snow_size ?? 100,
    speed: settings.lyrics_snow_speed ?? 100,
    wind: settings.lyrics_snow_wind ?? 0,
    music: settings.lyrics_snow_music !== false,
    frost: !!settings.lyrics_snow_frost,
    glow: !!settings.lyrics_snow_glow,
    countdown: settings.lyrics_new_year_countdown ?? snowfall,
    fireworks: settings.lyrics_new_year_fireworks ?? snowfall,
    fireworkVolume: settings.lyrics_new_year_firework_volume ?? 30,
    everyMidnight: !!settings.lyrics_new_year_every_midnight,
    lowerMusic: settings.lyrics_new_year_lower_music !== false,
    reduceMotion: !!settings.reduce_motion,
  };
}
export type SeasonalSettings = ReturnType<typeof seasonalSettings>;

type Gimmick = Season & { fits: boolean };
type Calendar = { winter?: Gimmick; new_year?: Gimmick };

/** Lyssna's season edges are local wall-clock times with no zone. */
export function localGimmickTime(value?: string, offset?: number) {
  return value && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)
    ? offset === undefined
      ? new Date(value).getTime()
      : Date.parse(value + "Z") - offset * 60_000
    : NaN;
}

function gimmick(value: unknown): Gimmick | undefined {
  if (!value || typeof value !== "object") return;
  const { fits, starts, ends, countdown_to } = value as Partial<Gimmick>;
  if (
    typeof fits !== "boolean" ||
    typeof starts !== "string" ||
    typeof ends !== "string" ||
    !Number.isFinite(localGimmickTime(starts)) ||
    !(localGimmickTime(ends) > localGimmickTime(starts))
  )
    return;
  return {
    fits,
    starts,
    ends,
    countdown_to: Number.isFinite(localGimmickTime(countdown_to))
      ? countdown_to
      : undefined,
  };
}

const HOUR = 3_600_000;

/** The countdown opens with the listener's own last day of the year, a full
 *  24 hours out, and runs until the season is over everywhere on Earth. */
export function countdownSpan(ends: string, midnight: number) {
  return {
    from: midnight - 24 * HOUR,
    until: Date.parse(ends + "Z") + 12 * HOUR,
  };
}

const CALENDAR_KEY = "lyssna-seasonal-calendar";
let known: Calendar | undefined;

/** The last dates Lyssna gave, so a season starts on time without it. */
function knownCalendar() {
  if (known) return known;
  try {
    const saved = JSON.parse(localStorage.getItem(CALENDAR_KEY) ?? "null");
    if (saved)
      known = {
        winter: gimmick(saved.winter),
        new_year: gimmick(saved.new_year),
      };
  } catch {
    // Without saved dates the next answer brings them.
  }
  return known;
}

function rememberCalendar(found: Calendar) {
  known = found;
  try {
    localStorage.setItem(CALENDAR_KEY, JSON.stringify(found));
  } catch {
    // Still kept until the app closes.
  }
}

let calendar:
  { result: Promise<Calendar | undefined>; expires: number } | undefined;

// One request shared by every lyrics view and Settings.
function readSeasonalCalendar() {
  if (calendar && calendar.expires > Date.now()) return calendar.result;
  const entry = { expires: Infinity, result: load() };
  calendar = entry;
  return entry.result;

  async function load() {
    let refresh = Date.now() + 30_000;
    try {
      const body = await rpc<{
        gimmicks?: { name?: string; per_song?: boolean }[];
      } | null>("lyssna_gimmicks");
      if (!Array.isArray(body?.gimmicks)) return knownCalendar();
      refresh = Date.now() + 300_000;
      const list = body.gimmicks;
      const found: Calendar = {
        new_year: gimmick(
          list.find(
            (item) => item?.name === "new_year" && item.per_song === false,
          ),
        ),
        winter: gimmick(list.find((item) => item?.name === "winter")),
      };
      const event = found.new_year;
      if (event) {
        const now = Date.now();
        if (localGimmickTime(event.starts) > now + 24 * HOUR)
          refresh = now + HOUR;
        for (const date of [event.starts, event.ends]) {
          for (const edge of [localGimmickTime(date), Date.parse(date + "Z")]) {
            if (edge > now) refresh = Math.min(refresh, edge);
          }
        }
      }
      rememberCalendar(found);
      return found;
    } catch {
      refresh = Date.now() + 30_000;
      return knownCalendar();
    } finally {
      entry.expires = refresh;
    }
  }
}

function useSeasonalCalendar(enabled: boolean) {
  const [found, setFound] = useState(knownCalendar);
  useEffect(() => {
    if (!enabled) return;
    let timer = 0;
    let disposed = false;
    async function refresh() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const events = await readSeasonalCalendar();
      if (disposed || document.hidden) return;
      setFound(events);
      window.clearTimeout(timer);
      timer = window.setTimeout(
        refresh,
        Math.max(1000, (calendar?.expires ?? 0) - Date.now()),
      );
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled]);
  return enabled ? found : undefined;
}

export type SeasonalPreview =
  "snow" | "countdown" | "hour" | "half" | "midnight" | "fireworks";

const listeners = new Set<() => void>();
let preview:
  { mode: SeasonalPreview; midnight: number; utc?: number } | undefined;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** An admin's preview on this computer only; none stops it. */
export function previewSeason(mode?: SeasonalPreview, lead = 12_000) {
  const now = new Date();
  if (!mode) preview = undefined;
  else if (mode === "snow") preview = { mode, midnight: 0 };
  else if (mode === "countdown")
    preview = { mode, midnight: now.setHours(24, 0, 0, 0) };
  else if (mode === "hour" || mode === "half") {
    // Simulate a UTC listener just before Tokyo or Adelaide reaches midnight.
    const utc = now.getTime() + lead + (mode === "hour" ? 9 : 10.5) * 3_600_000;
    preview = { mode, midnight: utc, utc };
  } else
    preview = {
      mode,
      midnight: now.getTime() + (mode === "midnight" ? lead : 0),
    };
  listeners.forEach((listener) => listener());
}

const winterListeners = new Set<(uri: string, fits: boolean | null) => void>();

/** A saved winter mark applies to this play at once, even while cached
 *  lyrics still carry the old one. */
export function applyWinterStatus(uri: string, fits: boolean | null) {
  winterListeners.forEach((listener) => listener(uri, fits));
}

function useClockRefresh(enabled: boolean) {
  const [, update] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const wake = () => {
      if (!document.hidden) update((n) => n + 1);
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [enabled]);
  return update;
}

export function useWinter(
  enabled: boolean,
  allSongs: boolean,
  uri?: string,
  song?: Season,
  offset?: number,
) {
  const simulated = useSyncExternalStore(subscribe, () => preview);
  const [saved, setSaved] = useState<{ uri: string; fits: boolean }>();
  useEffect(() => {
    setSaved(undefined);
    const update = (id: string, fits: boolean | null) => {
      if (id === uri) setSaved(fits === null ? undefined : { uri: id, fits });
    };
    winterListeners.add(update);
    return () => void winterListeners.delete(update);
  }, [uri]);
  // The app only keeps a song's winter window when the song fits it.
  const fits = saved && saved.uri === uri ? saved.fits : !!song;
  const shared = useSeasonalCalendar(enabled && (allSongs || fits) && !song);
  const refresh = useClockRefresh(enabled);
  const winter = song ?? shared?.winter;
  const applies = enabled && winter && (allSongs || fits);
  const start = applies ? localGimmickTime(winter.starts, offset) : NaN;
  const end = applies ? localGimmickTime(winter.ends, offset) : NaN;
  const now = Date.now();
  const edge = now < start ? start : now < end ? end : undefined;
  useEffect(() => {
    if (!edge) return;
    const timer = window.setTimeout(
      () => refresh((n) => n + 1),
      Math.max(0, Math.min(86_400_000, edge - Date.now())),
    );
    return () => window.clearTimeout(timer);
  }, [edge]);
  return enabled && (simulated?.mode === "snow" || (start <= now && now < end));
}

export function useNewYear(enabled = true, offset?: number) {
  const simulated = useSyncExternalStore(subscribe, () => preview);
  const event = useSeasonalCalendar(enabled && !simulated)?.new_year;
  const update = useClockRefresh(enabled);
  const { from, until } =
    event?.fits && event.countdown_to
      ? countdownSpan(event.ends, localGimmickTime(event.countdown_to, offset))
      : { from: NaN, until: NaN };
  const now = Date.now();
  const on = from <= now && now < until;
  const edge = now < from ? from : on ? until : undefined;
  useEffect(() => {
    if (!edge) return;
    let timer = 0;
    // Long waits go in steps: timers cap out, and stand still during sleep.
    function wait() {
      const left = edge! - Date.now();
      if (left <= 0) update((n) => n + 1);
      else timer = window.setTimeout(wait, Math.min(left, HOUR));
    }
    wait();
    return () => window.clearTimeout(timer);
  }, [edge]);
  const target =
    simulated?.midnight ?? (on ? localGimmickTime(event?.countdown_to, offset) : 0);
  const year = simulated
    ? new Date(target - 1).getFullYear() + 1
    : offset === undefined
      ? new Date(target).getFullYear()
      : new Date(target + offset * 60_000).getUTCFullYear();
  const utc = simulated?.utc ?? (target ? Date.UTC(year, 0, 1) : 0);
  return { midnight: target, year, utc, preview: simulated?.mode };
}
