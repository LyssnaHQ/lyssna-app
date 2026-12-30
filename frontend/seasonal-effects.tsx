import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { countdownAudio } from "./countdown-audio";
import {
  loudness,
  onWindowShown,
  volumeDuck,
  windowShown,
} from "./volume-duck";
import { useCountdownPlacement } from "./countdown-placement";
import { NewYearFireworks } from "./new-year-fireworks";
import { NewYearEmbers } from "./new-year-embers";
import { LyricsSnowfall } from "./lyrics-snowfall";
import { useNewYear, type SeasonalSettings } from "./new-year";
import type { Line } from "./types";
import { worldMidnights } from "./world-midnights";

/** How long the fireworks run: at a full celebration, and for other cities. */
const finaleMs = 12_000;
const cityMs = 5000;

function clockText(seconds: number) {
  return [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

/** One place of the clock. The old digit drops out as the new one drops in. */
function Digit({ value }: { value: string }) {
  const [shown, setShown] = useState({ value, last: "" });
  if (shown.value !== value) setShown({ value, last: shown.value });
  return (
    <span className="new-year-digit">
      <span key={value} data-roll={shown.last ? "in" : undefined}>
        {value}
      </span>
      {shown.last && (
        <span key={"last" + shown.last + value} data-roll="out">
          {shown.last}
        </span>
      )}
    </span>
  );
}

/** Midnight's way around the world: a mark for every time zone's New Year,
 *  lit once it has passed, with the listener's own standing taller. */
function WorldLine({
  schedule,
  home,
  now,
}: {
  schedule: { time: number }[];
  home: number;
  now: number;
}) {
  const first = schedule[0]?.time ?? 0;
  const span = (schedule.at(-1)?.time ?? 0) - first;
  if (!span) return null;
  const at = (time: number) =>
    `${Math.min(100, Math.max(0, ((time - first) / span) * 100))}%`;
  return (
    <span
      className="new-year-world"
      aria-hidden="true"
      style={{ "--world-now": at(now) } as CSSProperties}
    >
      {schedule.map(({ time }) => (
        <i
          key={time}
          data-passed={time <= now || undefined}
          data-home={Math.abs(time - home) < 60_000 || undefined}
          style={{ left: at(time) }}
        />
      ))}
      <b />
    </span>
  );
}

function Clock({ seconds }: { seconds: number }) {
  const text = clockText(seconds);
  const leading = text.search(/[1-9]/);
  return (
    <span className="new-year-clock">
      {Array.from(text, (character, index) => (
        <span
          key={index}
          data-idle={leading < 0 || index < leading || undefined}
          className={character === ":" ? "new-year-colon" : undefined}
        >
          {character === ":" ? ":" : <Digit value={character} />}
        </span>
      ))}
    </span>
  );
}

/** Outlines of the number that ring outwards. Fonts build digits from pieces
 *  that overlap, and a plain text stroke traces every piece, so the filled
 *  digit is cut out to leave only its edge. */
function Echoes({ text }: { text: string }) {
  const id = useId();
  const digits = {
    x: "50%",
    y: "50%",
    textAnchor: "middle",
    dominantBaseline: "central",
  } as const;
  return [0, 1].map((ring) => (
    <svg key={ring} className="new-year-echo" aria-hidden="true">
      <mask
        id={id + ring}
        maskUnits="userSpaceOnUse"
        x="-50%"
        y="-50%"
        width="200%"
        height="200%"
      >
        <rect x="-50%" y="-50%" width="200%" height="200%" fill="#fff" />
        <text {...digits} fill="#000">
          {text}
        </text>
      </mask>
      <g mask={`url(#${id + ring})`}>
        <text {...digits} className="new-year-echo-edge">
          {text}
        </text>
      </g>
    </svg>
  ));
}

// At the default 30%, puts the counting just under a loud song that has been
// turned down, and the cheer a little over it.
const CROWD_BOOST = 2.2;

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
  onVolume,
  elsewhere,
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
  onVolume: (percent: number) => void;
  /** Playing on another device, whose volume changes over the network. */
  elsewhere: boolean;
}) {
  const {
    countdown,
    fireworks,
    fireworkVolume,
    everyMidnight,
    lowerMusic,
    reduceMotion,
  } = settings;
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
      if (!windowShown()) return;
      let delay = Infinity;
      if (midnight && time < last + finaleMs) {
        if (countdown) delay = (((last - time) % 1000) + 1000) % 1000 || 1000;
        else {
          const duration = everyMidnight ? finaleMs : cityMs;
          const next = schedule.find((city) => city.time + duration > time);
          if (next)
            delay =
              (next.time > time ? next.time : next.time + duration) - time;
          for (const edge of [midnight, midnight + finaleMs]) {
            if (edge > time) delay = Math.min(delay, edge - time);
          }
        }
      }
      if (Number.isFinite(delay))
        timer = view.setTimeout(update, Math.min(delay, 60_000));
    }
    update();
    const stopShown = onWindowShown(update);
    return () => {
      view.clearTimeout(timer);
      stopShown();
    };
  }, [view, midnight, schedule, last, countdown, everyMidnight]);

  // Keep the same midnight through the greeting and finale even as the next city changes.
  const finaleAt = everyMidnight
    ? (schedule.find(
        (city) => now >= city.time - 11_000 && now < city.time + finaleMs,
      )?.time ?? midnight)
    : midnight;
  const spotlight = now >= finaleAt - 10_000 && now < finaleAt + 7000;
  const exiting = now >= finaleAt - 11_000 && now < finaleAt - 10_000;
  const next = schedule.find((city) => city.time > now);
  const current = schedule.find(
    (city) => city.time <= now && now < city.time + cityMs,
  );
  const shown = useSyncExternalStore(onWindowShown, windowShown);
  // From a second early, so the recording is ready for the first number.
  const counting =
    countdown &&
    !!midnight &&
    shown &&
    now >= finaleAt - 11_000 &&
    now < finaleAt + finaleMs;
  const player = useRef({ playerVolume, onVolume, elsewhere, playing });
  player.current = { playerVolume, onVolume, elsewhere, playing };
  // Effects keep the loudness the listener chose while the music is lower.
  const [effectsVolume] = useState(
    () => () =>
      loudness(
        volumeDuck.chosen === undefined
          ? player.current.playerVolume()
          : volumeDuck.chosen / 100,
      ),
  );
  const soundLevel = useRef(fireworkVolume);
  soundLevel.current = fireworkVolume;
  const audible = fireworkVolume > 0;
  useEffect(() => {
    if (!counting || !audible || Date.now() >= finaleAt) return;
    return countdownAudio(finaleAt, () =>
      Math.min(1, (CROWD_BOOST * effectsVolume() * soundLevel.current) / 100),
    );
  }, [counting, audible, finaleAt, effectsVolume]);
  const hushed =
    countdown &&
    lowerMusic &&
    !!midnight &&
    shown &&
    now >= finaleAt - 10_000 &&
    now < finaleAt + (fireworks && !reduceMotion ? finaleMs : 5000);
  useEffect(() => {
    if (!hushed || !player.current.playing || Date.now() >= finaleAt) return;
    const step = player.current.elsewhere ? 500 : 50;
    volumeDuck.lower(
      {
        read: () => player.current.playerVolume() * 100,
        send: (percent) => player.current.onVolume(percent),
      },
      step,
    );
    return () => volumeDuck.restore(step);
  }, [hushed, finaleAt]);
  const showClock =
    countdown && !!midnight && (!!next || !!current || spotlight);
  const clockRef = useCountdownPlacement(showClock && !spotlight, trackKey);
  const flakes = snowfall ? (
    <LyricsSnowfall
      key={trackKey}
      settings={settings}
      playing={playing}
      lines={lines}
      read={read}
      uri={elsewhere ? trackKey : undefined}
    />
  ) : null;
  if (!midnight) return flakes;

  const finale = now >= finaleAt && now < finaleAt + finaleMs;
  const celebrating = spotlight ? now >= finaleAt : !next && now >= midnight;
  const local = now < midnight;
  const target = spotlight ? finaleAt : local ? midnight : (next?.time ?? now);
  const seconds = Math.max(0, Math.ceil((target - now) / 1000));
  const showEnd = finale
    ? finaleAt + finaleMs
    : current
      ? current.time + cityMs
      : 0;
  const places = (next ?? current)?.places ?? [];
  const label = local
    ? `New Year ${year}`
    : next
      ? "Next New Year"
      : "Now celebrating";
  return (
    <>
      {flakes}
      {(spotlight || exiting) && showClock && (
        <div
          className="new-year-lights"
          data-motion={!reduceMotion || undefined}
          data-on={spotlight || undefined}
          data-leaving={now >= finaleAt + 6000 || undefined}
          aria-hidden="true"
        />
      )}
      {showClock && spotlight && !reduceMotion && (
        <NewYearEmbers key={`embers${finaleAt}`} at={finaleAt} />
      )}
      {showClock && spotlight && (
        <div
          key="finale"
          className="new-year-finale"
          role="timer"
          data-motion={!reduceMotion || undefined}
          data-midnight={celebrating || undefined}
          data-leaving={now >= finaleAt + 6000 || undefined}
        >
          <span className="new-year-greeting">
            {celebrating ? "Happy New Year" : `New Year ${year}`}
          </span>
          {celebrating ? (
            <strong aria-label={String(year)}>
              <Echoes text={String(year)} />
              {Array.from(String(year), (digit, index) => (
                <span
                  key={index}
                  aria-hidden="true"
                  style={{ animationDelay: `${index * 80}ms` }}
                >
                  {digit}
                </span>
              ))}
            </strong>
          ) : (
            <strong key={seconds}>
              <Echoes text={String(seconds)} />
              <span>{seconds}</span>
            </strong>
          )}
        </div>
      )}
      {showClock && !spotlight && (
        <div
          key="shade"
          className="new-year-shade"
          data-motion={!reduceMotion || undefined}
          data-leaving={exiting || undefined}
          aria-hidden="true"
        />
      )}
      {showClock && !spotlight && (
        <div
          key="clock"
          ref={clockRef}
          className="new-year-countdown"
          role="timer"
          data-motion={!reduceMotion || undefined}
          data-leaving={exiting || undefined}
        >
          <span className="new-year-label">{label}</span>
          {next && <Clock seconds={seconds} />}
          <WorldLine schedule={schedule} home={midnight} now={now} />
          {!!places.length && (
            <span className="new-year-next">
              {places.map(({ name, Flag }) => (
                <span key={name} className="new-year-place">
                  {Flag && <Flag aria-hidden="true" />}
                  <span>{name}</span>
                </span>
              ))}
              {local && next && (
                <time>{clockText(Math.ceil((next.time - now) / 1000))}</time>
              )}
            </span>
          )}
        </div>
      )}
      {fireworks && !reduceMotion && showEnd > now && (
        <NewYearFireworks
          finale={finale}
          ends={showEnd}
          volume={fireworkVolume}
          playerVolume={effectsVolume}
        />
      )}
    </>
  );
}
