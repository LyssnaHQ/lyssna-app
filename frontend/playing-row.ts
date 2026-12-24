import { playable, playedUri } from "./collection";
import type { Track } from "./types";

/** Which copy of a repeated song is playing. */
export interface PlayingRow {
  route: string;
  uri: string;
  track: Track;
  index: number;
}

function locate(row: PlayingRow, tracks: Track[]) {
  const index = tracks.indexOf(row.track);
  if (index >= 0) return index;
  return tracks[row.index] && playedUri(tracks[row.index]) === row.uri
    ? row.index
    : -1;
}

function neighbour(tracks: Track[], from: number, step: 1 | -1) {
  for (let count = 1; count < tracks.length; count++) {
    const index = (from + step * count + tracks.length * count) % tracks.length;
    if (playable(tracks[index])) return index;
  }
  return -1;
}

/** Follows the playing song through the listed songs. `index` is missing when
 *  the song is listed more than once and the playing copy is unknown. */
export function followPlaying(
  row: PlayingRow | undefined,
  route: string,
  tracks: Track[],
  uri: string | undefined,
  inOrder: boolean,
): { row?: PlayingRow; index?: number } {
  if (!uri) return { row };
  const from = row?.route === route ? locate(row, tracks) : -1;
  const at = (index: number) => ({
    row: { route, uri, track: tracks[index], index },
    index,
  });
  if (row?.uri === uri && from >= 0) return at(from);
  const first = tracks.findIndex((track) => playedUri(track) === uri);
  const kept = row?.uri === uri || row?.route === route ? row : undefined;
  if (first < 0) return { row: kept };
  if (!tracks.some((track, index) => index > first && playedUri(track) === uri))
    return row?.uri === uri && row.route !== route
      ? { row, index: first }
      : at(first);
  if (row?.uri === uri) return { row };
  if (from >= 0 && inOrder)
    for (const step of [1, -1] as const) {
      const index = neighbour(tracks, from, step);
      if (tracks[index] && playedUri(tracks[index]) === uri) return at(index);
    }
  return {};
}
