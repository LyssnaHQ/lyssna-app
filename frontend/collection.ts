import * as engine from "./lyric-engine";
import type { PlayerRequest, Track, TrackFacts } from "./types";
export interface SongFilters {
  query: string;
  genre: string;
  age: string;
  /** Song length band, from `LENGTHS`. */
  length?: string;
  sort: string;
  /** Orders the Random sort; a new one reshuffles. */
  seed?: number;
}
/** Spotify can play it, or it is a local song found on this computer. */
export function playable(track: Track) {
  return (
    !!track.stand_in ||
    ((!track.is_local || !!track.on_disk) && !track.unavailable)
  );
}
/** What plays for a row: the song, or the local file standing in for it. */
export const playedUri = (track: Track) => track.stand_in?.uri ?? track.uri;
/** The radio YouTube Music makes from a song, or nothing for Spotify songs
 * and the uploads and podcasts it makes none for. */
export function songRadio(track: Track): PlayerRequest | undefined {
  const uri = playedUri(track);
  const id = uri.match(/^ytm:track:([A-Za-z0-9_-]{11})$/)?.[1];
  if (
    !id ||
    track.ytm_video_type === "MUSIC_UPLOADED" ||
    track.ytm_video_type === "PODCAST_EPISODE"
  )
    return;
  return { command: "play_context", context: `ytm:playlist:RDAMVM${id}`, uri };
}
/** The radio YouTube Music makes from an artist, album or playlist. Its mixes
 * (RD) are radios already, and Liked Music and saved episodes have none. */
export function contextRadio(context: string): PlayerRequest | undefined {
  if (
    /^ytm:(artist|album):./.test(context) ||
    /^ytm:playlist:(?!RD|LM$|SE$)./.test(context)
  )
    return { command: "radio", context };
}
export function collectionQueue(
  tracks: Track[],
  selected: Track,
  index?: number,
) {
  if (!playable(selected)) return;
  let clicked =
    index !== undefined && tracks[index]?.uri === selected.uri
      ? index
      : tracks.indexOf(selected);
  if (clicked < 0)
    clicked = tracks.findIndex((track) => track.uri === selected.uri);
  if (clicked < 0) return;
  const rows = tracks
    .map((track, position) => ({ track, position }))
    .filter(({ track }) => playable(track));
  return {
    uris: rows.map(({ track }) => playedUri(track)),
    offset: rows.findIndex(({ position }) => position === clicked),
  };
}
/**
 * Spotify's "Date added" text: relative under four weeks ("3 days ago"),
 * otherwise the date ("Mar 13, 2024"). Empty when unknown.
 */
const ADDED_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function addedLabel(added: string | undefined, now = Date.now()) {
  const time = Date.parse(added || "");
  if (!Number.isFinite(time)) return "";
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  const units: [number, string][] = [
    [60, "second"],
    [60, "minute"],
    [24, "hour"],
    [7, "day"],
    [4, "week"],
  ];
  let value = seconds;
  for (const [size, unit] of units) {
    if (value < size) return `${value} ${unit}${value === 1 ? "" : "s"} ago`;
    value = Math.floor(value / size);
  }
  return ADDED_DATE_FORMAT.format(time);
}
const MINUTE = 60000;
export const LENGTHS: Record<string, [number, number]> = {
  under3: [0, 3 * MINUTE],
  "3to5": [3 * MINUTE, 5 * MINUTE],
  "5to10": [5 * MINUTE, 10 * MINUTE],
  over10: [10 * MINUTE, Infinity],
};

/** Clicking a column header cycles like Spotify: ascending, descending,
 * then back to the playlist's own order. Date added ascends oldest first,
 * duration shortest first. */
export type SortColumn = "title" | "album" | "added" | "duration";
export function headerSorts(column: SortColumn): [string, string] {
  if (column === "added") return ["added_oldest", "recent"];
  if (column === "duration") return ["shortest", "longest"];
  return [`${column}_asc`, `${column}_desc`];
}
export function nextHeaderSort(column: SortColumn, current: string) {
  const [ascending, descending] = headerSorts(column);
  return current === ascending
    ? descending
    : current === descending
      ? "order"
      : ascending;
}
export function genresFor(track: Track, facts: Record<string, TrackFacts>) {
  return facts[track.uri]?.genres?.length
    ? facts[track.uri].genres
    : track.artists.flatMap((artist) => artist.genres ?? []);
}
export function collectionTracks(
  tracks: Track[],
  facts: Record<string, TrackFacts>,
  filters: SongFilters,
  now = Date.now(),
) {
  if (!tracks.length) return [];
  if (
    !filters.query.trim() &&
    !filters.genre &&
    !filters.age &&
    !filters.length &&
    filters.sort === "order"
  ) {
    return tracks;
  }
  const rows = tracks.map((track) => {
    const release = Date.parse(
      track.album.release_date || facts[track.uri]?.release_date || "",
    );
    const added = Date.parse(track.added_at || "");
    const plays = facts[track.uri]?.plays;
    return {
      uri: track.uri,
      name: track.name,
      album: track.album.name,
      artists: track.artists.map((artist) => artist.name).join(" "),
      genres: genresFor(track, facts),
      duration_ms: track.duration_ms,
      ...(Number.isFinite(release) && { release_ms: release }),
      ...(Number.isFinite(added) && { added_ms: added }),
      ...(plays != null && Number.isFinite(plays) && { plays }),
    };
  });
  const indices = engine.filterSortCollection(
    JSON.stringify(rows),
    filters.query,
    filters.genre,
    filters.age,
    filters.length ?? "",
    filters.sort,
    (filters.seed ?? 0) | 0,
    now,
  );
  return Array.from(indices, (index) => tracks[index]);
}
