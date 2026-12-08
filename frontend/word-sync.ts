import type { Line, Lyrics } from "./types";
import * as engine from "./lyric-engine";
import {
  romanizedLyrics,
  withReadings,
  type RomanizeOptions,
} from "./romanization";

// Experimental word sync runs in the lyric engine (crates/lyric-engine,
// word_sync.rs); lyrics cross as JSON so unknown fields pass through, and
// an empty answer means nothing changed.

type Unit = { text: string; partOfWord: boolean };

const through = (change: (json: string) => string) => (lyrics: Lyrics) => {
  const changed = change(JSON.stringify(lyrics));
  return changed ? (JSON.parse(changed) as Lyrics) : lyrics;
};

/** Splits text into timed units: words, hyphen parts and CJK words. */
export const splitUnits = (text: string): Unit[] =>
  JSON.parse(engine.splitUnits(text));

/** Splits [start, end) in proportion to weights; the last part ends at end. */
export function distribute(start: number, end: number, weights: number[]) {
  const flat = engine.distribute(start, end, Float64Array.from(weights));
  return weights.map((_, index) => ({
    start: flat[index * 2],
    end: flat[index * 2 + 1],
  }));
}

export const effectiveLineEnd = (lines: Line[], index: number) =>
  engine.effectiveLineEnd(JSON.stringify(lines), index);

/** Untimed words need either authored line timing or a valid track duration. */
export const needsWordSync = (
  lyrics: Lyrics | null | undefined,
  durationMs = 0,
) => !!lyrics && engine.needsWordSync(JSON.stringify(lyrics), durationMs);

/** Converts line-synced or static lyrics to estimated word timing. */
export const convertToWordSync = (lyrics: Lyrics, durationMs = 0) =>
  through((json) => engine.convertToWordSync(json, durationMs))(lyrics);

export const splitMergedWords = through(engine.splitMergedWords);
export const extractBracketBacking = through(engine.extractBracketBacking);

const cache = new WeakMap<Lyrics, { durationMs: number; lyrics: Lyrics }>();
/** Lyrics as displayed: converted when word sync is on and applies. */
export function displayLyrics<T extends Lyrics | null | undefined>(
  lyrics: T,
  wordSync: boolean,
  romanized: boolean | RomanizeOptions = false,
  durationMs = 0,
): T {
  if (lyrics && romanized) {
    const options = romanized === true ? {} : romanized;
    const read = romanizedLyrics(lyrics, options);
    lyrics = (options.below ? withReadings(lyrics, read) : read) as T;
  }
  if (!lyrics || !wordSync) return lyrics;
  // Static lyrics are timed from the duration; timed ones ignore it.
  const timingDuration = lyrics.synced ? 0 : durationMs;
  let shown = cache.get(lyrics);
  if (!shown || shown.durationMs !== timingDuration) {
    shown = {
      durationMs: timingDuration,
      lyrics: through((json) => engine.wordSyncDisplay(json, durationMs))(
        lyrics,
      ),
    };
    cache.set(lyrics, shown);
  }
  return shown.lyrics as T;
}
