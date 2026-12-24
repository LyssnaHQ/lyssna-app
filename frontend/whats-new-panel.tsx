import { useCallback, useEffect, useRef, useState } from "react";
import {
  CircleCheck,
  CirclePlus,
  Disc3,
  Play,
  RefreshCw,
  X,
} from "lucide-react";
import { rpc } from "./bridge";
import { Cover } from "./components";
import type { Track } from "./types";
import {
  markSeen,
  releasePage,
  type Release,
  type ReleaseKind,
} from "./whats-new-feed";
import "./review-panel.css";
import "./whats-new-panel.css";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
export function newsDate(date?: string) {
  const ms = Date.parse(date ?? "");
  return Number.isFinite(ms) ? dateFormat.format(ms) : undefined;
}

const DAY = 86_400_000;
const KINDS: Record<string, string> = {
  SINGLE: "Single",
  ALBUM: "Album",
  EP: "EP",
  COMPILATION: "Compilation",
  EPISODE: "Episode",
};
const FILTERS: [ReleaseKind, string][] = [
  ["all", "All"],
  ["music", "Music"],
  ["podcasts", "Podcasts & Shows"],
];

const singles = new Map<string, Promise<Track | undefined>>();
/** A single's one song, so right-clicking it gives the song menu. */
function singleSong(id: string) {
  let song = singles.get(id);
  if (!song) {
    song = rpc<[Track[], unknown]>("release_tracks", { id })
      .then(([tracks]) => (tracks.length === 1 ? tracks[0] : undefined))
      .catch(() => undefined);
    singles.set(id, song);
  }
  return song;
}
export type ReleaseMenu = (
  target:
    { track: Track } | { album: string; name: string } | { episode: Release },
  x: number,
  y: number,
) => void;

/** Spotify's What's New, docked in the right sidebar in place of Now
 *  playing. */
export function WhatsNewPanel({
  account,
  ready,
  saved,
  onOpen,
  onPlay,
  onSave,
  onMenu,
  onClose,
}: {
  onMenu: ReleaseMenu;
  account?: string;
  ready: boolean;
  saved: Record<string, boolean>;
  onOpen: (route: string) => void;
  onPlay: (uri: string) => void;
  onSave: (uri: string, saved: boolean) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<ReleaseKind>("all");
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [next, setNext] = useState<number>();
  const [failedAt, setFailedAt] = useState<number>();
  const [busy, setBusy] = useState(false);
  const fetched = useRef<{ kind: ReleaseKind; at: number }>(undefined);
  const request = useRef(0);
  const panel = useRef<HTMLElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const load = useCallback(
    (offset = 0) => {
      if (!account || !ready) return;
      const id = ++request.current;
      setBusy(true);
      setFailedAt(undefined);
      if (!offset) setNext(undefined);
      releasePage(filter, offset)
        .then((page) => {
          if (id !== request.current) return;
          fetched.current = { kind: filter, at: Date.now() };
          setReleases((before) => [
            ...new Map(
              [...((offset && before) || []), ...page.items].map((item) => [
                item.uri,
                item,
              ]),
            ).values(),
          ]);
          setNext(page.next ?? undefined);
          const uris = page.items.map((item) => item.uri);
          if (uris.length) void rpc("saved_status", { uris }).catch(() => {});
          void markSeen(page.items).catch(() => {});
        })
        .catch(() => id === request.current && setFailedAt(offset))
        .finally(() => id === request.current && setBusy(false));
    },
    [account, ready, filter],
  );
  useEffect(() => {
    const changed = fetched.current && fetched.current.kind !== filter;
    if (changed) setReleases(null);
    if (changed || Date.now() - (fetched.current?.at ?? 0) >= 5 * 60_000)
      load();
  }, [load, filter]);
  useEffect(() => {
    if (busy || !next || failedAt !== undefined || !end.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => entry.isIntersecting && load(next),
      { root: panel.current, rootMargin: "300px" },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [busy, failedAt, load, next]);

  // Spotify marks items seen once any client shows them, so a week's
  // releases also count as new, as in Spotify's own New section.
  const isFresh = (item: Release) =>
    item.new || Date.now() - Date.parse(item.released) < 7 * DAY;
  const shown = releases ?? [];
  const row = (release: Release) => {
    const [, type, id] = release.uri.split(":");
    const open = () =>
      type === "album" && id ? onOpen(`album:${id}`) : onPlay(release.uri);
    const isSaved = saved[release.uri];
    const date = newsDate(release.released);
    const action = isSaved
      ? "Remove from Your Library"
      : "Save to Your Library";
    return (
      <li
        key={release.id || release.uri}
        className="whats-new-release"
        data-context-route={type === "album" && id ? `album:${id}` : undefined}
        data-context-name={release.name}
        onContextMenu={(event) => {
          if (type === "episode") {
            event.preventDefault();
            onMenu({ episode: release }, event.clientX, event.clientY);
            return;
          }
          if (type !== "album" || !id || release.album_type !== "SINGLE")
            return;
          event.preventDefault();
          const { clientX: x, clientY: y } = event;
          void singleSong(id).then((track) =>
            onMenu(track ? { track } : { album: id, name: release.name }, x, y),
          );
        }}
      >
        <button
          type="button"
          className="whats-new-cover"
          aria-label={`Open ${release.name}`}
          onClick={open}
        >
          <Cover images={release.images} />
        </button>
        <div className="whats-new-release-text">
          <button type="button" className="whats-new-title" onClick={open}>
            {release.name}
          </button>
          <span>
            {release.artists.map((artist, index) => (
              <span key={artist.uri || index}>
                {index > 0 && ", "}
                {artist.id ? (
                  <button
                    type="button"
                    className="whats-new-artist"
                    onClick={() => onOpen(`artist:${artist.id}`)}
                  >
                    {artist.name}
                  </button>
                ) : (
                  artist.name
                )}
              </span>
            ))}
          </span>
          <small>
            {KINDS[release.album_type] ?? "Release"}
            {date && ` · ${date}`}
          </small>
        </div>
        <div className="whats-new-release-actions">
          <button
            type="button"
            className={`review-icon${isSaved ? " saved" : ""}`}
            aria-label={`${action} · ${release.name}`}
            aria-pressed={!!isSaved}
            title={action}
            onClick={() => onSave(release.uri, !isSaved)}
          >
            {isSaved ? <CircleCheck size={17} /> : <CirclePlus size={17} />}
          </button>
          {release.playable !== false && (
            <button
              type="button"
              className="review-icon whats-new-release-play"
              aria-label={`Play ${release.name}`}
              title="Play"
              onClick={() => onPlay(release.uri)}
            >
              <Play size={16} fill="currentColor" />
            </button>
          )}
        </div>
      </li>
    );
  };
  const group = (title: string, items: Release[]) =>
    items.length > 0 && (
      <section className="whats-new-group">
        <h4>{title}</h4>
        <ul className="review-list">{items.map(row)}</ul>
      </section>
    );
  return (
    <aside
      ref={panel}
      className="review-panel whats-new-panel"
      aria-label="What's New"
    >
      <header className="review-head">
        <h3>What&rsquo;s New</h3>
        <button
          type="button"
          className="review-icon"
          aria-label="Refresh releases"
          title="Refresh releases"
          disabled={busy}
          onClick={() => load()}
        >
          <RefreshCw size={15} />
        </button>
        <button
          type="button"
          className="review-icon"
          aria-label="Close What's New"
          title="Close"
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </header>
      <div className="whats-new-pane">
        <div className="whats-new-controls">
          <div className="review-choice" role="group" aria-label="Release type">
            {FILTERS.map(([id, name]) => (
              <button
                key={id}
                type="button"
                className={filter === id ? "active" : ""}
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                <span>{name}</span>
              </button>
            ))}
          </div>
        </div>
        {group("New", shown.filter(isFresh))}
        {group(
          "Earlier",
          shown.filter((item) => !isFresh(item)),
        )}
        {failedAt !== undefined ? (
          <div className="whats-new-failed" role="alert">
            <p className="review-empty">Couldn&rsquo;t load releases.</p>
            <button
              type="button"
              className="sidebar-text-button"
              onClick={() => load(failedAt)}
            >
              <span>Try again</span>
            </button>
          </div>
        ) : releases === null || busy ? (
          <p className="review-empty" role="status">
            Loading releases…
          </p>
        ) : (
          !shown.length &&
          !next && (
            <p className="review-empty">
              <Disc3 size={14} /> No releases here yet.
            </p>
          )
        )}
        {next !== undefined && <div ref={end} aria-hidden="true" />}
      </div>
    </aside>
  );
}
