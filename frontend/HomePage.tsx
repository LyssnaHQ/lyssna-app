import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CirclePlus,
  Heart,
  LoaderCircle,
  Play,
} from "lucide-react";
import type {
  HomeItem,
  HomePage as HomeData,
  HomeSection,
  Playlist,
} from "./types";
import { Cover, cancelPrefetch, prefetchPage } from "./components";
import { SpotifyText } from "./SpotifyText";
import { DJ_COVER } from "./brand";
import "./HomePage.css";

/** Splits "Made For Name" into a small label and a large name, as Spotify does. */
const LABELS =
  /^(Made For|New release from|Go deeper on|More like|More of what you like from|Because you listened to)\s+(.+)$/;
export function shelfHeading(section: HomeSection) {
  const match = LABELS.exec(section.title);
  return match
    ? { label: match[1], title: match[2] }
    : { label: section.subtitle, title: section.title };
}
/** Load a card's page while the pointer rests on it, so opening is instant. */
export const prefetchCard = (item: HomeItem) => {
  if (/^(artist|album|playlist):/.test(item.route)) prefetchPage(item.route);
};
/** Spotify's label for an item type: "Artist", "Album", "Song". */
export const kindLabel = (kind: string) =>
  kind === "track" ? "Song" : kind.charAt(0).toUpperCase() + kind.slice(1);
/** Spotify-made playlists carry their name in the artwork; show only the description. */
export const titleInArt = (item: HomeItem) =>
  item.kind === "playlist" && !!item.format;

export function Shelf({
  section,
  navigate,
  play,
  ready,
  defaultExpanded = false,
  noteBelow = false,
  onShowAll,
  page = false,
}: {
  section: HomeSection;
  /** Opens a route; cards pass themselves so the page can show at once. */
  navigate: (route: string, item?: HomeItem) => void;
  play: (item: HomeItem) => void;
  ready: boolean;
  defaultExpanded?: boolean;
  /** Show the subtitle under the title, as Spotify does on profiles. */
  noteBelow?: boolean;
  /** Show all opens a page of its own instead of growing the row. */
  onShowAll?: () => void;
  /** Shown as a page of its own: the page carries the heading. */
  page?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [clipped, setClipped] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  // Fade the right edge only while cards still run past it.
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = () => {
      setClipped(
        element.scrollLeft + element.clientWidth + 1 < element.scrollWidth,
      );
      setScrolled(element.scrollLeft > 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [expanded, section.items.length]);
  const step = (direction: 1 | -1) => {
    const element = row.current;
    const card = element?.firstElementChild;
    if (!element || !card) return;
    const pitch =
      card.getBoundingClientRect().width +
      parseFloat(getComputedStyle(element).columnGap);
    // Cards lost in the fade count as unseen, so the next step starts on them.
    const seen = Math.max(1, Math.floor((element.clientWidth - 120) / pitch));
    const still =
      !!element.closest(".reduce-motion") ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollTo({
      left: (Math.round(element.scrollLeft / pitch) + direction * seen) * pitch,
      behavior: still ? "auto" : "smooth",
    });
  };
  const heading = shelfHeading(section);
  return (
    <section className="home-shelf" aria-label={section.title}>
      <div className="home-shelf-heading" hidden={page}>
        <div>
          {heading.label && !noteBelow && (
            <p>
              <SpotifyText text={heading.label} navigate={navigate} />
            </p>
          )}
          <h2>{heading.title}</h2>
          {heading.label && noteBelow && (
            <p className="home-shelf-note">{heading.label}</p>
          )}
        </div>
        <button
          className="home-show-all"
          onClick={() => (onShowAll ? onShowAll() : setExpanded(!expanded))}
        >
          {expanded ? "Show less" : "Show all"}
        </button>
      </div>
      <div className={`home-shelf-row ${expanded ? "expanded" : ""}`}>
        <div
          ref={row}
          className={`home-shelf-items ${expanded ? "expanded" : ""} ${clipped && !expanded ? "clipped" : ""}`}
        >
          {section.items.map((item) => (
            <article
              className={`home-card ${item.kind === "artist" || item.kind === "user" ? "artist-card" : ""}`}
              key={item.uri}
              data-context-route={item.route}
              data-context-name={item.name}
              onMouseEnter={() => prefetchCard(item)}
              onMouseLeave={cancelPrefetch}
            >
              <div className="home-card-art">
                <button
                  className="home-card-open"
                  onClick={() =>
                    item.kind === "track"
                      ? play(item)
                      : navigate(item.route, item)
                  }
                  aria-label={`Open ${item.name}`}
                >
                  <Cover images={item.images} />
                </button>
                <button
                  className="home-card-play"
                  disabled={!ready || !item.playable}
                  onClick={() => play(item)}
                  aria-label={`Play ${item.name}`}
                >
                  <Play size={23} fill="currentColor" />
                </button>
              </div>
              {!titleInArt(item) && (
                <button
                  className="home-card-title"
                  onClick={() =>
                    item.kind === "track"
                      ? play(item)
                      : navigate(item.route, item)
                  }
                >
                  {item.name}
                </button>
              )}
              <p>
                <SpotifyText
                  text={item.subtitle || kindLabel(item.kind)}
                  navigate={navigate}
                />
              </p>
            </article>
          ))}
        </div>
        <button
          className={`home-shelf-step previous ${scrolled && !expanded ? "available" : ""}`}
          tabIndex={-1}
          aria-label="Scroll left"
          onClick={() => step(-1)}
        >
          <ChevronLeft size={40} viewBox="-8 -8 40 40" />
        </button>
        <button
          className={`home-shelf-step next ${clipped && !expanded ? "available" : ""}`}
          tabIndex={-1}
          aria-label="Scroll right"
          onClick={() => step(1)}
        >
          <ChevronRight size={40} viewBox="-8 -8 40 40" />
        </button>
      </div>
    </section>
  );
}
/** A one-item section, such as a new release, shown large like Spotify. */
function FeaturedShelf({
  section,
  navigate,
  play,
  ready,
  saved,
  onSave,
}: {
  section: HomeSection;
  /** Opens a route; cards pass themselves so the page can show at once. */
  navigate: (route: string, item?: HomeItem) => void;
  play: (item: HomeItem) => void;
  ready: boolean;
  saved: Record<string, boolean>;
  onSave: (item: HomeItem) => void;
}) {
  const item = section.items[0];
  const heading = shelfHeading(section);
  const kind = kindLabel(item.kind);
  return (
    <section
      className="home-shelf home-featured"
      aria-label={section.title}
      data-context-route={item.route}
      data-context-name={item.name}
      onMouseEnter={() => prefetchCard(item)}
      onMouseLeave={cancelPrefetch}
    >
      <div className="home-featured-heading">
        <Cover
          images={
            section.header_images?.length ? section.header_images : item.images
          }
        />
        <div>
          {heading.label && <p>{heading.label}</p>}
          <h2>{heading.title}</h2>
        </div>
      </div>
      <div className="home-featured-body">
        <button
          className="home-featured-art"
          onClick={() => navigate(item.route, item)}
          aria-label={`Open ${item.name}`}
        >
          <Cover images={item.images} />
        </button>
        <div className="home-featured-info">
          <p>
            {kind}
            {item.subtitle && !titleInArt(item) ? ` • ${item.subtitle}` : ""}
          </p>
          <button
            className="home-featured-title"
            onClick={() => navigate(item.route, item)}
          >
            {item.name}
          </button>
          <div className="home-featured-actions">
            <button
              className="home-featured-play"
              disabled={!ready || !item.playable}
              onClick={() => play(item)}
              aria-label={`Play ${item.name}`}
            >
              <Play size={20} fill="currentColor" />
            </button>
            {item.kind === "album" && (
              <button
                className={`icon-button ${saved[item.uri] ? "is-saved" : ""}`}
                aria-label={
                  saved[item.uri]
                    ? "Remove from Your Library"
                    : "Save to Your Library"
                }
                onClick={() => onSave(item)}
              >
                {saved[item.uri] ? (
                  <CircleCheck size={26} fill="currentColor" stroke="#000" />
                ) : (
                  <CirclePlus size={26} />
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
function SkeletonShelf() {
  return (
    <section className="home-shelf home-skeleton" aria-hidden="true">
      <div className="home-shelf-heading">
        <span className="skeleton-bar heading" />
      </div>
      <div className="home-shelf-row">
        <div className="home-shelf-items">
          {Array.from({ length: 7 }, (_, index) => (
            <div className="home-card" key={index}>
              <span className="skeleton-bar art" />
              <span className="skeleton-bar title" />
              <span className="skeleton-bar subtitle" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
export const HomePage = memo(function HomePage({
  data,
  playlists,
  loading,
  error,
  ready,
  navigate,
  play,
  dj,
  wrapped,
  refresh,
  saved,
  onSave,
}: {
  data?: HomeData;
  playlists: Playlist[];
  loading: boolean;
  error: string;
  ready: boolean;
  /** Opens a route; cards pass themselves so the page can show at once. */
  navigate: (route: string, item?: HomeItem) => void;
  play: (item: HomeItem) => void;
  /** Left out while DJ cannot play, as under Spotify Soloist. */
  dj?: () => void;
  /** Shown only when Spotify has made a Wrapped for this account. */
  wrapped?: () => void;
  refresh: () => void;
  saved: Record<string, boolean>;
  onSave: (item: HomeItem) => void;
}) {
  const [filter, setFilter] = useState<"all" | "music">("all");
  const sections = data?.sections ?? [];
  const rows: ReactNode[] = [];
  const shelf = (section: HomeSection, key: number) => (
    <Shelf
      key={`${section.uri}-${key}`}
      section={section}
      navigate={navigate}
      play={play}
      ready={ready}
    />
  );
  for (let index = 0; index < sections.length; index++) {
    const section = sections[index];
    if (section.items.length !== 1) {
      rows.push(shelf(section, index));
      continue;
    }
    const featured = (
      <FeaturedShelf
        key={`${section.uri}-${index}`}
        section={section}
        navigate={navigate}
        play={play}
        ready={ready}
        saved={saved}
        onSave={onSave}
      />
    );
    // Spotify sets a featured item beside the next shelf.
    const next = sections[index + 1];
    if (next && next.items.length > 1) {
      rows.push(
        <div className="home-pair" key={`pair-${index}`}>
          {featured}
          {shelf(next, index + 1)}
        </div>,
      );
      index++;
    } else rows.push(featured);
  }
  return (
    <div className="personal-home">
      <div className="home-toolbar">
        <div className="home-filters" role="tablist" aria-label="Home filters">
          {(["all", "music"] as const).map((value) => (
            <button
              key={value}
              role="tab"
              aria-selected={filter === value}
              className={`pill ${filter === value ? "active" : ""}`}
              onClick={() => setFilter(value)}
            >
              {value === "all" ? "All" : "Music"}
            </button>
          ))}
          {wrapped && (
            <button className="pill wrapped-pill" onClick={wrapped}>
              Wrapped
            </button>
          )}
        </div>
        {loading && <LoaderCircle className="spin home-loading" size={20} />}
      </div>
      <div className="home-quick-links">
        <button className="quick-tile" onClick={() => navigate("liked")}>
          <div className="liked-cover">
            <Heart fill="currentColor" />
          </div>
          <strong>Liked Songs</strong>
        </button>
        {dj && (
          <button
            className="quick-tile dj-quick-tile"
            aria-label="Start DJ"
            onClick={dj}
            disabled={!ready}
          >
            <img className="dj-cover" src={DJ_COVER} alt="" draggable={false} />
            <strong>DJ</strong>
            <Play className="quick-tile-play" size={18} fill="currentColor" />
          </button>
        )}
        {playlists.slice(0, 6).map((playlist) => (
          <button
            className="quick-tile"
            key={playlist.id}
            onClick={() => navigate(`playlist:${playlist.id}`)}
          >
            <Cover images={playlist.images} />
            <strong>{playlist.name}</strong>
          </button>
        ))}
      </div>
      {error && (
        <div className="home-status" role="status">
          {error}{" "}
          <button className="text-link" onClick={refresh} disabled={!ready}>
            Retry
          </button>
        </div>
      )}
      {!data && !error && (
        <>
          <p className="home-status-hint" role="status">
            {ready ? "Loading your recommendations…" : "Connecting to Spotify…"}
          </p>
          <SkeletonShelf />
          <SkeletonShelf />
        </>
      )}
      {rows}
    </div>
  );
});
