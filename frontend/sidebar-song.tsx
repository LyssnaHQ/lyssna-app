import { useEffect, useRef, useState, type ReactNode } from "react";
import { Play } from "lucide-react";
import { rpc } from "./bridge";
import { Cover } from "./components";
import type { Track } from "./types";
import "./lyssna-sidebar.css";

export interface ListedSong {
  title: string;
  artists?: string[];
  spotify_id?: string;
  cover_url?: string;
}

/** Plays a song and opens its album; both belong to the app's window. */
export interface SongActions {
  onPlay: (uri: string) => void;
  onOpen: (route: string) => void;
}

const resolved = new Map<string, Promise<Track | undefined>>();
export function listedTrack(uri: string) {
  let found = resolved.get(uri);
  if (!found) {
    found = rpc<Track>("resolve_track", { uri }).catch(() => undefined);
    void found.then((track) => !track && resolved.delete(uri));
    resolved.set(uri, found);
    if (resolved.size > 256) resolved.delete(resolved.keys().next().value!);
  }
  return found;
}

const spotifyUri = (id?: string) =>
  id && /^[A-Za-z0-9]{22}$/.test(id) ? `spotify:track:${id}` : undefined;

/** A song in the Wanted or waiting lists: cover that plays it, title that
 *  opens its album, what's known about it and what can be done with it. */
export function SidebarSong({
  song,
  children,
  actions,
  onPlay,
  onOpen,
}: SongActions & {
  song: ListedSong;
  /** Lines under the title and artists. */
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const uri = spotifyUri(song.spotify_id);
  const row = useRef<HTMLLIElement>(null);
  const [track, setTrack] = useState<Track>();
  const cover = song.cover_url?.startsWith("https://")
    ? [{ url: song.cover_url }]
    : track?.album.images;
  const lacking = !!uri && (!song.cover_url || !song.artists?.length);
  useEffect(() => {
    if (!lacking || !uri || !row.current) return;
    let live = true;
    const observer = new IntersectionObserver((seen) => {
      if (!seen.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void listedTrack(uri).then((found) => live && setTrack(found));
    });
    observer.observe(row.current);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [lacking, uri]);
  const artists = song.artists?.length
    ? song.artists
    : track?.artists.map((artist) => artist.name);
  const openAlbum = async () => {
    const found = uri && (await listedTrack(uri));
    if (found && found.album.id) onOpen(`album:${found.album.id}`);
  };
  return (
    <li className="sidebar-song" ref={row}>
      <button
        type="button"
        className="sidebar-song-cover"
        disabled={!uri}
        aria-label={`Play ${song.title}`}
        title={uri ? "Play" : "Not on Spotify"}
        onClick={() => uri && onPlay(uri)}
      >
        <Cover images={cover ?? []} className="review-cover" />
        {uri && <Play size={18} fill="currentColor" aria-hidden="true" />}
      </button>
      <div className="review-song">
        <button
          type="button"
          className="sidebar-song-title"
          title={song.title}
          disabled={!uri}
          onClick={() => void openAlbum()}
        >
          {song.title}
        </button>
        {!!artists?.length && (
          <span title={artists.join(", ")}>{artists.join(", ")}</span>
        )}
        {children}
      </div>
      {actions && <div className="sidebar-song-actions">{actions}</div>}
    </li>
  );
}

export function SongSkeleton({ rows }: { rows: number }) {
  return (
    <div className="song-skeleton" role="status" aria-label="Loading songs">
      {Array.from({ length: rows }, (_, at) => (
        <div key={at} aria-hidden="true">
          <i />
          <span>
            <i />
            <i />
          </span>
        </div>
      ))}
    </div>
  );
}
