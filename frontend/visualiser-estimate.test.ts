import { expect, test } from "vitest";
import type { SongAnalysis } from "./song-analysis";
import {
  ESTIMATED_BARS,
  estimateBars,
  lyricAccents,
} from "./visualiser-estimate";
import type { Lyrics } from "./types";

const segment = (start: number, loudness: number) => ({
  start,
  duration: 0.5,
  loudness_start: loudness - 12,
  loudness_max: loudness,
  loudness_max_time: 0.05,
  loudness_end: null,
  pitches: [1, 0.5, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
});
const analysis: SongAnalysis = {
  track: { duration: 4, tempo: 120 },
  beats: [0, 0.5, 1, 1.5].map((start) => ({ start, duration: 0.5 })),
  segments: [segment(0, -5), segment(0.5, -40), segment(1, -5)],
};
const total = (bars: number[]) => bars.reduce((sum, bar) => sum + bar, 0);

test("bars follow the song's loudness and stay in range", () => {
  const loud = estimateBars(analysis, 1.05);
  expect(loud).toHaveLength(ESTIMATED_BARS);
  expect(loud.every((bar) => bar >= 0 && bar <= 1)).toBe(true);
  expect(total(loud)).toBeGreaterThan(total(estimateBars(analysis, 0.55)) * 3);
});

test("the same moment always draws the same bars, and silence draws none", () => {
  expect(estimateBars(analysis, 0.2)).toEqual(estimateBars(analysis, 0.2));
  expect(total(estimateBars(analysis, 3))).toBe(0);
});

test("without an analysis a sung word still lifts the bars", () => {
  expect(total(estimateBars(undefined, 2, 2))).toBeGreaterThan(
    total(estimateBars(undefined, 2)),
  );
});

test("accents come from words, else lines, never unsynced lyrics", () => {
  const line = (start_ms: number, words: number[]) => ({
    start_ms,
    words: words.map((start_ms) => ({ start_ms })),
  });
  const lyrics = {
    synced: true,
    lines: [line(3000, []), line(1000, [1000, 1500])],
  } as unknown as Lyrics;
  expect(lyricAccents(lyrics).map(({ start }) => start)).toEqual([1, 1.5, 3]);
  expect(lyricAccents({ ...lyrics, synced: false })).toEqual([]);
});
