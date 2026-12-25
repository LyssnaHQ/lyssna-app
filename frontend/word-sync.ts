import type { Line, Lyrics, Settings, Word } from "./types";
import * as engine from "./lyric-engine";
import { wordGroups } from "./lyric-motion";
import type { SongAnalysis } from "./song-analysis";
import { syllableGuide } from "./syllable-guide";
import {
  correctedSplit,
  correctIng,
  cutAt,
  fitSplitToTiming,
  learnedKey,
  readLearnedSplits,
  recutSplit,
  refineBeats,
  suggestSplit,
} from "./ttml-syllables";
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

export type SyllableMode = "off" | "estimated" | "all";
export const syllableMode = (
  settings: Pick<
    Settings,
    "experimental_word_sync" | "estimate_syllables" | "split_existing_words"
  >,
): SyllableMode =>
  !settings.experimental_word_sync
    ? "off"
    : settings.split_existing_words
      ? "all"
      : settings.estimate_syllables
        ? "estimated"
        : "off";

// Reuse suggestions across repeated choruses, but fit each occurrence to its own timing.
function splitPlaybackWords(lyrics: Lyrics): Lyrics {
  const learned = readLearnedSplits();
  const cache = new Map<string, number[]>();
  function divide(word: Word, parts: string[]): Word[] {
    if (parts.length === 1 && parts[0] === word.text.trim()) return [word];
    const { start_ms: start, end_ms: end } = word;
    const text = word.text.trim();
    const offset = word.text.indexOf(text);
    const texts = [...parts];
    texts[0] = word.text.slice(0, offset) + texts[0];
    texts[texts.length - 1] += word.text.slice(offset + text.length);
    const boundary = (i: number) =>
      start + Math.round(((end - start) * i) / texts.length);
    return texts.map((part, i) => ({
      ...word,
      text: part,
      start_ms: boundary(i),
      end_ms: boundary(i + 1),
    }));
  }
  function split(group: Word[]): Word[] {
    const word = group[0];
    const start = word.start_ms;
    const end = group.at(-1)!.end_ms;
    if (
      !(end - start >= syllableGuide().minSplit) ||
      group.some(
        (part, i) =>
          part.sung_by !== word.sung_by ||
          part.end_ms < part.start_ms ||
          (i > 0 && part.start_ms !== group[i - 1].end_ms),
      )
    )
      return group;
    const raw =
      group.length === 1 ? word.text : group.map((p) => p.text).join("");
    const text = raw.trim();
    if (!/[a-z]/i.test(text)) return group;
    let cuts = cache.get(text);
    if (!cuts) {
      cuts = suggestSplit(text, learned);
      cache.set(text, cuts);
    }
    if (group.length > 1) {
      const current = group.map((part) => part.text.trim());
      if (current.some((part) => !part)) return group;
      const corrected = correctedSplit(current, learned);
      if (corrected?.length === 1) return [{ ...word, text: raw, end_ms: end }];
      const beats = refineBeats(
        current,
        cuts,
        group.map((part) => ({ start: part.start_ms, end: part.end_ms })),
      );
      if (beats)
        return beats.some((parts) => parts.length > 1)
          ? group.flatMap((part, i) => divide(part, beats[i]))
          : group;
      // New cuts go inside each beat, unless the listener saved this word.
      if (!Array.isArray(learned[learnedKey(text)])) {
        const refined = group.flatMap((part) => split([part]));
        if (refined.length > group.length) return refined;
      }
      // Apple can place a consonant on the wrong beat. Move the text only,
      // retaining real timestamps even when the beats have unequal lengths.
      if (!/^[\p{P}\p{S}]*[a-z]+(?:['’][a-z]+)*[\p{P}\p{S}]*$/iu.test(text))
        return group;
      const replace = (part: Word, value: string) =>
        part.text.replace(/\S+/u, () => value);
      if (!corrected) {
        const before = group.at(-2)!;
        const last = group.at(-1)!;
        const fix = correctIng(
          {
            text: before.text.trim(),
            start: before.start_ms,
            end: before.end_ms,
          },
          { text: last.text.trim(), start: last.start_ms },
        );
        if (fix)
          return [
            ...group.slice(0, -2),
            {
              ...before,
              text: replace(before, fix.stem),
              end_ms: before.end_ms - fix.shift,
            },
            {
              ...last,
              text: replace(last, fix.consonant + last.text.trim()),
              start_ms: last.start_ms - fix.shift,
            },
          ];
      }
      const parts = corrected ?? recutSplit(current, cuts);
      if (parts === current || parts.length !== group.length) return group;
      return group.map((part, i) => ({
        ...part,
        text: replace(part, parts[i]),
      }));
    }
    if (!cuts.length) return group;
    const parts = cutAt(text, fitSplitToTiming(text, cuts, { start, end }));
    return parts.length < 2 ? group : divide(word, parts);
  }
  let changed = false;
  const lines = lyrics.lines.map((line) => {
    if (!line.words.length || line.romanization_words?.length || line.reading)
      return line;
    const groups = wordGroups(line.words);
    const result = groups.map(split);
    if (result.every((group, i) => group === groups[i])) return line;
    changed = true;
    return { ...line, words: result.flat() };
  });
  return changed
    ? {
        ...lyrics,
        lines,
        syllable_splits: !lyrics.estimated_words,
      }
    : lyrics;
}

// Opt providers in by source so Lyssna, Unison, local drafts and new
// providers keep their own boundaries.
const SPLIT_SOURCES = new Set([
  "apple_music",
  "aml",
  "lrcred",
  "lrc.red",
  "LRCLIB",
  "lrclib",
]);
function playbackSyllables(lyrics: Lyrics, mode: SyllableMode) {
  // Estimated timing has no authored syllables to keep, whatever the source.
  const eligible = SPLIT_SOURCES.has(lyrics.source) || lyrics.estimated_words;
  if (
    eligible &&
    lyrics.synced &&
    !lyrics.instrumental &&
    (mode === "all" || (mode === "estimated" && lyrics.estimated_words))
  )
    return splitPlaybackWords(lyrics);
  return lyrics;
}

const cache = new WeakMap<
  Lyrics,
  {
    durationMs: number;
    syllables: SyllableMode;
    analysis?: SongAnalysis;
    version: string;
    lyrics: Lyrics;
  }
>();
/** Lyrics as displayed: converted when word sync is on and applies. */
export function displayLyrics<T extends Lyrics | null | undefined>(
  lyrics: T,
  wordSync: boolean,
  romanized: boolean | RomanizeOptions = false,
  durationMs = 0,
  syllables: SyllableMode = "off",
  analysis?: SongAnalysis,
): T {
  if (lyrics && romanized) {
    const options = romanized === true ? {} : romanized;
    const read = romanizedLyrics(lyrics, options);
    // English syllables would misread romanized text.
    if (!options.below && read !== lyrics) syllables = "off";
    lyrics = (options.below ? withReadings(lyrics, read) : read) as T;
  }
  if (!lyrics || !wordSync) return lyrics;
  // Static lyrics are timed from the duration; timed ones ignore it.
  const timingDuration = lyrics.synced ? 0 : durationMs;
  let shown = cache.get(lyrics);
  if (
    !shown ||
    shown.durationMs !== timingDuration ||
    shown.syllables !== syllables ||
    shown.analysis !== analysis ||
    (syllables !== "off" && shown.version !== syllableGuide().version)
  ) {
    const timed = through((json) =>
      engine.wordSyncDisplay(
        json,
        durationMs,
        analysis && JSON.stringify(analysis),
      ),
    )(lyrics);
    shown = {
      durationMs: timingDuration,
      syllables,
      analysis,
      version: syllableGuide().version,
      lyrics: syllables === "off" ? timed : playbackSyllables(timed, syllables),
    };
    cache.set(lyrics, shown);
  }
  return shown.lyrics as T;
}
