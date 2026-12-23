import { diffLines } from "./review-api";
import type { Line, Lyrics, Word } from "./types";

export type SyncChange =
  | "Sections"
  | "Syllables"
  | "Timing"
  | "Lyrics"
  | "Singers"
  | "Background vocals"
  | "Translations"
  | "Romanization";
export interface SyncRow {
  before?: Line;
  after?: Line;
  changes: SyncChange[];
  /** Words, by position, whose syllables are cut elsewhere. */
  splits: Set<number>;
  /** Words, by position, that start or end at another time. */
  times: Set<number>;
}
export interface SyncDiff {
  rows: SyncRow[];
  counts: Map<SyncChange, number>;
  /** A move every line shares, left out of the timing changes. */
  shift: number;
}

export const sectionHeading = (line: Line) =>
  [line.section, line.section_singer].filter(Boolean).join(" - ");
const moved = (a: number, b: number) => Math.abs(a - b) > 1;
const bare = (text: string) => text.replace(/[\p{P}\s]/gu, "");

/** A line's timed pieces, gathered into the words they spell. */
export function wordGroups(line: Line): Word[][] {
  const groups: Word[][] = [];
  let space = true;
  for (const part of line.words) {
    if (!part.text.trim()) {
      space ||= /\s/u.test(part.text);
      continue;
    }
    if (space || /^\s/u.test(part.text)) groups.push([]);
    groups[groups.length - 1].push(part);
    space = /\s$/u.test(part.text);
  }
  return groups;
}

const cuts = (parts: Word[]) =>
  parts
    .slice(0, -1)
    .map((part) => part.text.trim().length)
    .join(",");
export const voiceOf = (line: Line, part: Word) =>
  part.sung_by ?? line.sung_by ?? "first";

function vocals(line: Line) {
  const runs: { singer: string; start: number }[] = [];
  let offset = 0;
  for (const part of line.words) {
    const length = bare(part.text).length;
    if (!length) continue;
    const singer = voiceOf(line, part);
    if (runs[runs.length - 1]?.singer !== singer)
      runs.push({ singer, start: offset });
    offset += length;
  }
  return JSON.stringify([line.opposite, line.voice_colors ?? null, runs]);
}

/** Undoes the shift a linked video's offset put on the times. */
export function withoutOffset(lyrics: Lyrics): Lyrics {
  const offset = lyrics.offset_ms ?? 0;
  if (!offset) return lyrics;
  const shifted = <T extends { start_ms: number; end_ms: number }>(at: T) => ({
    ...at,
    start_ms: at.start_ms - offset,
    end_ms: at.end_ms - offset,
  });
  return {
    ...lyrics,
    offset_ms: 0,
    lines: lyrics.lines.map((line) => ({
      ...shifted(line),
      words: line.words.map(shifted),
    })),
  };
}

/** Undefined when `apple` lyrics kept none of Apple's timing: a full retime
 *  has nothing of Apple's left to compare with. */
export function compareSyncs(
  base: Lyrics,
  head: Lyrics,
  apple = false,
): SyncDiff | undefined {
  const before = base.lines;
  const after = head.lines;
  if (before.length * after.length > 4_000_000)
    throw new Error("Too many lines to compare");
  const key = (line: Line) => ({ text: bare(line.text) || line.text });
  let i = 0;
  let j = 0;
  const rows: SyncRow[] = diffLines(before.map(key), after.map(key)).map(
    ({ kind }) => ({
      before: kind === "added" ? undefined : before[i++],
      after: kind === "removed" ? undefined : after[j++],
      changes: [],
      splits: new Set(),
      times: new Set(),
    }),
  );
  const deltas = rows
    .flatMap(({ before: a, after: b }) =>
      a && b ? [b.start_ms - a.start_ms] : [],
    )
    .sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)];
  const shift =
    deltas.length >= 4 &&
    moved(median, 0) &&
    deltas.filter((delta) => !moved(delta, median)).length >=
      deltas.length * 0.8
      ? median
      : 0;
  const counts = new Map<SyncChange, number>();
  const kept = (a: number, b: number) => Math.abs(a + shift - b) <= 50;
  let retained = false;
  let matched = 0;
  for (const { before: a, after: b, changes, splits, times } of rows) {
    if (!a || !b) {
      const only = (a ?? b)!;
      changes.push(only.background ? "Background vocals" : "Lyrics");
      if (only.section) changes.push("Sections");
    } else {
      matched++;
      if (a.text !== b.text)
        changes.push(
          a.background && b.background ? "Background vocals" : "Lyrics",
        );
      if (sectionHeading(a) !== sectionHeading(b)) changes.push("Sections");
      if (a.background !== b.background) changes.push("Background vocals");
      if (vocals(a) !== vocals(b)) changes.push("Singers");
      if (a.translation.trim() !== b.translation.trim())
        changes.push("Translations");
      if (a.romanization.trim() !== b.romanization.trim())
        changes.push("Romanization");
      const old = wordGroups(a);
      const next = wordGroups(b);
      retained ||= kept(a.start_ms, b.start_ms);
      for (let k = 0; k < Math.max(old.length, next.length); k++) {
        const left = old[k];
        const right = next[k];
        if (!left || !right) {
          times.add(k);
          continue;
        }
        const split = cuts(left) !== cuts(right);
        if (split) splits.add(k);
        retained ||= kept(left[0].start_ms, right[0].start_ms);
        // A new cut brings new inner edges; only the word's own ends count.
        if (
          moved(left[0].start_ms + shift, right[0].start_ms) ||
          moved(
            left[left.length - 1].end_ms + shift,
            right[right.length - 1].end_ms,
          ) ||
          (!split &&
            left.some(
              (part, at) =>
                moved(part.start_ms + shift, right[at].start_ms) ||
                moved(part.end_ms + shift, right[at].end_ms),
            ))
        )
          times.add(k);
      }
      if (splits.size) changes.push("Syllables");
      if (
        times.size ||
        moved(a.start_ms + shift, b.start_ms) ||
        moved(a.end_ms + shift, b.end_ms)
      )
        changes.push("Timing");
    }
    for (const change of changes)
      counts.set(change, (counts.get(change) ?? 0) + 1);
  }
  if (apple && matched && !retained) return undefined;
  return { rows, counts, shift };
}

export const wordTimed = (lyrics: Lyrics) =>
  lyrics.synced &&
  !lyrics.estimated_words &&
  !lyrics.estimated_lines &&
  lyrics.lines.some((line) => line.words.length > 0);
