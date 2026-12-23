import { describe, expect, it } from "vitest";
import type { Line, Lyrics } from "./types";
import { filterWords } from "./word-filter";

const song = (...texts: string[]) =>
  ({
    lines: texts.map((text, index) => ({
      text,
      start_ms: index * 1000,
      end_ms: index * 1000 + 900,
      words: [],
      section: "chorus",
    })) as unknown as Line[],
  }) as Lyrics;
const styled = (...texts: string[]) =>
  filterWords(song(...texts), "sentence").lines.map((line) => line.text);

describe("sentence case", () => {
  it("fixes lowercase, shouted and title case songs, names included", () => {
    expect(
      styled("i miss new york, don't you?", "'til monday. we said"),
    ).toEqual(["I miss New York, don't you?", "'Til Monday. We said"]);
    expect(styled("I LOVE YOU")).toEqual(["I love you"]);
    expect(styled("Walking Down The Empty Road")).toEqual([
      "Walking down the empty road",
    ]);
  });
  it("leaves songs with their own capitals, and section names", () => {
    const cased = song("Hello there", "How are you");
    expect(filterWords(cased, "sentence")).toBe(cased);
    expect(filterWords(song("hello"), "sentence").lines[0].section).toBe(
      "chorus",
    );
  });
  it("keeps every timed syllable's length", () => {
    const lyrics = song("hello paris");
    lyrics.lines[0].words = ["hel", "lo ", "pa", "ris"].map((text, index) => ({
      text,
      start_ms: index,
      end_ms: index + 1,
    }));
    expect(
      filterWords(lyrics, "sentence").lines[0].words.map(({ text }) => text),
    ).toEqual(["Hel", "lo ", "Pa", "ris"]);
  });
});
