import { expect, it } from "vitest";
import type { Lyrics } from "./types";
import {
  milestoneCount,
  milestonesPassed,
  middleStart,
  rankedArtists,
  storyHolds,
  sungStart,
  yearHeading,
  type WrappedStory,
} from "./wrapped";

const story = (id: string, extra: Partial<WrappedStory> = {}) =>
  ({
    id,
    label: "",
    lines: [],
    facts: [],
    songs: [],
    pictures: [],
    ...extra,
  }) as WrappedStory;

it("holds at the end of a section and on the last story", () => {
  const stories = [
    story("intro-1"),
    story("top-songs-1"),
    story("top-songs-2"),
    story("genres-1"),
    story("summary-1"),
    story("outro"),
  ];
  expect(stories.map((_, at) => storyHolds(stories, at))).toEqual([
    false,
    false,
    true,
    false,
    true,
    true,
  ]);
});

it("rests at each milestone the minutes pass", () => {
  expect(milestoneCount(2_100, 0)).toEqual({ shown: 0, done: false });
  expect(milestoneCount(2_100, 800)).toEqual({ shown: 500, done: false });
  expect(milestoneCount(2_100, 2_000).shown).toBe(2_000);
  expect(milestoneCount(2_100, 9_000)).toEqual({ shown: 2_100, done: true });
  expect(milestoneCount(500, 720)).toEqual({ shown: 500, done: true });
  expect([499, 500, 2_100, 85_910].map(milestonesPassed)).toEqual([0, 1, 2, 4]);
});

it("starts an unmatched song in its middle, at the same place each time", () => {
  const start = middleStart("spotify:track:abc", 200_000)!;
  expect(start).toBeGreaterThanOrEqual(70_000);
  expect(start).toBeLessThanOrEqual(130_000);
  expect(middleStart("spotify:track:abc", 200_000)).toBe(start);
  expect(middleStart("spotify:track:abc")).toBeNull();
});

it("moves a start in an instrumental stretch to the next sung line", () => {
  const word = (text: string, start_ms: number, end_ms: number) => ({
    start_ms,
    text,
    words: [{ text, start_ms, end_ms }],
  });
  const lyrics = {
    synced: true,
    lines: [word("One", 10_000, 12_000), word("Two", 60_000, 62_000)],
  } as unknown as Lyrics;
  expect(sungStart(lyrics, 30_000, 120_000)).toBe(60_000);
  expect(sungStart(lyrics, 11_000, 120_000)).toBe(11_000);
  expect(sungStart(undefined, 30_000)).toBe(30_000);
});

it("ranks artists by their cards, up to the first missing place", () => {
  const cards = [3, 1, 2, 5].map((rank) => ({ name: `A${rank}`, rank }));
  expect(rankedArtists([story("a"), story("b", { cards })])).toEqual([
    "A1",
    "A2",
    "A3",
  ]);
});

it("counts the time machine's heading on with the year", () => {
  expect(yearHeading("Your first year on Spotify", 2)).toBe(
    "Your third year on Spotify",
  );
  expect(yearHeading("First year", 1)).toBe("Second year");
  expect(yearHeading("Your first song", 3)).toBe("Your first song");
});
