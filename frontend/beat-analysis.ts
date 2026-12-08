import * as engine from "./lyric-engine";
import type { TapFit, TempoCandidate } from "./beat-tempo";

// The tempo search runs in the lyric engine (crates/lyric-engine, tempo.rs).
export const minimumTempoMs = 5_000;

export type Onset = { at: number; strength: number };
export type TempoAnalysis = { candidates: TempoCandidate[]; audioMs: number };

const search = (flat: Float64Array, hint?: TapFit): TempoCandidate[] => {
  const found = engine.findTempos(
    flat,
    Float64Array.from(
      hint ? [hint.bpm, hint.anchorMs ?? Number.NaN, hint.errorBpm] : [],
    ),
  );
  const candidates: TempoCandidate[] = [];
  for (let index = 0; index + 2 < found.length; index += 3)
    candidates.push({
      bpm: found[index],
      offsetMs: found[index + 1],
      fitness: found[index + 2],
    });
  return candidates;
};

/** Tempos that fit the onsets the backend found, given as time, strength pairs. */
export const analyseOnsets = (
  flat: readonly number[],
  audioMs: number,
  hint?: TapFit,
): TempoAnalysis => ({
  candidates: search(Float64Array.from(flat.slice(0, flat.length & ~1)), hint),
  audioMs,
});

export const findTempos = (onsets: Onset[], hint?: TapFit) =>
  search(
    Float64Array.from(onsets.flatMap(({ at, strength }) => [at, strength])),
    hint,
  );
