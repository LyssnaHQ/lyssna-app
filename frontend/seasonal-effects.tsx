import { MicVocal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCountdownPlacement } from "./countdown-placement";
import { NewYearFireworks } from "./new-year-fireworks";
import { LyricsSnowfall } from "./lyrics-snowfall";
import { useNewYear, type SeasonalSettings } from "./new-year";
import type { Line } from "./types";
import { worldMidnights } from "./world-midnights";

function clockText(seconds: number) {
  return [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

const hour = 3_600_000;
const ringRadii = { hour: 46, minute: 38, city: 30, finale: 46 };

function CountdownRing({
  kind,
  end,
  now,
  duration,
  motion,
}: {
  kind: keyof typeof ringRadii;
  end: number;
  now: number;
  duration: number;
  motion: boolean;
}) {
  const ring = useRef<SVGGElement>(null);
  const arc = useRef<SVGCircleElement>(null);
  const radius = ringRadii[kind];
  useLayoutEffect(() => {
    const element = ring.current;
    const page = element?.ownerDocument;
    const progress = arc.current;
    if (!element || !progress || !page?.defaultView || !motion) return;
    const reduced = page.defaultView.matchMedia(
      "(prefers-reduced-motion: reduce)",
    );
    const sweeps: Animation[] = [];
    const cancel = () => sweeps.splice(0).forEach((sweep) => sweep.cancel());
    const sync = () => {
      cancel();
      if (page.hidden || reduced.matches) return;
      const left = end - Date.now();
      const elapsed = duration - left;
      if (kind !== "finale" && left > 0) {
        // Fade only at the edges. The ring occupies the same space throughout.
        const edge = Math.min(380 / left, 0.5);
        sweeps.push(
          element.animate(
            [
              { opacity: 0, transform: "scale(.86)" },
              { opacity: 1, transform: "scale(1)", offset: edge },
              { opacity: 1, transform: "scale(1)", offset: 1 - edge },
              { opacity: 0, transform: "scale(.86)" },
            ],
            { duration: left, fill: "both" },
          ),
        );
      }
      sweeps.push(
        progress.animate(
          [{ strokeDashoffset: "0px" }, { strokeDashoffset: "100px" }],
          { duration, delay: -elapsed, easing: "linear", fill: "both" },
        ),
      );
    };
    sync();
    page.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", sync);
    return () => {
      cancel();
      page.removeEventListener("visibilitychange", sync);
      reduced.removeEventListener("change", sync);
    };
  }, [end, duration, motion, kind]);
  const elapsed = 100 * Math.max(0, 1 - (end - now) / duration);
  return (
    <g
      data-ring={kind}
      ref={ring}
      stroke="currentColor"
      strokeWidth={kind === "finale" ? 1.5 : 4.5}
    >
      <circle cx="50" cy="50" r={radius} opacity=".19" />
      <circle
        ref={arc}
        cx="50"
        cy="50"
        r={radius}
        transform="rotate(-90 50 50)"
        pathLength="100"
        strokeDasharray="100 101"
        strokeDashoffset={elapsed}
        strokeLinecap="round"
      />
    </g>
  );
}

/** Snow on winter songs, and around New Year a countdown that follows
 *  midnight around the world with fireworks at each one. */
export function SeasonalEffects({
  snowfall,
  settings,
  trackKey,
  playing,
  lines,
  read,
  playerVolume,
}: {
  snowfall: boolean;
  settings: SeasonalSettings;
  /** Changes with the song, so placement and snow start over. */
  trackKey: string;
  playing: boolean;
  lines?: Line[];
  read?: () => number;
  /** The player's volume, 0 to 1. */
  playerVolume: () => number;
}) {
  const { countdown, fireworks, fireworkVolume, everyMidnight, reduceMotion } =
    settings;
  const view = window;
  const { midnight, year, utc } = useNewYear(countdown || fireworks);
  const schedule = useMemo(() => worldMidnights(year, utc), [year, utc]);
  const last = schedule.at(-1)?.time ?? 0;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer = 0;
    function update() {
      view.clearTimeout(timer);
      const time = Date.now();
      setNow(time);
      if (view.document.hidden) return;
      let delay = Infinity;
      if (midnight && time < last + 30_000) {
        if (countdown) delay = (((last - time) % 1000) + 1000) % 1000 || 1000;
        else {
          const duration = everyMidnight ? 30_000 : 10_000;
          const next = schedule.find((city) => city.time + duration > time);
          if (next)
            delay =
              (next.time > time ? next.time : next.time + duration) - time;
          for (const edge of [midnight, midnight + 30_000]) {
            if (edge > time) delay = Math.min(delay, edge - time);
          }
        }
      }
      if (Number.isFinite(delay))
        timer = view.setTimeout(update, Math.min(delay, 60_000));
    }
    update();
    view.document.addEventListener("visibilitychange", update);
    return () => {
      view.clearTimeout(timer);
      view.document.removeEventListener("visibilitychange", update);
    };
  }, [view, midnight, schedule, last, countdown, everyMidnight]);

  // Keep the same midnight through the greeting and finale even as the next city changes.
  const finaleAt = everyMidnight
    ? (schedule.find(
        (city) => now >= city.time - 11_000 && now < city.time + 30_000,
      )?.time ?? midnight)
    : midnight;
  const spotlight = now >= finaleAt - 10_000 && now < finaleAt + 7000;
  const exiting = now >= finaleAt - 11_000 && now < finaleAt - 10_000;
  const nextIndex = schedule.findIndex((city) => city.time > now);
  const next = schedule[nextIndex];
  const current = schedule.find(
    (city) => city.time <= now && now < city.time + 10_000,
  );
  const showClock =
    countdown && !!midnight && (!!next || !!current || spotlight);
  const clockRef = useCountdownPlacement(
    showClock && !spotlight,
    trackKey,
    exiting,
    spotlight,
    !reduceMotion,
  );
  const flakes = snowfall ? (
    <LyricsSnowfall
      key={trackKey}
      settings={settings}
      playing={playing}
      lines={lines}
      read={read}
    />
  ) : null;
  if (!midnight) return flakes;

  const finale = now >= finaleAt && now < finaleAt + 30_000;
  const celebrating = spotlight ? now >= finaleAt : !next && now >= midnight;
  const local = now < midnight;
  const target = spotlight ? finaleAt : local ? midnight : (next?.time ?? now);
  const seconds = Math.max(0, Math.ceil((target - now) / 1000));
  const showEnd = finale
    ? finaleAt + 30_000
    : current
      ? current.time + 10_000
      : 0;
  const digits = (text: string) =>
    Array.from(text, (digit, index) => (
      <span
        key={index}
        className={digit === ":" ? "new-year-separator" : undefined}
      >
        {digit}
      </span>
    ));
  const city = next ?? current;
  const cityTime =
    local && next ? clockText(Math.ceil((next.time - now) / 1000)) : "";
  // Keep the two clock rings on the listener's hour even after local midnight.
  const hourEnd = midnight + (Math.floor((now - midnight) / hour) + 1) * hour;
  const minuteEnd = now + ((hourEnd - now) % 60_000 || 60_000);
  const cityEnd = next && next.time < hourEnd ? next.time : undefined;
  const cityStart = Math.max(
    hourEnd - hour,
    schedule[nextIndex - 1]?.time ?? 0,
  );
  return (
    <>
      {flakes}
      {showClock && (
        <div
          ref={clockRef}
          className="lyrics-new-year-countdown"
          role="timer"
          data-spotlight={spotlight || undefined}
          data-countdown-exit={exiting || undefined}
          data-motion={!reduceMotion || undefined}
          data-midnight={celebrating || undefined}
        >
          <div className="new-year-dial" aria-hidden="true">
            <svg className="new-year-ring" viewBox="0 0 100 100" fill="none">
              {spotlight ? (
                <CountdownRing
                  kind="finale"
                  end={finaleAt}
                  now={celebrating ? finaleAt - 10_000 : now}
                  duration={10_000}
                  motion={!reduceMotion && !celebrating}
                />
              ) : (
                <>
                  <CountdownRing
                    kind="hour"
                    end={hourEnd}
                    now={now}
                    duration={hour}
                    motion={!reduceMotion}
                  />
                  <CountdownRing
                    kind="minute"
                    end={minuteEnd}
                    now={now}
                    duration={60_000}
                    motion={!reduceMotion}
                  />
                  {cityEnd && (
                    <CountdownRing
                      kind="city"
                      end={cityEnd}
                      now={now}
                      duration={cityEnd - cityStart}
                      motion={!reduceMotion}
                    />
                  )}
                </>
              )}
            </svg>
            {!spotlight && <MicVocal strokeWidth={1.8} />}
          </div>
          <div className="new-year-face">
            <span>
              {celebrating
                ? "Happy New Year!"
                : local || spotlight
                  ? `New Year ${year}`
                  : "World countdown"}
            </span>
            <strong key={spotlight ? seconds : "clock"}>
              {celebrating
                ? year
                : spotlight
                  ? seconds
                  : digits(clockText(seconds))}
            </strong>
          </div>
          {!spotlight && city && (
            <div className="new-year-cities">
              <span>{next ? "Up next" : "Now celebrating"}</span>
              {city.places.map(({ name, Flag }) => (
                <span key={name}>
                  {Flag && <Flag aria-hidden="true" />}
                  {name}
                </span>
              ))}
              {cityTime && (
                <time data-off-hour={cityEnd ? true : undefined}>
                  {digits(cityTime)}
                </time>
              )}
            </div>
          )}
        </div>
      )}
      {fireworks && !reduceMotion && showEnd > now && (
        <NewYearFireworks
          finale={finale}
          ends={showEnd}
          volume={fireworkVolume}
          playerVolume={playerVolume}
        />
      )}
    </>
  );
}
