import { expect, test } from "vitest";
import { discographyQueue, type Songs } from "./discography-queue";
import type { Album, Track } from "./types";

const release = (id: string) =>
  ({ id, name: id, images: [] }) as unknown as Album;
const song = (uri: string, extra = {}) =>
  ({ uri, name: uri, artists: [], ...extra }) as unknown as Track;
const releases = [release("a"), release("b"), release("c")];
const page =
  (songs: Record<string, Track[]>) =>
  (id: string): Songs | undefined =>
    songs[id] && { tracks: songs[id], streams: {} };

test("plays the page in order from the clicked row, not its first copy", () => {
  const songs = page({
    a: [song("1")],
    b: [song("2"), song("1")],
    c: [song("3")],
  });
  expect(discographyQueue(releases, releases[1], 1, songs)).toEqual({
    uris: ["1", "2", "1", "3"],
    offset: 2,
  });
});

test("leaves out unplayable songs and releases that did not load", () => {
  const songs = page({
    a: [song("1", { unavailable: true }), song("2")],
    c: [song("3")],
  });
  expect(discographyQueue(releases, releases[2], 0, songs)).toEqual({
    uris: ["2", "3"],
    offset: 1,
  });
  expect(discographyQueue(releases, releases[0], 0, songs)).toBeUndefined();
});

test("a very long discography keeps the clicked song in the list", () => {
  const many = (name: string) =>
    Array.from({ length: 3000 }, (_, index) => song(`${name}${index}`));
  const songs = page({ a: many("a"), b: many("b"), c: many("c") });
  const queue = discographyQueue(releases, releases[2], 2999, songs)!;
  expect(queue.uris).toHaveLength(5000);
  expect(queue.uris[queue.offset]).toBe("c2999");
});
