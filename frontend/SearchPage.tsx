import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { rpc } from "./bridge";
import {
  CircleCheck,
  CirclePlus,
  LoaderCircle,
  Play,
  Search,
} from "lucide-react";
import {
  ArtistLinks,
  Cover,
  EXPLICIT_MARK,
  cancelPrefetch,
  prefetchPage,
} from "./components";
import { Shelf } from "./HomePage";
import { AlternatePicker } from "./alternate-picker";
import type { AppState } from "./state";
import type {
  Album,
  Artist,
  HomeItem,
  Profile,
  SearchResults,
  Track,
} from "./types";
import {
  SEARCH_CATEGORIES,
  searchEntries,
  type SearchCategory,
  type SearchEntry,
} from "./search-results";
import "./SearchPage.css";

// The other service's copy of a song, or null once known to be missing.
// Kept for the session so revisiting a search asks again for nothing.
const counterparts = new Map<string, Track | null>();
const COUNTERPART_ROWS = 6;

function findCounterpart(track: Track): Promise<Track | null> {
  const request = track.uri.startsWith("ytm:track:")
    ? rpc<Track>("spotify_match_ytm", { track })
    : rpc<Track>("ytm_match_spotify", { uri: track.uri });
  return request.catch(() => null);
}

export function SearchPage({
  state,
  navigate,
  play,
  playTrack,
  openArtist,
  openAlbum,
  save,
  follow,
  retry,
  remember,
  openUser,
  addResults,
  notify,
}: {
  state: AppState;
  navigate: (route: string) => void;
  play: (item: HomeItem) => void;
  playTrack: (track: Track, index?: number) => void;
  openArtist: (artist: Artist) => void;
  openAlbum: (album: Album) => void;
  save: (track: Track) => void;
  follow: (artist: Artist) => void;
  retry: () => void;
  /** Record an opened result for the search box's recent searches. */
  remember: (entry: SearchEntry) => void;
  openUser: (id: string, hint: Profile) => void;
  /** Append a further page of one category to this search. */
  addResults: (results: SearchResults) => void;
  notify: (message: string, error?: boolean) => void;
}) {
  const [category, setCategory] = useState<SearchCategory>("All");
  const entries = useMemo(
    () => searchEntries(state),
    [
      state.tracks,
      state.search_artists,
      state.search_albums,
      state.search_playlists,
      state.search_top_results,
      state.search_users,
    ],
  );
  // Further pages per category: next offset, or done once Spotify has no more.
  const [pages, setPages] = useState<
    Partial<Record<SearchCategory, number | "done">>
  >({});
  const [loadingMore, setLoadingMore] = useState(false);
  const top = entries[0];
  const preview = entries.slice(1, 6);
  // Search pages from each service rarely list the same songs, so the
  // service dropdown for the leading songs is filled in by a direct lookup.
  const bothServices = ["spotify", "youtube_music"].every((id) =>
    state.connected_providers?.some(
      (p) => p.id === id && p.state === "connected",
    ),
  );
  const [, setFound] = useState(0);
  const lone = entries
    .filter((entry) => entry.track)
    .slice(0, COUNTERPART_ROWS)
    .map((entry) => entry.track!)
    .filter(
      (track) =>
        !track.alternates?.length &&
        /^(spotify|ytm):track:/.test(track.uri) &&
        !counterparts.has(track.uri),
    );
  const loneKey = lone.map((track) => track.uri).join(" ");
  useEffect(() => {
    if (!bothServices || !lone.length) return;
    let current = true;
    for (const track of lone) {
      counterparts.set(track.uri, null);
      void findCounterpart(track).then((match) => {
        counterparts.set(track.uri, match);
        if (match && current) setFound((count) => count + 1);
      });
    }
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loneKey, bothServices]);
  const alternatesOf = (track: Track) => {
    if (track.alternates?.length) return track.alternates;
    const match = counterparts.get(track.uri);
    return match ? [match] : [];
  };
  const previewUris = new Set([top?.uri, ...preview.map((entry) => entry.uri)]);
  const busy = state.loading || state.search_playlists_loading;
  const playbackReady =
    state.native_ready ||
    Boolean(
      state.connected_providers?.some(
        (p) => p.id === "youtube_music" && p.state === "connected",
      ),
    );
  const message = state.search_playlists_error || state.pageError;
  const asItem = (entry: SearchEntry): HomeItem => ({
    ...entry,
    kind: entry.kind === "Profile" ? "user" : entry.kind.toLowerCase(),
    playable: entry.kind !== "Profile",
    format: "",
  });
  const start = (entry: SearchEntry) => {
    remember(entry);
    return entry.track
      ? playTrack(
          entry.track,
          state.tracks.findIndex((track) => track.uri === entry.uri),
        )
      : play(asItem(entry));
  };
  const open = (entry: SearchEntry) => {
    remember(entry);
    if (entry.track) start(entry);
    else if (entry.artist) openArtist(entry.artist);
    else if (entry.album) openAlbum(entry.album);
    else if (entry.kind === "Profile")
      openUser(entry.route.slice(5), {
        id: entry.route.slice(5),
        display_name: entry.name,
        images: entry.images,
      });
    else navigate(entry.route);
  };
  const query = state.route.slice(7);
  const loadMore = (shown: SearchCategory) => {
    const kind = {
      Songs: "tracks",
      Artists: "artists",
      Albums: "albums",
      Playlists: "playlists",
      Profiles: "users",
    }[shown as Exclude<SearchCategory, "All">];
    const offset = pages[shown];
    if (!kind || offset === "done" || loadingMore) return;
    const from = offset ?? 20;
    setLoadingMore(true);
    rpc<{ results: SearchResults; more: boolean }>("search_page", {
      query,
      kind,
      offset: from,
    })
      .then(({ results, more }) => {
        addResults(results);
        setPages((current) => ({
          ...current,
          [shown]: more ? from + 20 : "done",
        }));
      })
      .catch((error) => notify(String(error), true))
      .finally(() => setLoadingMore(false));
  };
  const tabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number;
    if (event.key === "ArrowRight")
      next = (index + 1) % SEARCH_CATEGORIES.length;
    else if (event.key === "ArrowLeft")
      next = (index + SEARCH_CATEGORIES.length - 1) % SEARCH_CATEGORIES.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = SEARCH_CATEGORIES.length - 1;
    else return;
    event.preventDefault();
    setCategory(SEARCH_CATEGORIES[next]);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus();
  };
  const row = (entry: SearchEntry, featured = false) => {
    const saved = !!state.saved[entry.uri];
    return (
      <article
        key={entry.uri}
        className={`search-result-row ${featured ? "search-top-result" : ""} ${entry.kind === "Artist" ? "search-artist-row" : ""}`}
        data-context-route={entry.route}
        data-context-name={entry.name}
        aria-label={featured ? "Top result" : undefined}
        onMouseEnter={() =>
          !entry.track &&
          /^(artist|album|playlist):/.test(entry.route) &&
          prefetchPage(entry.route)
        }
        onMouseLeave={cancelPrefetch}
      >
        <button
          className="search-result-art"
          onClick={() => open(entry)}
          aria-label={`Select ${entry.name}`}
        >
          <Cover images={entry.images} />
          <Play size={23} fill="currentColor" className="search-art-play" />
        </button>
        <div className="search-result-copy">
          <button className="search-result-title" onClick={() => open(entry)}>
            {entry.name}
          </button>
          <div className="search-result-subtitle">
            {entry.track ? (
              <>
                {entry.track.explicit && (
                  <span className="explicit-badge" aria-label="Explicit">
                    {EXPLICIT_MARK}
                  </span>
                )}
                <span>Song · </span>
                <ArtistLinks
                  artists={entry.track.artists}
                  onArtist={openArtist}
                />
              </>
            ) : (
              entry.subtitle
            )}
          </div>
        </div>
        {!featured && <span className="search-result-kind">{entry.kind}</span>}
        <div className="search-result-actions">
          {entry.track && alternatesOf(entry.track).length > 0 && (
            <AlternatePicker
              label={entry.name}
              primary={{
                item: entry.track,
                provider: entry.track.provider,
                uri: entry.track.uri,
              }}
              alternates={alternatesOf(entry.track).map((alt) => ({
                item: alt,
                provider: alt.provider,
                uri: alt.uri,
              }))}
              onSelect={(picked) => playTrack(picked)}
            />
          )}
          {entry.album?.alternates && entry.album.alternates.length > 0 && (
            <AlternatePicker
              label={entry.name}
              primary={{
                item: entry.album,
                provider: entry.album.provider,
                uri: entry.album.uri,
              }}
              alternates={entry.album.alternates.map((alt) => ({
                item: alt,
                provider: alt.provider,
                uri: alt.uri,
              }))}
              onSelect={(picked) => openAlbum(picked)}
            />
          )}
          {entry.artist?.alternates && entry.artist.alternates.length > 0 && (
            <AlternatePicker
              label={entry.name}
              primary={{
                item: entry.artist,
                provider: entry.artist.provider,
                uri: entry.artist.uri,
              }}
              alternates={entry.artist.alternates.map((alt) => ({
                item: alt,
                provider: alt.provider,
                uri: alt.uri,
              }))}
              onSelect={(picked) => openArtist(picked)}
            />
          )}
          {entry.track && (
            <button
              className={`icon-button search-save ${saved ? "saved" : ""}`}
              onClick={() => save(entry.track!)}
              aria-label={
                saved
                  ? `Remove ${entry.name} from Liked Songs`
                  : `Save ${entry.name} to Liked Songs`
              }
            >
              {saved ? (
                <CircleCheck size={19} fill="currentColor" />
              ) : (
                <CirclePlus size={19} />
              )}
            </button>
          )}
          {entry.artist && !featured && (
            <button
              className="search-follow"
              onClick={() => follow(entry.artist!)}
            >
              {saved ? "Following" : "Follow"}
            </button>
          )}
          {featured && (
            <button
              className="primary-play search-result-play"
              onClick={() => start(entry)}
              aria-label={`Play ${entry.name}`}
              disabled={!playbackReady}
            >
              <Play size={24} fill="currentColor" />
            </button>
          )}
        </div>
      </article>
    );
  };
  const shelf = (title: "Playlists" | "Artists" | "Albums" | "Profiles") => {
    const items = entries.filter((entry) => entry.kind === title.slice(0, -1));
    if (!items.length) return null;
    return (
      <div className={title === "Playlists" ? "search-playlists" : undefined}>
        <Shelf
          key={`${state.route}:${title}:${category}`}
          section={{
            uri: `${state.route}:${title}`,
            title,
            subtitle: "",
            items: items.map(asItem),
          }}
          navigate={(route) => {
            const entry = entries.find((entry) => entry.route === route);
            if (entry) open(entry);
          }}
          play={play}
          ready={playbackReady}
          defaultExpanded={category !== "All"}
        />
      </div>
    );
  };
  const filtered =
    category === "All"
      ? entries
      : entries.filter((entry) => entry.kind === category.slice(0, -1));
  return (
    <section
      className="search-page"
      aria-label={`Search results for ${state.route.slice(7)}`}
    >
      <h1 className="search-accessible-title">
        Search results for “{state.route.slice(7)}”
      </h1>
      <div
        className="search-category-bar"
        role="tablist"
        aria-label="Search categories"
      >
        {SEARCH_CATEGORIES.map((value, index) => (
          <button
            key={value}
            id={`search-tab-${value}`}
            role="tab"
            aria-selected={category === value}
            aria-controls="search-results-panel"
            tabIndex={category === value ? 0 : -1}
            className={`search-category ${category === value ? "selected" : ""}`}
            onClick={() => setCategory(value)}
            onKeyDown={(event) => tabKey(event, index)}
          >
            {value}
          </button>
        ))}
      </div>
      <div
        id="search-results-panel"
        role="tabpanel"
        aria-labelledby={`search-tab-${category}`}
      >
        {busy && !entries.length ? (
          <div
            className="search-loading"
            role="status"
            aria-label="Searching Spotify"
          >
            <LoaderCircle className="spin" size={22} /> Searching…
          </div>
        ) : null}
        {message && (
          <div className="search-result-message" role="status">
            <span>{message}</span>
            <button className="text-link" onClick={retry}>
              Try again
            </button>
          </div>
        )}
        {category === "All" ? (
          <>
            {top && row(top, true)}
            {!!preview.length && (
              <section className="search-top-rows" aria-label="Top results">
                {preview.map((entry) => row(entry))}
              </section>
            )}
            {shelf("Playlists")}
            {shelf("Artists")}
            {shelf("Albums")}
            {shelf("Profiles")}
            {entries.some(
              (entry) => entry.track && !previewUris.has(entry.uri),
            ) && (
              <section className="search-song-results" aria-label="Songs">
                <h2>Songs</h2>
                {entries
                  .filter((entry) => entry.track && !previewUris.has(entry.uri))
                  .map((entry) => row(entry))}
              </section>
            )}
          </>
        ) : category === "Songs" ? (
          <section className="search-song-results" aria-label="Songs">
            <h2 className="search-accessible-title">Songs</h2>
            {filtered.map((entry) => row(entry))}
          </section>
        ) : (
          shelf(category)
        )}
        {category !== "All" &&
          filtered.length >= 10 &&
          pages[category] !== "done" && (
            <button
              className="pill outline search-load-more"
              disabled={loadingMore}
              onClick={() => loadMore(category)}
            >
              {loadingMore ? (
                <>
                  <LoaderCircle size={16} className="spin" /> Loading…
                </>
              ) : (
                `Load more ${category.toLowerCase()}`
              )}
            </button>
          )}
        {!busy && !filtered.length && (
          <div className="search-empty">
            <Search size={30} />
            <h2>
              No {category === "All" ? "results" : category.toLowerCase()} found
            </h2>
            <p>Try another name, artist or mood.</p>
          </div>
        )}
      </div>
    </section>
  );
}
