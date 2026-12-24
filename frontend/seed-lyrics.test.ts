import { expect, it } from "vitest";
import { estimateWordTimes } from "./seed-lyrics";
import { fromLyrics } from "./ttml-creator-model";
import type { Lyrics } from "./types";

const line = (text: string, start_ms: number, ttml_index?: number) => ({
  text,
  start_ms,
  end_ms: start_ms + 2000,
  words: [],
  background: false,
  opposite: false,
  translation: "",
  romanization: "",
  ...(ttml_index !== undefined && { ttml_index }),
});
const song = (lines: ReturnType<typeof line>[]) =>
  ({ source: "lyssna", synced: true, instrumental: false, lines }) as Lyrics;

it("gives each word of a line-synced song a time inside its line", () => {
  const lyrics = song([line("one two three", 1000), line("four five", 4000)]);
  const [first, second] = fromLyrics(estimateWordTimes(lyrics, 10_000), {
    estimated: true,
  });
  expect(first.lineTiming).toBeUndefined();
  expect(first.units.map((unit) => unit.text)).toEqual(["one", "two", "three"]);
  for (const [{ units }, start, end] of [
    [first, 1000, 3000],
    [second, 4000, 6000],
  ] as const)
    for (const unit of units) {
      expect(unit.start).toBeGreaterThanOrEqual(start);
      expect(unit.end!).toBeGreaterThan(unit.start!);
      expect(unit.end).toBeLessThanOrEqual(end);
    }
});

it("keeps backing vocals beside their line and the file's line order", () => {
  const lyrics = song([
    line("sung second (echo)", 5000, 1),
    line("sung first", 1000, 0),
  ]);
  const lines = fromLyrics(estimateWordTimes(lyrics, 10_000), {
    estimated: true,
  });
  expect(lines[0].units[0].text).toBe("sung");
  expect(lines[0].units[1].text).toBe("first");
  expect(lines.at(-1)!.background).toBe(true);
});

it("leaves untimed lyrics alone", () => {
  const lyrics = { ...song([line("one two", 0)]), synced: false };
  expect(estimateWordTimes(lyrics, 10_000)).toBe(lyrics);
});
