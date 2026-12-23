import * as engine from "./lyric-engine";

export const MIN_BPM = 30;
export const MAX_BPM = 400;

export type Beat = { bpm: number; offsetMs: number };
export type TempoCandidate = Beat & { fitness: number };
export type BeatTap = {
  at: number;
  wall: number;
  playing: boolean;
  /** The playback speed, to tell a seek between taps from the song playing. */
  rate?: number;
};
/** How far the song may stray from the clock between taps before it seeked. */
const SEEK_MS = 250;
export type TapFit = { bpm: number; anchorMs: number | null; errorBpm: number };

export const gridStep = (beat: Beat, divide: number) =>
  60_000 / beat.bpm / divide;

export function snapTime(
  beat: Beat,
  divide: number,
  ms: number,
  offset: number,
  duration: number,
) {
  const step = gridStep(beat, divide);
  const anchor = beat.offsetMs + offset;
  const first = Math.ceil(-anchor / step);
  const last = Math.floor((duration - anchor) / step);
  if (first > last) return;
  const index = Math.max(
    first,
    Math.min(last, Math.round((ms - anchor) / step)),
  );
  return Math.round(anchor + index * step);
}

const tapTime = (tap: BeatTap) => (tap.playing ? tap.at : tap.wall);

export function addTap(
  taps: BeatTap[],
  tap: BeatTap,
  pauseMs = 2_500,
): BeatTap[] {
  if (!Number.isFinite(tap.wall) || !Number.isFinite(tapTime(tap))) return taps;
  const last = taps.at(-1);
  const advance = last ? tapTime(tap) - tapTime(last) : 0;
  const seeked =
    !!last &&
    tap.playing &&
    tap.rate !== undefined &&
    (tap.rate !== last.rate ||
      Math.abs(advance - (tap.wall - last.wall) * tap.rate) > SEEK_MS);
  return last &&
    !seeked &&
    tap.playing === last.playing &&
    tap.wall > last.wall &&
    tap.wall - last.wall <= pauseMs &&
    advance > 0 &&
    advance <= 2 * pauseMs
    ? [...taps.slice(-23), tap]
    : [tap];
}

/** Fitted in the lyric engine (crates/lyric-engine, tempo.rs). */
export function fitTaps(taps: BeatTap[]): TapFit | null {
  const fit = engine.fitTaps(
    Float64Array.from(
      taps.flatMap((tap) => [tap.at, tap.wall, tap.playing ? 1 : 0]),
    ),
  );
  if (fit.length < 3) return null;
  return {
    bpm: fit[0],
    anchorMs: Number.isNaN(fit[1]) ? null : fit[1],
    errorBpm: fit[2],
  };
}
