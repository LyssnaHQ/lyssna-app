import type { Playlist, Track } from "./types";

/** "Song - Artist, Artist", as Spotify+'s Copy Song & Artist Name. */
export const songAndArtist = (track: Track) =>
  `${track.name} - ${track.artists.map((artist) => artist.name).join(", ")}`;

/** Track IDs joined as "id1, id2, id3", as Spotify+'s Copy IDs. */
export const trackIds = (tracks: Track[]) =>
  tracks
    .map((track) => track.id || track.uri.split(":")[2])
    .filter(Boolean)
    .join(", ");

/** Spotify's embed player markup for a song, album, playlist or artist. */
export function embedCode(
  kind: "track" | "album" | "playlist" | "artist",
  id: string,
) {
  const height = kind === "track" ? 152 : 352;
  return `<iframe style="border-radius:12px" src="https://open.spotify.com/embed/${kind}/${encodeURIComponent(id)}?utm_source=generator" width="100%" height="${height}" frameBorder="0" allowfullscreen="" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe>`;
}

/** A song's address on the service it plays from; local songs have none. */
export function cleanSongLink(track: Track) {
  const [service, kind, id] = track.uri.split(":");
  if (kind !== "track" || !id) return;
  if (service === "ytm") return `https://music.youtube.com/watch?v=${id}`;
  if (service === "spotify") return `https://open.spotify.com/track/${id}`;
}

/** Add to playlist offers only playlists directly inside the chosen
 *  folders; no folders chosen offers them all. Folders since deleted, or
 *  from another account, do not count as chosen. */
export function inChosenFolders(
  playlists: Playlist[],
  known: readonly { id: string }[] = [],
  folders: string[] = [],
) {
  const chosen = new Set(
    folders.filter((id) => known.some((folder) => folder.id === id)),
  );
  if (!chosen.size) return playlists;
  return playlists.filter((playlist) => {
    const inner = playlist.folders?.at(-1);
    return !!inner && chosen.has(inner.id);
  });
}
