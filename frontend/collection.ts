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
const MINUTE_MS = 60_000;
const YEAR_MS = 365.25 * 86_400_000;

function shuffleKey(seed: number, uri: string, index: number): number {
  let hash = (2_166_136_261 ^ seed) >>> 0;
  const key = `${uri}:${index}`;
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 16_777_619) >>> 0;
  }
  return hash;
}

function naturalCmp(a: string, b: string): number {
  let i = 0;
  let j = 0;
  const la = a.length;
  const lb = b.length;
  while (i < la && j < lb) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(j);
    if (ca >= 48 && ca <= 57 && cb >= 48 && cb <= 57) {
      let ia = i;
      while (ia < la && a.charCodeAt(ia) >= 48 && a.charCodeAt(ia) <= 57) ia++;
      let jb = j;
      while (jb < lb && b.charCodeAt(jb) >= 48 && b.charCodeAt(jb) <= 57) jb++;
      let sa = i;
      while (sa < ia && a.charCodeAt(sa) === 48) sa++;
      let sb = j;
      while (sb < jb && b.charCodeAt(sb) === 48) sb++;
      const lenDiff = ia - sa - (jb - sb);
      if (lenDiff !== 0) return lenDiff;
      for (let k = 0; k < ia - sa; k++) {
        const diff = a.charCodeAt(sa + k) - b.charCodeAt(sb + k);
        if (diff !== 0) return diff;
      }
      i = ia;
      j = jb;
    } else {
      const laCh = a[i].toLowerCase();
      const lbCh = b[j].toLowerCase();
      if (laCh !== lbCh) return laCh < lbCh ? -1 : 1;
      i++;
      j++;
    }
  }
  return i === la ? (j === lb ? 0 : -1) : 1;
}

function lengthBand(name?: string): [number, number] | null {
  switch (name) {
    case "under3":
      return [0, 3 * MINUTE_MS];
    case "3to5":
      return [3 * MINUTE_MS, 5 * MINUTE_MS];
    case "5to10":
      return [5 * MINUTE_MS, 10 * MINUTE_MS];
    case "over10":
      return [10 * MINUTE_MS, Infinity];
    default:
      return null;
  }
}

export function collectionTracks(
  tracks: Track[],
  facts: Record<string, TrackFacts>,
  filters: SongFilters,
  now = Date.now(),
) {
  if (!tracks.length) return [];
  const needle = filters.query.trim().toLowerCase();
  const genre = filters.genre;
  const age = filters.age;
  const band = lengthBand(filters.length);
  const sort = filters.sort;
  if (!needle && !genre && !age && !band && sort === "order") {
    return tracks;
  }

  const kept: number[] = [];
  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index];
    if (needle) {
      let matched =
        track.name.toLowerCase().includes(needle) ||
        track.album.name.toLowerCase().includes(needle);
      if (!matched) {
        let artists = "";
        for (let a = 0; a < track.artists.length; a++) {
          artists += (a ? " " : "") + track.artists[a].name;
        }
        matched = `${track.name} ${track.album.name} ${artists}`
          .toLowerCase()
          .includes(needle);
      }
      if (!matched) continue;
    }
    if (genre) {
      const genres = genresFor(track, facts);
      const matches =
        genre === "unknown" ? genres.length === 0 : genres.includes(genre);
      if (!matches) continue;
    }
    if (age) {
      const rel = Date.parse(
        track.album.release_date || facts[track.uri]?.release_date || "",
      );
      if (!Number.isFinite(rel)) continue;
      const years = (now - rel) / YEAR_MS;
      if (!Number.isFinite(years)) continue;
      const ok =
        age === "year"
          ? years <= 1
          : age === "five"
            ? years > 1 && years <= 5
            : age === "ten"
              ? years > 5 && years <= 10
              : age === "older"
                ? years > 10
                : true;
      if (!ok) continue;
    }
    if (band) {
      if (!(track.duration_ms >= band[0] && track.duration_ms < band[1]))
        continue;
    }
    kept.push(index);
  }

  if (sort === "order") {
    return kept.map((index) => tracks[index]);
  }

  if (sort === "random") {
    const seed = (filters.seed ?? 0) | 0;
    const keys = new Uint32Array(tracks.length);
    for (const index of kept) {
      keys[index] = shuffleKey(seed, tracks[index].uri, index);
    }
    kept.sort((a, b) => keys[a] - keys[b] || a - b);
    return kept.map((index) => tracks[index]);
  }

  if (
    sort === "title_asc" ||
    sort === "title_desc" ||
    sort === "album_asc" ||
    sort === "album_desc"
  ) {
    const desc = sort.endsWith("_desc");
    const byAlbum = sort.startsWith("album_");
    kept.sort((a, b) => {
      const sa = byAlbum ? tracks[a].album.name : tracks[a].name;
      const sb = byAlbum ? tracks[b].album.name : tracks[b].name;
      const ord = desc ? naturalCmp(sb, sa) : naturalCmp(sa, sb);
      return ord || a - b;
    });
    return kept.map((index) => tracks[index]);
  }

  const values = new Float64Array(tracks.length);
  for (const index of kept) {
    const track = tracks[index];
    let val = NaN;
    if (sort === "longest" || sort === "shortest") {
      val = Number.isFinite(track.duration_ms) ? track.duration_ms : NaN;
    } else if (sort === "popular") {
      const plays = facts[track.uri]?.plays;
      val = plays != null && Number.isFinite(plays) ? plays : NaN;
    } else if (sort === "recent" || sort === "added_oldest") {
      val = Date.parse(track.added_at || "");
    } else {
      val = Date.parse(
        track.album.release_date || facts[track.uri]?.release_date || "",
      );
    }
    values[index] = val;
  }
  const ascending =
    sort === "oldest" || sort === "added_oldest" || sort === "shortest";
  kept.sort((a, b) => {
    const va = values[a];
    const vb = values[b];
    const fa = Number.isFinite(va);
    const fb = Number.isFinite(vb);
    if (fa && fb) {
      const diff = ascending ? va - vb : vb - va;
      return diff !== 0 ? diff : a - b;
    }
    if (fa !== fb) return fa ? -1 : 1;
    return a - b;
  });
  return kept.map((index) => tracks[index]);
}
