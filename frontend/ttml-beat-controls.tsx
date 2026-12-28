import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AudioLines, Timer, X } from "lucide-react";
import { rpc } from "./bridge";
import { analyseOnsetsAsync, minimumTempoMs } from "./beat-analysis";
import {
  addTap,
  fitTaps,
  gridStep,
  MAX_BPM,
  MIN_BPM,
  type Beat,
  type BeatTap,
  type TapFit,
  type TempoCandidate,
} from "./beat-tempo";
import { formatTime } from "./ttml-creator-model";

export const MAX_BEAT_OFFSET = 3_600_000;

/** A beat as saved: rounded, with its offset kept within the song's reach. */
export const tidyBeat = (beat?: Beat): Beat | undefined =>
  beat && {
    bpm: Math.round(beat.bpm * 1000) / 1000,
    offsetMs: Math.max(
      -MAX_BEAT_OFFSET,
      Math.min(MAX_BEAT_OFFSET, Math.round(beat.offsetMs)),
    ),
  };

const BEATS_KEY = "lyssna.ttml-beats";
export const AUTO_BPM_KEY = "lyssna.ttml-auto-detect-bpm";

/** Each song's beat grid, kept between sessions. */
export function savedBeat(uri: string): Beat | undefined {
  try {
    const beat = JSON.parse(localStorage.getItem(BEATS_KEY) ?? "{}")[uri];
    return Number.isFinite(beat?.bpm) &&
      beat.bpm >= MIN_BPM &&
      beat.bpm <= MAX_BPM &&
      Number.isFinite(beat?.offsetMs)
      ? tidyBeat(beat)
      : undefined;
  } catch {
    return undefined;
  }
}

export function saveBeat(uri: string, beat?: Beat) {
  try {
    const all = JSON.parse(localStorage.getItem(BEATS_KEY) ?? "{}");
    if (beat) all[uri] = beat;
    else delete all[uri];
    localStorage.setItem(BEATS_KEY, JSON.stringify(all));
  } catch {
    // The grid still applies for this session.
  }
}

export async function findTempos(uri: string, audioId?: number, hint?: TapFit) {
  const { onsets, audioMs } = await rpc<{ onsets: number[]; audioMs: number }>(
    "track_onsets",
    { uri, audioId },
  );
  return analyseOnsetsAsync(onsets, audioMs, hint);
}

function NumberField({
  label,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label: string;
  value?: number;
  min?: number;
  max?: number;
  step: number;
  onCommit: (value: number) => void;
}) {
  const shown = value === undefined ? "" : String(value);
  return (
    <label>
      {label}
      <input
        key={value}
        type="number"
        step={step}
        min={min}
        max={max}
        defaultValue={value}
        onBlur={({ currentTarget: input }) => {
          const next = input.valueAsNumber;
          if (
            next !== value &&
            Number.isFinite(next) &&
            next >= (min ?? -Infinity) &&
            next <= (max ?? Infinity)
          )
            onCommit(next);
          else input.value = shown;
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") event.currentTarget.value = shown;
          if (event.key === "Enter" || event.key === "Escape")
            event.currentTarget.blur();
        }}
      />
    </label>
  );
}

export const BeatControls = memo(function BeatControls({
  uri,
  audioId,
  beat,
  onBeat,
  onPreview,
  read,
  playing,
  rate,
  snap,
  onSnap,
  divide,
  onDivide,
  ticking,
  onTick,
}: {
  uri: string;
  audioId?: number;
  beat?: Beat;
  onBeat: (beat: Beat | undefined) => void;
  onPreview: (beat: Beat | undefined) => void;
  /** The song's position, in the grid's own time. */
  read: (at?: number) => number;
  playing: boolean;
  rate: number;
  snap: boolean;
  /** Missing while Timing assistance decides snapping. */
  onSnap?: (next: boolean) => void;
  divide: number;
  onDivide: (next: number) => void;
  ticking: boolean;
  onTick: (next: boolean) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [taps, setTaps] = useState<BeatTap[]>([]);
  const [candidates, setCandidates] = useState<TempoCandidate[]>([]);
  const [picked, setPicked] = useState<Beat>();
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState("");
  const request = useRef(0);
  const fit = fitTaps(taps);
  // In the top layer, so the lyric cells above can't cover it.
  useLayoutEffect(() => {
    const menu = panel.current;
    const button = trigger.current;
    if (!open || !menu || !button) return;
    const place = () => {
      const at = button.getBoundingClientRect();
      menu.style.right = `${Math.max(8, innerWidth - at.right)}px`;
      menu.style.bottom = `${innerHeight - at.top + 8}px`;
    };
    place();
    menu.showPopover?.();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [open]);
  useEffect(
    () => () => {
      request.current++;
      onPreview(undefined);
    },
    [onPreview],
  );
  useEffect(() => {
    setCandidates([]);
    setPicked(undefined);
    setTaps([]);
    setMessage("");
    onPreview(undefined);
  }, [uri, onPreview]);
  const preview = (value?: Beat) => {
    setPicked(value);
    onPreview(value);
  };
  const close = () => {
    request.current++;
    setSearching(false);
    setOpen(false);
    preview();
  };
  const apply = (value?: Beat) => {
    onBeat(value);
    preview();
  };
  const search = async (hint?: TapFit) => {
    const asked = ++request.current;
    setSearching(true);
    setMessage("");
    setCandidates([]);
    preview();
    try {
      const { candidates: found, audioMs } = await findTempos(
        uri,
        audioId,
        hint,
      );
      if (asked !== request.current) return;
      setCandidates(found);
      if (hint && found.length) preview(found[0]);
      if (!found.length)
        setMessage(
          audioMs < minimumTempoMs
            ? "Find BPM needs at least 5 seconds of audio."
            : hint
              ? "The audio doesn't confirm that tempo. You can still use your taps."
              : "Couldn't find a steady beat in this song.",
        );
    } catch (error) {
      if (asked === request.current)
        setMessage(
          typeof error === "string" ? error : "Couldn't analyze the audio.",
        );
    } finally {
      if (asked === request.current) setSearching(false);
    }
  };
  const shown = picked ?? beat;
  const tapped = fit && {
    bpm: fit.bpm,
    offsetMs: fit.anchorMs ?? beat?.offsetMs ?? read(),
  };
  const nudge = (change: Partial<Beat>) => {
    if (shown) apply({ ...shown, ...change });
  };
  return (
    <div className="ttml-spectrum-settings">
      <button
        ref={trigger}
        className={`ttml-spectrum-tool ttml-beat-tool${open || beat ? " on" : ""}`}
        aria-expanded={open}
        aria-label="Tempo and beat grid"
        title={beat ? `${beat.bpm} BPM` : "Tempo and beat grid"}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Timer size={15} />
        <span className="ttml-label">
          {beat ? `${Math.round(beat.bpm)} BPM` : "Tempo"}
        </span>
      </button>
      {open && (
        <div
          ref={panel}
          className="ttml-spectrum-menu ttml-beat-menu"
          popover="auto"
          role="dialog"
          aria-label="Tempo and beat grid"
          onToggle={(event) => {
            if ((event.nativeEvent as ToggleEvent).newState === "closed")
              close();
          }}
        >
          <div className="ttml-beat-header">
            <strong>Tempo and beat grid</strong>
            <button aria-label="Close tempo controls" onClick={close}>
              <X size={15} />
            </button>
          </div>
          <div className="ttml-beat-fields">
            <NumberField
              label="BPM"
              value={shown?.bpm}
              min={MIN_BPM}
              max={MAX_BPM}
              step={0.01}
              onCommit={(bpm) =>
                apply({ bpm, offsetMs: shown?.offsetMs ?? read() })
              }
            />
            <NumberField
              label="Beat at (ms)"
              value={shown && Math.round(shown.offsetMs)}
              step={1}
              min={-MAX_BEAT_OFFSET}
              max={MAX_BEAT_OFFSET}
              onCommit={(offsetMs) => nudge({ offsetMs })}
            />
            <label>
              Grid step
              <select
                value={divide}
                onChange={(event) => onDivide(Number(event.target.value))}
              >
                <option value={1}>Beat</option>
                <option value={2}>Half beat</option>
                <option value={3}>Triplet</option>
                <option value={4}>Quarter beat</option>
              </select>
            </label>
          </div>
          <div className="ttml-beat-actions">
            <button
              disabled={!shown}
              onClick={() => nudge({ offsetMs: read() })}
            >
              Beat here
            </button>
            <button
              disabled={!shown || shown.bpm / 2 < MIN_BPM}
              onClick={() => shown && nudge({ bpm: shown.bpm / 2 })}
            >
              Half BPM
            </button>
            <button
              disabled={!shown || shown.bpm * 2 > MAX_BPM}
              onClick={() => shown && nudge({ bpm: shown.bpm * 2 })}
            >
              Double BPM
            </button>
            {[-1, -0.5, 0.5, 1].map((beats) => (
              <button
                key={beats}
                disabled={!shown}
                title={`Move the grid ${Math.abs(beats)} beat ${beats < 0 ? "earlier" : "later"}`}
                onClick={() =>
                  shown &&
                  nudge({
                    offsetMs: shown.offsetMs + beats * gridStep(shown, 1),
                  })
                }
              >
                {beats > 0 ? "+" : ""}
                {beats} beat
              </button>
            ))}
            {[-10, 10].map((ms) => (
              <button
                key={ms}
                disabled={!shown}
                onClick={() =>
                  shown && nudge({ offsetMs: shown.offsetMs + ms })
                }
              >
                {ms > 0 ? "+" : ""}
                {ms} ms
              </button>
            ))}
          </div>
          <div className="ttml-beat-actions">
            <button
              className={snap ? "on" : ""}
              aria-pressed={snap}
              disabled={!onSnap}
              title={
                onSnap
                  ? "Hold Shift while dragging to skip snapping"
                  : "Controlled by Timing assistance in TTML Creator settings"
              }
              onClick={() => onSnap?.(!snap)}
            >
              Snap to grid
            </button>
            <button
              className={ticking ? "on" : ""}
              aria-pressed={ticking}
              title="Play a click on every beat"
              onClick={() => onTick(!ticking)}
            >
              Metronome
            </button>
            <button disabled={!beat} onClick={() => apply()}>
              Clear grid
            </button>
          </div>
          <div className="ttml-beat-actions">
            <button
              onClick={(event) => {
                const wall = event.timeStamp;
                const at = read(wall);
                setTaps((previous) =>
                  addTap(previous, {
                    at,
                    wall,
                    playing,
                    rate,
                  }),
                );
              }}
            >
              Tap tempo
            </button>
            <button disabled={!tapped} onClick={() => tapped && apply(tapped)}>
              Use taps{fit ? ` (${fit.bpm} BPM)` : ""}
            </button>
            <button disabled={!taps.length} onClick={() => setTaps([])}>
              Reset taps
            </button>
            <button
              disabled={!fit || searching}
              onClick={() => void search(fit ?? undefined)}
            >
              Refine taps
            </button>
          </div>
          <div className="ttml-beat-actions">
            <button
              disabled={searching}
              title="Find tempos that fit the song"
              onClick={() => void search()}
            >
              <AudioLines size={14} /> {searching ? "Finding BPM…" : "Find BPM"}
            </button>
            <button disabled={!picked} onClick={() => apply(picked)}>
              Apply preview
            </button>
          </div>
          {message && <small role="status">{message}</small>}
          {candidates.length > 0 && (
            <div className="ttml-beat-candidates" aria-label="BPM candidates">
              {candidates.map((candidate) => (
                <button
                  key={candidate.bpm}
                  className={picked === candidate ? "on" : ""}
                  aria-pressed={picked === candidate}
                  onClick={() => preview(candidate)}
                >
                  {candidate.bpm} BPM{" "}
                  <small>
                    {candidate.offsetMs < 0 ? "-" : ""}
                    {formatTime(Math.abs(candidate.offsetMs))} ·{" "}
                    {Math.round(candidate.fitness * 100)}%
                  </small>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
