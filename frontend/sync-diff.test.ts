import { describe, expect, it } from "vitest";
import { compareSyncs, withoutOffset, wordGroups } from "./sync-diff";
import type { Line, Lyrics } from "./types";

const line = (text: string, start: number, more: Partial<Line> = {}): Line => ({
  text,
  start_ms: start,
  end_ms: start + 1000,
  translation: "",
  romanization: "",
  background: false,
  opposite: false,
  words: text.split(" ").map((word, at, all) => ({
    text: word + (at < all.length - 1 ? " " : ""),
    start_ms: start + at * 200,
    end_ms: start + at * 200 + 200,
  })),
  ...more,
});
const lyrics = (lines: Line[], more: Partial<Lyrics> = {}): Lyrics => ({
  lines,
  source: "lyssna",
  instrumental: false,
  synced: true,
  ...more,
});
const song = () =>
  ["one two", "three four", "five six", "seven eight"].map((text, at) =>
    line(text, at * 2000),
  );
const shifted = (lines: Line[], by: number) =>
  lines.map((each) => line(each.text, each.start_ms + by));

describe("compareSyncs", () => {
  it("finds nothing between equal syncs", () => {
    expect(compareSyncs(lyrics(song()), lyrics(song()))?.counts.size).toBe(0);
  });

  it("reports a shared shift instead of retimed lines", () => {
    const diff = compareSyncs(lyrics(song()), lyrics(shifted(song(), 120)));
    expect(diff?.shift).toBe(120);
    expect(diff?.counts.size).toBe(0);
  });

  it("names the word cut differently without calling it retimed", () => {
    const head = song();
    head[0].words = [
      { text: "o", start_ms: 0, end_ms: 90 },
      { text: "ne ", start_ms: 90, end_ms: 200 },
      head[0].words[1],
    ];
    const diff = compareSyncs(lyrics(song()), lyrics(head))!;
    expect([...diff.counts]).toEqual([["Syllables", 1]]);
    expect([...diff.rows[0].splits]).toEqual([0]);
    expect(wordGroups(head[0])).toHaveLength(2);
  });

  it("sees sections, singers, added and removed lines", () => {
    const head = song().slice(1);
    head[0].section = "Chorus";
    head[1].opposite = true;
    head.push(line("nine", 9000));
    expect(compareSyncs(lyrics(song()), lyrics(head))!.counts).toEqual(
      new Map([
        ["Lyrics", 2],
        ["Sections", 1],
        ["Singers", 1],
      ]),
    );
  });

  it("skips Apple Music once every time was redone", () => {
    const head = song().map((each, at) =>
      line(each.text, each.start_ms + 300 * (at + 1)),
    );
    expect(compareSyncs(lyrics(song()), lyrics(head), true)).toBeUndefined();
    expect(compareSyncs(lyrics(song()), lyrics(head))).toBeDefined();
  });

  it("takes a linked video's offset back off", () => {
    const back = withoutOffset(
      lyrics(shifted(song(), 1500), { offset_ms: 1500 }),
    );
    expect(compareSyncs(back, lyrics(song()))).toMatchObject({ shift: 0 });
    expect(back.lines[0].start_ms).toBe(0);
  });
});
