import { expect, it } from "vitest";
import { followPlaying } from "./playing-row";
import type { Track } from "./types";

const track = (uri: string, unavailable = false) =>
  ({ uri, name: uri, unavailable }) as unknown as Track;
const list = ["a", "b", "a", "c", "a"].map((uri) => track(uri));
const picked = (index: number) => ({
  route: "playlist:1",
  uri: list[index].uri,
  track: list[index],
  index,
});

it("marks only the copy that was picked", () => {
  expect(followPlaying(picked(2), "playlist:1", list, "a", true).index).toBe(2);
});
it("follows the list into the next copy and back", () => {
  const next = followPlaying(picked(3), "playlist:1", list, "a", true);
  expect(next.index).toBe(4);
  expect(
    followPlaying(picked(1), "playlist:1", list.slice(0, 2), "a", true).index,
  ).toBe(0);
  const gap = [track("b"), track("x", true), list[0], list[2]];
  expect(
    followPlaying(
      { route: "playlist:1", uri: "b", track: gap[0], index: 0 },
      "playlist:1",
      gap,
      "a",
      true,
    ).index,
  ).toBe(2);
});
it("does not guess a copy when it cannot know", () => {
  expect(followPlaying(undefined, "playlist:1", list, "a", true)).toEqual({});
  expect(followPlaying(picked(3), "playlist:1", list, "a", false)).toEqual({});
  expect(followPlaying(picked(3), "playlist:2", list, "a", true)).toEqual({});
});
it("keeps its place through a queued song, another page and a reload", () => {
  const queued = followPlaying(picked(3), "playlist:1", list, "z", true);
  expect(queued.index).toBeUndefined();
  expect(followPlaying(queued.row, "playlist:1", list, "a", true).index).toBe(4);
  const away = followPlaying(picked(2), "album:1", [track("a")], "a", true);
  expect(away.index).toBe(0);
  const reloaded = list.map((item) => ({ ...item }));
  expect(
    followPlaying(away.row, "playlist:1", reloaded, "a", true).index,
  ).toBe(2);
});
