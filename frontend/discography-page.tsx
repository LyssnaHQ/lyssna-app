import { MicLoader } from "./brand";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Play } from "lucide-react";
import { rpc } from "./bridge";
import { Cover } from "./components";
import { albumMatches, albumTypeLabel } from "./album-type";
import {
  loadDiscographyQueue,
  loadedSongs,
  loadReleases,
  releaseId,
  releaseSongs,
  type SongQueue,
  type Songs,
} from "./discography-queue";
import { formatTime } from "./state";
import type { Album, Track } from "./types";

const FILTERS = [
  ["all", "All"],
  ["album", "Albums"],
  ["single", "Singles and EPs"],
  ["compilation", "Compilations"],
] as const;

/** Spotify's Discography page, from an artist's Show all: every release,
 *  newest first, each with its songs and their plays. */
export function DiscographyPage({
  artistId,
  artistName,
  ready,
  onOpenAlbum,
  onPlay,
  onPlaySong,
}: {
  artistId: string;
  artistName: string;
  ready: boolean;
  onOpenAlbum: (album: Album) => void;
  onPlay: (release: string) => void;
  /** Plays a song, then the rest of the page below it. */
  onPlaySong: (track: Track, queue: Promise<SongQueue | undefined>) => void;
}) {
  const [releases, setReleases] = useState<Album[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    setReleases(null);
    setError("");
    rpc<Album[]>("artist_discography", { id: artistId })
      .then((list) => current && setReleases(list))
      .catch((reason) => current && setError(String(reason)));
    return () => {
      current = false;
    };
  }, [artistId, ready]);
  const shown = (releases ?? []).filter((release) =>
    albumMatches(release.album_type, filter),
  );
  // Playing a song queues the whole page: have it ready before the click.
  useEffect(() => {
    if (!releases) return;
    let current = true;
    void loadReleases(releases, 3, () => current);
    return () => {
      current = false;
    };
  }, [releases]);
  return (
    <div className="discography-page">
      <header className="discography-header">
        <h1>{artistName}</h1>
        <div className="discography-filter">
          <button
            className="text-link"
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            {FILTERS.find(([value]) => value === filter)?.[1]}
            <ChevronDown size={16} />
          </button>
          {menu && (
            <div className="discography-filter-menu" role="menu">
              {FILTERS.map(([value, label]) => (
                <button
                  key={value}
                  role="menuitemradio"
                  aria-checked={filter === value}
                  onClick={() => {
                    setFilter(value);
                    setMenu(false);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>
      {error ? (
        <p className="discography-message">{error}</p>
      ) : !releases ? (
        <div
          className="discography-loading"
          role="status"
          aria-label="Loading releases"
        >
          <MicLoader size={88} />
          <span>Loading releases…</span>
        </div>
      ) : (
        shown.map((release, index) => (
          <DiscographyRelease
            key={release.uri ?? release.id}
            release={release}
            // The first releases load at once; the rest as they come near.
            eager={index < 6}
            onOpen={() => onOpenAlbum(release)}
            onPlay={() => onPlay(release.uri ?? `spotify:album:${release.id}`)}
            onPlaySong={(track, row) =>
              onPlaySong(
                { ...track, album: release },
                loadDiscographyQueue(shown, release, row),
              )
            }
          />
        ))
      )}
    </div>
  );
}

/** One release: its cover and details, then its songs once it scrolls near
 *  view, so a long discography loads only what is looked at. */
function DiscographyRelease({
  release,
  eager,
  onOpen,
  onPlay,
  onPlaySong,
}: {
  release: Album;
  eager: boolean;
  onOpen: () => void;
  onPlay: () => void;
  onPlaySong: (track: Track, row: number) => void;
}) {
  const section = useRef<HTMLElement>(null);
  const id = releaseId(release);
  const [songs, setSongs] = useState<Songs | null>(
    () => loadedSongs(id) ?? null,
  );
  const [near, setNear] = useState(eager);
  useEffect(() => {
    const element = section.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "2000px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!near || !id || songs) return;
    let current = true;
    releaseSongs(id)
      .then((songs) => current && setSongs(songs))
      .catch(() => current && setSongs({ tracks: [], streams: {} }));
    return () => {
      current = false;
    };
  }, [near, id]);
  const count = release.total_tracks || songs?.tracks.length || 0;
  return (
    <section className="discography-release" ref={section}>
      <div className="discography-release-head">
        <button className="discography-release-cover" onClick={onOpen}>
          <Cover images={release.images} />
        </button>
        <div>
          <button className="discography-release-title" onClick={onOpen}>
            {release.name}
          </button>
          <p>
            {[
              albumTypeLabel(release.album_type),
              release.release_date?.slice(0, 4),
              count ? `${count} song${count === 1 ? "" : "s"}` : "",
            ]
              .filter(Boolean)
              .join(" • ")}
          </p>
          <button
            className="discography-release-play"
            aria-label={`Play ${release.name}`}
            onClick={onPlay}
          >
            <Play size={18} fill="currentColor" />
          </button>
        </div>
      </div>
      <div className="discography-tracks" role="table">
        <div className="discography-track discography-track-head" role="row">
          <span>#</span>
          <span>Title</span>
          <span>Plays</span>
          <span>Time</span>
        </div>
        {songs?.tracks.map((track, index) => (
          <div
            key={track.uri}
            className="discography-track"
            role="row"
            onDoubleClick={() => onPlaySong(track, index)}
          >
            <span className="discography-track-number">
              <span>{index + 1}</span>
              <button
                className="row-play"
                aria-label={`Play ${track.name}`}
                title="Play"
                onClick={() => onPlaySong(track, index)}
              >
                <Play size={17} fill="currentColor" />
              </button>
            </span>
            <span className="discography-track-title">
              <strong>{track.name}</strong>
              <small>
                {track.artists.map((artist) => artist.name).join(", ")}
              </small>
            </span>
            <span>{songs.streams[track.uri]?.toLocaleString() ?? ""}</span>
            <span>{formatTime(track.duration_ms)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
