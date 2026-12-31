import { rpc } from "./bridge";
import { collectionQueue } from "./collection";
import type { Album, Track } from "./types";

export type Songs = { tracks: Track[]; streams: Record<string, number> };
export type SongQueue = { uris: string[]; offset: number };

/** Songs already loaded, by release, so returning to a discography is
 *  instant. Bounded: the oldest entries go first. */
const loaded = new Map<string, Songs>();
const loading = new Map<string, Promise<Songs>>();
const KEPT_RELEASES = 1000;
/** Other Spotify devices refuse longer lists. */
const LONGEST_QUEUE = 5000;

export const releaseId = (release: Album) =>
  release.id || release.uri?.split(":")[2] || "";
export const loadedSongs = (id: string) => loaded.get(id);

export function releaseSongs(id: string): Promise<Songs> {
  const known = loaded.get(id);
  if (known) return Promise.resolve(known);
  const running = loading.get(id);
  if (running) return running;
  const request = rpc<[Track[], Record<string, number>]>("release_tracks", {
    id,
  })
    .then(([tracks, streams]) => {
      const songs = { tracks, streams };
      loaded.set(id, songs);
      if (loaded.size > KEPT_RELEASES)
        loaded.delete(loaded.keys().next().value!);
      return songs;
    })
    .finally(() => loading.delete(id));
  loading.set(id, request);
  return request;
}

/** Loads every release, a few at a time. One that fails is left out. */
export async function loadReleases(
  releases: Album[],
  atOnce: number,
  wanted: () => boolean = () => true,
) {
  let next = 0;
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      while (next < releases.length && wanted()) {
        const id = releaseId(releases[next++]);
        if (id) await releaseSongs(id).catch(() => {});
      }
    }),
  );
}

/** Every song on the page in order, starting at `row` of `release`. The same
 *  song can be on several releases, so the clicked row is found by place. */
export function discographyQueue(
  releases: Album[],
  release: Album,
  row: number,
  songs: (id: string) => Songs | undefined = loadedSongs,
): SongQueue | undefined {
  const tracks: Track[] = [];
  let clicked = -1;
  for (const item of releases) {
    if (item === release) clicked = tracks.length + row;
    tracks.push(...(songs(releaseId(item))?.tracks ?? []));
  }
  const track = tracks[clicked];
  const queue = track && collectionQueue(tracks, track, clicked);
  if (!queue || queue.uris.length <= LONGEST_QUEUE) return queue;
  const start = Math.min(queue.offset, queue.uris.length - LONGEST_QUEUE);
  return {
    uris: queue.uris.slice(start, start + LONGEST_QUEUE),
    offset: queue.offset - start,
  };
}

/** As `discographyQueue`, once the page's songs are in. A slow release does
 *  not hold the music back for long. */
export async function loadDiscographyQueue(
  releases: Album[],
  release: Album,
  row: number,
) {
  let waiting = true;
  await Promise.race([
    loadReleases(releases, 8, () => waiting),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  waiting = false;
  return discographyQueue(releases, release, row);
}
