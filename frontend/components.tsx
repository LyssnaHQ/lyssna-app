import { repeatingRun, useShortEndings } from "./lyric-wrapping";
import { listen } from "@tauri-apps/api/event";
import { useLyricGuides } from "./lyric-guides";
import { useLyricSizeStyle } from "./lyric-size";
import { isThisComputer, playingElsewhere } from "./local-device";
import { contextName } from "./playing-context";
import { fillFromKnown, knownTracks } from "./queue-fill";
import { IS_MAC } from "./platform";
import {
  lazy,
  memo,
  Fragment,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { artworkFor, isLocalCover } from "./artwork";
import { useCanvasSource } from "./canvas-source";
import { LyricsCanvas } from "./canvas-lyrics";
import { YouTubeVideo, youtubeEmbedId } from "./youtube-embed";
const SpaceGravityLyrics = lazy(() =>
  import("./space-gravity-lyrics").then((m) => ({
    default: m.SpaceGravityLyrics,
  })),
);
import { displayLyrics, syllableMode } from "./word-sync";
import {
  resolveSongVoices,
  wordVoiceRgb,
  type HeadingVoice,
} from "./voice-colors";
import { romanizeFor, useRomanization } from "./romanization";
import { useTimingAnalysis } from "./song-analysis";
import { UnisonCredit } from "./unison-profile";
import { drawPinnedHeadings } from "./pinned-sections";
import { rainbowMode, watchRainbowRows } from "./rainbow-text";
import { translationMode, useTranslations } from "./translations";
import { filterWords } from "./word-filter";
import { frameDue } from "./frame-cap";
import { SLIDE_END } from "./layout-transition";
import { livePosition, onLivePosition } from "./live-position";
import { onWindowActivity, windowActivity } from "./window-activity";
import { useArtworkColor } from "./artwork-color";
import { OverlayScrollbar } from "./overlay-scrollbar-view";
import {
  Music2,
  Maximize2,
  Upload,
  RotateCw,
  Mic2,
  FilePenLine,
  MessagesSquare,
  CirclePlus,
  CircleCheck,
  ChevronUp,
  ChevronDown,
  ThumbsDown,
  ThumbsUp,
  X,
  PanelLeftOpen,
  UnfoldVertical,
  FoldVertical,
  Copy,
  UserRound,
  Clapperboard,
  Image as ImageIcon,
} from "lucide-react";
import { setSongVideoMode, useSongVideoMode } from "./song-video";
import { Toggle } from "./setting-row";
import { VolumeControl } from "./volume-control";
import {
  FullscreenHeartIcon,
  FullscreenPauseIcon,
  FullscreenPlayIcon,
  FullscreenRepeatIcon,
  FullscreenShuffleIcon,
  FullscreenVolumeIcon,
  SkipNextIcon,
  SkipPreviousIcon,
} from "./fullscreen-icons";
import { DJArtwork, DJ_COVER } from "./brand";
import { DJVoiceRing } from "./dj-voice-ring";
import type {
  Album,
  Artist,
  LyssnaCredit,
  LyssnaReviewer,
  Track,
  PlayerRequest,
  Lyrics,
  Settings,
  Line,
  Jam,
} from "./types";
import type { AppState } from "./state";
import { formatTime } from "./state";
import { PlaybackClock } from "./playback-clock";
import { rpc } from "./bridge";
import { MarkInstrumental, RequestLyrics } from "./mark-instrumental";
import { useMotionCover } from "./motion-cover";
import { CreditsDialog } from "./credits-dialog";
import {
  COUNTDOWN_TAIL_MS,
  linesOf,
  vocalGaps,
  type VocalGap,
  wordGroups,
  vocalGap,
  vocalEnd,
  lineBlur,
  tuneMotion,
} from "./lyric-motion";
import * as engine from "./lyric-engine";
import { LyricAnimator } from "./lyric-animator";
import { HighlighterWords, markerColour } from "./highlighter";
import { appleWordTiming, LyricWord } from "./lyric-word";
import { presetOf } from "./animator-tuning";
import { LyricCountdown } from "./lyric-countdown";
import { DISCORD_INVITE } from "./discord";
import { lyricOffset } from "./lyric-offset";
import {
  lineDirection,
  rightToLeftSong,
  textDirection,
} from "./text-direction";

/** Artwork is HTTPS, a local JPEG preview of a cover being saved, or a
 * Local Files cover. */
export const usableImage = (url: string) =>
  url.startsWith("https://") ||
  url.startsWith("data:image/jpeg;base64,") ||
  isLocalCover(url);
export const imageOf = (images?: { url: string }[]) =>
  images?.find((image) => usableImage(image.url))?.url;
export const artistNames = (track?: Track) =>
  track?.artists.map((artist) => artist.name).join(", ") ?? "";
// Cover sizes are read during layout effects and applied together after
// them, so setting one image's src never forces layout for the next read.
const pendingSources: [HTMLImageElement, string][] = [];
function setSourceSoon(element: HTMLImageElement, url: string) {
  if (!pendingSources.length)
    queueMicrotask(() => {
      for (const [image, source] of pendingSources.splice(0))
        if (image.getAttribute("src") !== source) image.src = source;
    });
  pendingSources.push([element, url]);
}
/** Hero title size tier: longer names step down, like Spotify's headers. */
export const titleSize = (title: string) =>
  title.length > 28 ? "long-title" : title.length > 14 ? "medium-title" : "";

/** Whether track artwork crossfades on change: Cover Art Animation. */
export const coverFade = (settings: Settings) =>
  settings.cover_animation !== false && !settings.reduce_motion;

const coverCallbacks = new WeakMap<Element, (width: number) => void>();
let sharedCoverObserver: ResizeObserver | undefined;
function observeCoverResize(
  element: Element,
  callback: (width: number) => void,
) {
  if (!sharedCoverObserver) {
    sharedCoverObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        coverCallbacks.get(entry.target)?.(entry.contentRect.width);
      }
    });
  }
  coverCallbacks.set(element, callback);
  sharedCoverObserver.observe(element);
  return () => {
    coverCallbacks.delete(element);
    sharedCoverObserver?.unobserve(element);
  };
}

export const Cover = memo(function Cover({
  images,
  className = "",
  onClick,
  contextRoute,
  contextName,
  fade = false,
  motion,
}: {
  images?: { url: string; width?: number | null }[];
  className?: string;
  onClick?: () => void;
  contextRoute?: string;
  contextName?: string;
  /** Crossfade from the old artwork when it changes (Cover Art Animation). */
  fade?: boolean;
  /** An animated cover video that plays over the artwork once it can. */
  motion?: string | null;
}) {
  const src = imageOf(images);
  const picture = useRef<HTMLImageElement>(null);
  const attempted = useRef(new Set<string>());
  const [failed, setFailed] = useState(false);
  // The artwork being replaced, held over the new one until it has loaded.
  const [previous, setPrevious] = useState<{ url: string; fading: boolean }>();
  const sources = images?.map((image) => image.url).join(" ");
  // Load the smallest Spotify size that fills the laid-out cover. Set here,
  // not through srcset/sizes="auto": Chromium keeps every image with
  // sizes="auto" (and its page) alive after it leaves the page.
  useLayoutEffect(() => {
    attempted.current.clear();
    setFailed(false);
    const element = picture.current;
    if (!element) return;
    if (fade && element.complete && element.currentSrc)
      setPrevious({ url: element.currentSrc, fading: false });
    const parent = element.parentElement;
    const width = parent?.clientWidth ?? 0;
    let widest = width ? Math.ceil(width * devicePixelRatio) : 0;
    const url = artworkFor(images, widest || undefined);
    if (url) {
      attempted.current.add(url);
      setSourceSoon(element, url);
    }
    if (!parent) return;
    return observeCoverResize(parent, (boxWidth) => {
      const pixels = Math.ceil(boxWidth * devicePixelRatio);
      if (pixels <= widest) return;
      widest = pixels;
      const bigger = artworkFor(images, pixels);
      if (!bigger || element.getAttribute("src") === bigger) return;
      attempted.current.add(bigger);
      setSourceSoon(element, bigger);
    });
  }, [sources]);
  const inner = src ? (
    <>
      <img
        ref={picture}
        alt=""
        draggable={false}
        loading="lazy"
        decoding="async"
        style={failed ? { display: "none" } : undefined}
        onLoad={() =>
          setPrevious((old) => old && { url: old.url, fading: true })
        }
        onError={(event) => {
          const next = images?.find(
            (image) =>
              usableImage(image.url) && !attempted.current.has(image.url),
          )?.url;
          if (next) {
            attempted.current.add(next);
            event.currentTarget.src = next;
          } else {
            setFailed(true);
            setPrevious(undefined);
          }
        }}
      />
      {previous && (
        <img
          className={`cover-previous ${previous.fading ? "fading" : ""}`}
          src={previous.url}
          alt=""
          draggable={false}
          onAnimationEnd={() => setPrevious(undefined)}
        />
      )}
      {failed && <Music2 aria-hidden="true" />}
      {motion && <MotionVideo key={motion} url={motion} />}
    </>
  ) : (
    <Music2 aria-hidden="true" />
  );
  return onClick ? (
    <button
      className={`cover ${className}`}
      onClick={onClick}
      aria-label="Open album"
      data-context-route={contextRoute}
      data-context-name={contextName}
    >
      {inner}
    </button>
  ) : (
    <div
      className={`cover ${className}`}
      data-context-route={contextRoute}
      data-context-name={contextName}
    >
      {inner}
    </div>
  );
});
import { Ambience } from "./ambience";
import { LyricsVisualiser } from "./lyrics-visualiser";
const SeasonalEffects = lazy(() =>
  import("./seasonal-effects").then((m) => ({ default: m.SeasonalEffects })),
);
import { seasonalSettings, useWinter } from "./new-year";
import { onWindowShown, windowShown } from "./volume-duck";
import type { VisualiserFrame } from "./visualiser-frame";
export { Ambience };

// Plays only while on screen and the window is visible, and stays hidden
// until its first frame so the still artwork never flashes black.
export function MotionVideo({ url }: { url: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    // Set here rather than as a prop so the cleanup's release can be undone.
    element.src = url;
    let visible = false;
    const update = () => {
      if (visible && windowShown()) void element.play().catch(() => {});
      else element.pause();
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false;
      update();
    });
    observer.observe(element);
    const stopShown = onWindowShown(update);
    return () => {
      observer.disconnect();
      stopShown();
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [url]);
  if (failed) return null;
  return (
    <video
      ref={video}
      className={`cover-motion${shown ? " shown" : ""}`}
      muted
      loop
      playsInline
      preload="auto"
      aria-hidden="true"
      onPlaying={() => setShown(true)}
      onError={() => setFailed(true)}
    />
  );
}

export const Marquee = memo(function Marquee({
  children,
  text,
  className = "",
  reduceMotion = false,
}: {
  children: ReactNode;
  text: string;
  className?: string;
  reduceMotion?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null),
    content = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(0);
  useLayoutEffect(() => {
    const update = () => {
      const el = box.current;
      if (!el || el.closest(".workspace[data-sliding]")) return;
      setOverflow(
        Math.max(0, (content.current?.scrollWidth ?? 0) - el.clientWidth),
      );
    };
    update();
    const observer = new ResizeObserver(update);
    if (box.current) observer.observe(box.current);
    if (content.current) observer.observe(content.current);
    window.addEventListener(SLIDE_END, update);
    return () => {
      observer.disconnect();
      window.removeEventListener(SLIDE_END, update);
    };
  }, [text]);
  const scrolling = overflow > 2 && !reduceMotion;
  const durationSec = Math.max(20, (overflow * 2) / 14 + 10);
  useEffect(() => {
    const el = box.current;
    if (!scrolling || !el) return;
    let visible = true;
    let paused = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ms = durationSec * 1000;
    const phases: [number, "" | "both" | "left"][] = [
      [0, ""],
      [0.12 * ms, "both"],
      [0.45 * ms, "left"],
      [0.58 * ms, "both"],
      [0.97 * ms, ""],
    ];
    let cycleStart = performance.now();
    let elapsedAtPause = 0;
    const applyEdge = (edge: "" | "both" | "left") => {
      if (edge) el.dataset.marqueeEdge = edge;
      else delete el.dataset.marqueeEdge;
    };
    const schedule = () => {
      clearTimeout(timer);
      if (paused || !visible || !windowShown()) return;
      const elapsed = (performance.now() - cycleStart) % ms;
      let currentEdge: "" | "both" | "left" = "";
      let nextDelay = ms - elapsed;
      for (let i = 0; i < phases.length; i++) {
        if (elapsed >= phases[i][0]) currentEdge = phases[i][1];
        else {
          nextDelay = phases[i][0] - elapsed;
          break;
        }
      }
      applyEdge(currentEdge);
      timer = setTimeout(schedule, Math.max(16, nextDelay));
    };
    const syncPause = () => {
      const nextPaused =
        !visible ||
        !windowShown() ||
        el.matches(":hover") ||
        el.matches(":focus-within");
      el.toggleAttribute("data-marquee-paused", !visible);
      if (nextPaused === paused) return;
      if (nextPaused) {
        elapsedAtPause = (performance.now() - cycleStart) % ms;
        clearTimeout(timer);
      } else {
        cycleStart = performance.now() - elapsedAtPause;
      }
      paused = nextPaused;
      if (!paused) schedule();
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false;
      syncPause();
    });
    observer.observe(el);
    const stopShown = onWindowShown(syncPause);
    el.addEventListener("pointerenter", syncPause);
    el.addEventListener("pointerleave", syncPause);
    el.addEventListener("focusin", syncPause);
    el.addEventListener("focusout", syncPause);
    schedule();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      stopShown();
      el.removeEventListener("pointerenter", syncPause);
      el.removeEventListener("pointerleave", syncPause);
      el.removeEventListener("focusin", syncPause);
      el.removeEventListener("focusout", syncPause);
      delete el.dataset.marqueeEdge;
      el.removeAttribute("data-marquee-paused");
    };
  }, [scrolling, durationSec, text]);
  return (
    <div
      className={`marquee ${scrolling ? "scrolling" : ""} ${className}`}
      ref={box}
      title={overflow > 2 ? text : undefined}
      style={
        {
          "--travel": `${overflow}px`,
          "--duration": `${durationSec}s`,
        } as CSSProperties
      }
    >
      <div key={text} className="marquee-content" ref={content}>
        {children}
      </div>
    </div>
  );
});
// Load a page while the pointer rests on its link so opening it is instant.
// One background load at a time so it never delays a real click.
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let lastPrefetch = 0;
const prefetched = new Set<string>();
export function prefetchPage(key: string) {
  clearTimeout(hoverTimer);
  if (prefetched.has(key)) return;
  hoverTimer = setTimeout(() => {
    if (Date.now() - lastPrefetch < 1200) return;
    lastPrefetch = Date.now();
    prefetched.add(key);
    if (prefetched.size > 200) prefetched.clear();
    void rpc("prefetch_page", { key }).catch(() => prefetched.delete(key));
  }, 180);
}
export const cancelPrefetch = () => clearTimeout(hoverTimer);

const decodedImages = new Set<string>();
const imageLoads = new Map<string, Promise<boolean>>();
export function preloadImage(url?: string): Promise<boolean> {
  if (!url) return Promise.resolve(false);
  if (decodedImages.has(url)) return Promise.resolve(true);
  const existing = imageLoads.get(url);
  if (existing) return existing;
  const request = new Promise<boolean>((resolve) => {
    const image = new Image();
    const finish = (success: boolean) => {
      image.onload = null;
      image.onerror = null;
      imageLoads.delete(url);
      if (success) {
        decodedImages.add(url);
        if (decodedImages.size > 512)
          decodedImages.delete(decodedImages.values().next().value!);
      }
      resolve(success);
    };
    image.onload = () => {
      void image
        .decode()
        .catch(() => {})
        .then(() => finish(true));
    };
    image.onerror = () => finish(false);
    image.src = url;
  });
  imageLoads.set(url, request);
  return request;
}
export function useLoadedImage(url?: string) {
  const [loaded, setLoaded] = useState<string>();
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    void preloadImage(url).then((success) => {
      if (success && !cancelled) setLoaded(url);
    });
    return () => {
      cancelled = true;
    };
  }, [url]);
  return loaded === url || (url && decodedImages.has(url)) ? url : undefined;
}

/**
 * Like useLoadedImage, but while a replacement for the same `key` decodes
 * (or the URL briefly disappears) it keeps returning the last decoded image,
 * so refreshed metadata does not flash an empty background.
 */
export function useStickyLoadedImage(url: string | undefined, key: string) {
  const loaded = useLoadedImage(url);
  const [last, setLast] = useState<{ key: string; url: string }>();
  useEffect(() => {
    if (loaded) setLast({ key, url: loaded });
  }, [loaded, key]);
  return loaded ?? (last?.key === key ? last.url : undefined);
}

export const ArtistLinks = memo(function ArtistLinks({
  artists,
  onArtist,
}: {
  artists: Artist[];
  onArtist: (artist: Artist) => void;
}) {
  return (
    <>
      {artists.map((artist, index) => (
        <span key={artist.id ?? `${artist.name}-${index}`}>
          {index > 0 && <span className="artist-separator">, </span>}
          <button
            className="text-link artist-link"
            data-context-route={artist.id ? `artist:${artist.id}` : undefined}
            data-context-name={artist.name}
            onClick={() => onArtist(artist)}
            onMouseEnter={() =>
              artist.id && prefetchPage(`artist:${artist.id}`)
            }
            onMouseLeave={cancelPrefetch}
          >
            {artist.name}
          </button>
        </span>
      ))}
    </>
  );
});
/** Songwriter credit as Spicy Lyrics shows it: a dim label, then the
 * names a little brighter. Without names, Spicy Lyrics omits the line. */
function WriterCredits({ names }: { names: string[] }) {
  if (!names.length) return null;
  return (
    <p className="writer-credits">
      <span className="credit-label">Written by</span>{" "}
      <span className="credit-names">{names.join(", ")}</span>
    </p>
  );
}
/** The badge's E is drawn, not typed: a font's ascent and pixel rounding
 * left a typed E off centre at small sizes. */
export const EXPLICIT_MARK = (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5.3 3.7h5.2v1.6H6.9v1.9h3.3v1.6H6.9v1.9h3.6v1.6H5.3z" />
  </svg>
);
/** Spotify's mint verified badge, its tick cut out so the background shows
 * through. */
export function VerifiedBadge({ label }: { label?: string }) {
  const mask = useId();
  return (
    <svg
      className="verified-badge"
      viewBox="0 0 24 24"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <mask id={mask}>
        <rect width="24" height="24" fill="#fff" />
        <path
          d="m8.5 12 2.5 2.5 4.5-5"
          fill="none"
          stroke="#000"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </mask>
      <path
        mask={`url(#${CSS.escape(mask)})`}
        d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"
      />
    </svg>
  );
}

export function ExplicitBadge({ track }: { track: Track }) {
  return track.explicit ? (
    <span className="explicit-badge" aria-label="Explicit" title="Explicit">
      {EXPLICIT_MARK}
    </span>
  ) : null;
}
export const TrackTitle = memo(function TrackTitle({
  track,
  onAlbum,
  reduceMotion = false,
  className = "",
}: {
  track: Track;
  onAlbum: (album: Album) => void;
  reduceMotion?: boolean;
  className?: string;
}) {
  return (
    <Marquee
      text={track.name}
      className={className}
      reduceMotion={reduceMotion}
    >
      <button
        className="text-link song-title"
        dir="auto"
        data-context-route={track.id ? `track:${track.id}` : undefined}
        onClick={() => onAlbum(track.album)}
      >
        {track.name}
      </button>
    </Marquee>
  );
});

export function usePosition(
  state: Pick<AppState, "playback" | "observed_at" | "clock_revision"> &
    Partial<
      Pick<AppState, "local_device_id" | "local_device_name" | "playback_rate">
    >,
  stepMs = 0,
) {
  return usePlaybackClock(state, stepMs).position;
}

/** The ad's picture, swapped straight to each streamed frame so a moving ad
 *  plays smoothly without re-rendering the page. */
function AdFrame({ poster, alt }: { poster?: string; alt: string }) {
  const image = useRef<HTMLImageElement>(null);
  const streaming = useRef(false);
  const [shown, setShown] = useState(!!poster);
  useEffect(() => {
    if (poster && !streaming.current && image.current) {
      image.current.src = poster;
      setShown(true);
    }
  }, [poster]);
  useEffect(() => {
    let live = true;
    const stop = listen<string>("ytm-ad-frame", ({ payload }) => {
      if (!live || !image.current) return;
      streaming.current = true;
      image.current.src = payload;
      setShown(true);
    });
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  // React never sets src, so its renders can't undo a streamed frame.
  return (
    <img ref={image} className="ad-lyrics-thumb" alt={alt} hidden={!shown} />
  );
}

export function usePlaybackClock(
  state: Pick<AppState, "playback" | "observed_at" | "clock_revision"> &
    Partial<
      Pick<AppState, "local_device_id" | "local_device_name" | "playback_rate">
    >,
  stepMs = 0,
  /** Renders again only when this changes with song time, instead of on
   *  every frame. */
  keyOf?: (position: number) => unknown,
) {
  const keyed = useRef(keyOf);
  keyed.current = keyOf;
  const clockRef = useRef<PlaybackClock | null>(null);
  const clock = (clockRef.current ??= new PlaybackClock());
  const [time, setTime] = useState(performance.now());
  const native =
    (state.local_device_name
      ? isThisComputer(state, state.playback.device)
      : true) || state.playback.device.id === "ytm";
  const rate = native ? (state.playback_rate ?? 1) : 1;
  const now = performance.now();
  const live = livePosition();
  const useLive =
    !!live &&
    live.uri === state.playback.item?.uri &&
    live.observed_at > state.observed_at;
  const observedPlayback = useLive
    ? { ...state.playback, progress_ms: live.position_ms }
    : state.playback;
  const observedAt = useLive ? live.observed_at : state.observed_at;
  clock.observe(
    observedPlayback,
    observedAt,
    state.clock_revision,
    now,
    Date.now(),
    native,
    rate,
  );
  const clockInputs = useRef({
    playback: state.playback,
    revision: state.clock_revision,
    native,
    rate,
  });
  clockInputs.current = {
    playback: state.playback,
    revision: state.clock_revision,
    native,
    rate,
  };
  useEffect(() => {
    return onLivePosition((pos) => {
      const inputs = clockInputs.current;
      if (pos.uri !== inputs.playback.item?.uri) return;
      clock.observe(
        { ...inputs.playback, progress_ms: pos.position_ms },
        pos.observed_at,
        inputs.revision,
        performance.now(),
        Date.now(),
        inputs.native,
        inputs.rate,
      );
    });
  }, [clock]);
  useEffect(() => {
    setTime(performance.now());
    if (!state.playback.is_playing) return;
    let frame = 0,
      shown = 0,
      step = -1,
      key: unknown;
    const paused = () =>
      (typeof document !== "undefined" && document.hidden) ||
      windowActivity().minimized;
    const tick = (time: number) => {
      frame = 0;
      if (paused()) return;
      const keyOf = keyed.current;
      const next = keyOf ? keyOf(clock.read(time)) : undefined;
      const due = keyOf
        ? next !== key
        : stepMs
          ? Math.floor(clock.read(time) / stepMs) !== step
          : frameDue(shown, time);
      if (due) {
        shown = time;
        key = next;
        if (stepMs) step = Math.floor(clock.read(time) / stepMs);
        setTime(time);
      }
      frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!paused() && !frame) frame = requestAnimationFrame(tick);
    };
    const offActivity = onWindowActivity(wake);
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      offActivity();
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", wake);
      cancelAnimationFrame(frame);
    };
  }, [state.playback.is_playing, stepMs, clock]);
  const read = useCallback(
    (at?: number) => {
      const now = performance.now();
      return at === undefined ? clock.read(now) : clock.readAgo(now, now - at);
    },
    [clock],
  );
  const shown = Math.max(time, now);
  return {
    position: clock.read(shown),
    wait: clock.wait(shown),
    read,
  };
}

/** Lyrics render again at least this often while a song plays, so a held
 *  word never looks like a jump in song time. */
const LYRIC_RENDER_MS = 250;
const VOICE_FADE_MS = 500;

/**
 * When lyrics must render again as the song plays: as a line, word, or vocal
 * gap starts or ends, and a few times a second. The animator, countdown and
 * highlighter's pen move between those on their own.
 */
export function lyricMoments(
  lyrics: Lyrics | null | undefined,
  settings: Settings,
): ((time: number) => string) | undefined {
  if (!lyrics?.synced) return;
  const early = settings.lyrics_early_scroll
    ? (settings.lyrics_early_scroll_ms ?? 200)
    : 0;
  const gravity = !!settings.space_gravity;
  const marks = new Set<number>();
  for (const line of lyrics.lines) {
    for (const at of [line.start_ms, line.end_ms, vocalEnd(line)]) {
      marks.add(at);
      if (early) marks.add(at - early);
      if (gravity) marks.add(at - 180);
    }
    if (gravity) {
      for (const word of line.words) {
        marks.add(word.start_ms);
        marks.add(word.end_ms);
      }
      if (line.reading) {
        for (const word of line.reading.words) marks.add(word.start_ms);
      }
      if (line.translatedLine) {
        for (const word of line.translatedLine.words) marks.add(word.start_ms);
      }
    }
  }
  for (const item of vocalGaps(lyrics.lines)) {
    marks.add(item.start);
    marks.add(item.end);
    marks.add(item.end - COUNTDOWN_TAIL_MS);
  }
  const first = lyrics.lines[0];
  if (first) marks.add(first.start_ms - COUNTDOWN_TAIL_MS);
  const sorted = Float64Array.from(marks).sort();
  return (time) => {
    let low = 0,
      high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle] <= time) low = middle + 1;
      else high = middle;
    }
    return `${low}:${Math.floor(time / 1000)}`;
  };
}

/** The song position lyrics follow, below zero while a held song waits,
 *  rendered as `lyrics` need it, with a reader for every frame between. */
export function useLyricClock(
  state: Parameters<typeof usePlaybackClock>[0] & Pick<AppState, "settings">,
  lyrics: Lyrics | null | undefined,
) {
  const offset = lyricOffset(state.settings, state.playback.item?.uri);
  const { settings } = state;
  const moments = useMemo(
    () => lyricMoments(lyrics, settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lyrics, settings.lyrics_early_scroll, settings.lyrics_early_scroll_ms],
  );
  const { position, wait, read } = usePlaybackClock(
    state,
    0,
    moments && ((at) => moments(at + offset)),
  );
  const time = position - wait + offset;
  const shift = offset - wait;
  const readTime = useCallback(() => read() + shift, [read, shift]);
  return { time, readTime: wait ? undefined : readTime };
}

/** Song time takes this long to reach a clicked line. */
const LINE_SEEK_SETTLE_MS = 750;
/** A clicked Space Gravity word starts this far early, so a device's
 *  fade-in after a seek ends as it begins. */
const SEEK_FADE_LEAD_MS = 300;
// The shortest pause given dots, as in the lyric engine.
const INTRO_GAP_MS = 2500;
const lyricSeekTarget = (ms: number) => Math.max(0, ms - SEEK_FADE_LEAD_MS);
/** A clicked line's time in the song: lyrics run ahead by the offset, so
 *  the song seeks back by it. */
export const lyricSeek = (
  state: Pick<AppState, "settings" | "playback">,
  ms: number,
) =>
  Math.max(
    0,
    Math.round(ms - lyricOffset(state.settings, state.playback.item?.uri)),
  );
export function LyricsDisplay({
  lyrics,
  positionMs,
  readTime,
  playing = true,
  settings,
  onSeek,
  compact = false,
  writers = [],
  upNext,
  songStartMs = 0,
  pinSections = false,
}: {
  lyrics: Lyrics;
  positionMs: number;
  /** Lyric time when the song begins: below zero when an offset plays the
   *  lyrics later, and the intro's dots then start with the song. */
  songStartMs?: number;
  /** Song time on every frame, for words to move between renders. */
  readTime?: () => number;
  playing?: boolean;
  settings: Settings;
  onSeek: (ms: number) => void;
  compact?: boolean;
  writers?: string[];
  /** Sits beside the credits at the end of the lyrics. */
  upNext?: ReactNode;
  /** Keeps the current section's heading at the top as it scrolls off. */
  pinSections?: boolean;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  useShortEndings(scroll, lyrics, settings, !compact);
  const [following, setFollowing] = useState(true);
  const [atEnd, setAtEnd] = useState(false);
  const [returnDirection, setReturnDirection] = useState<"up" | "down">("down");
  const pinnedFooter = settings.lyrics_pinned_footer ?? "no_writers";
  const footerMode =
    compact && pinnedFooter === "off" ? "no_writers" : pinnedFooter;
  const leadSpace = useRef<HTMLDivElement>(null);
  const endSpace = useRef<HTMLDivElement>(null);
  const pinnedCredits = useRef<HTMLDivElement>(null);
  const centresShort = !compact && !lyrics.instrumental;
  useLayoutEffect(() => {
    const lead = leadSpace.current;
    const space = endSpace.current;
    const pinned = pinnedCredits.current;
    const credits = pinned ?? space?.previousElementSibling;
    if (!centresShort || !lead || !space || !credits) return;
    // Opposite margins move the rows without changing the room left over,
    // which is zero as soon as the lyrics scroll.
    const observer = new ResizeObserver(() => {
      const gap = space.offsetHeight;
      let shift = 0;
      if (gap > 0) {
        const first = lead.parentElement?.querySelector(
          '.lyric-section, .lyric-line, .lyric-wait:not([aria-hidden="true"])',
        );
        const style = first && getComputedStyle(first);
        const above =
          lead.offsetHeight +
          (style
            ? parseFloat(style.marginTop) + parseFloat(style.paddingTop)
            : 0);
        const below = gap + parseFloat(getComputedStyle(credits).paddingBottom);
        shift = Math.min(gap, (below - above) / 2);
      }
      lead.style.marginBottom = shift ? `${shift}px` : "";
      space.style.marginTop = shift ? `${-shift}px` : "";
      if (pinned) pinned.style.translate = gap > 0 ? `0 ${shift - gap}px` : "";
    });
    observer.observe(space);
    observer.observe(lead);
    observer.observe(credits, { box: "border-box" });
    return () => {
      observer.disconnect();
      lead.style.removeProperty("margin-bottom");
      space.style.removeProperty("margin-top");
      pinned?.style.removeProperty("translate");
    };
  }, [centresShort, footerMode, lyrics, settings.lyrics_sections]);
  const writerNames = lyrics.songwriters?.length ? lyrics.songwriters : writers;
  const writerCredits = <WriterCredits names={writerNames} />;
  // As in Spicy Lyrics, browsing ends on its own once the user stops
  // scrolling with the current lyric still on screen; scrolled away from
  // it, browsing stays until they return or select a lyric.
  const scroller = useMemo(() => new engine.Scroller(), []);
  const browsedAt = useRef(0);
  const browse = useCallback(() => {
    scroller.stopGlide();
    browsedAt.current = performance.now();
    setFollowing(false);
  }, [scroller]);
  const lines = useRef<(HTMLButtonElement | null)[]>([]);
  const animator = useRef<LyricAnimator>(undefined);
  /** A clicked line scrolls there even when it is only just behind. */
  const lineSeekUntil = useRef(0);
  const seek = useRef(onSeek);
  useLayoutEffect(() => {
    seek.current = onSeek;
  }, [onSeek]);
  // A line clicked while paused stays the current line, unsung, until play
  // resumes or the song moves elsewhere.
  const [pausedLine, setPausedLine] = useState<{
    line: Line;
    index: number;
    from: number;
  }>();
  const transport = useRef({ playing, positionMs });
  transport.current = { playing, positionMs };
  const selected =
    pausedLine &&
    lyrics.lines[pausedLine.index] === pausedLine.line &&
    engine.cueHolds(
      playing,
      positionMs,
      pausedLine.from,
      pausedLine.line.start_ms,
    )
      ? pausedLine.index
      : undefined;
  const cueLine = selected === undefined ? undefined : lyrics.lines[selected];
  const lyricTime = cueLine ? cueLine.start_ms - 1 : positionMs;
  useEffect(() => {
    if (pausedLine && selected === undefined) setPausedLine(undefined);
  }, [pausedLine, selected]);
  // Clock frames must not replace each button's native click listener or ref.
  const lineActions = useMemo(
    () =>
      lyrics.lines.map((line, index) => ({
        ref: (element: HTMLButtonElement | null) => {
          lines.current[index] = element;
        },
        click: () => {
          if (lyrics.synced) {
            seek.current(line.start_ms);
            lineSeekUntil.current = performance.now() + LINE_SEEK_SETTLE_MS;
            const row = lines.current[index];
            if (row) animator.current?.revealWords(line.start_ms, row);
            const { playing, positionMs } = transport.current;
            if (!playing) setPausedLine({ line, index, from: positionMs });
            setFollowing(true);
          }
        },
      })),
    [lyrics],
  );
  const heldEnd = useRef<{ top: number; gap: number } | null>(null);
  /** The credits are in view at the scroll's target, so they hold. */
  const holdEnd = useRef(false);
  // Where held credits rest, noted wherever the scroll settles (not only
  // at the very end: the current line can hold the scroll above it), so
  // the first frames of the dots opening are corrected too. A scroll event
  // notes it only when none is known, and a spot the scroll still sits on
  // is kept, or growth read before it is corrected would be taken as rest.
  const noteHeldRest = (container: HTMLElement, settled: boolean) => {
    if (!holdEnd.current && !container.hasAttribute("data-hold-end")) {
      heldEnd.current = null;
      return;
    }
    const above = container.querySelector(":scope > .lyric-end-credits")
      ?.previousElementSibling as HTMLElement | null | undefined;
    if (above) {
      const rest = heldEnd.current;
      const anchored = !!rest && Math.abs(container.scrollTop - rest.top) < 2;
      container.toggleAttribute(
        "data-hold-end",
        holdEnd.current && (anchored || creditsInView(container, above)),
      );
    }
    if (!above || !container.hasAttribute("data-hold-end")) {
      heldEnd.current = null;
      return;
    }
    const held = heldEnd.current;
    if (held && (!settled || Math.abs(container.scrollTop - held.top) < 0.5))
      return;
    const viewport = container.getBoundingClientRect();
    const scale = viewport.height / container.clientHeight || 1;
    heldEnd.current = {
      top: container.scrollTop,
      gap: (viewport.bottom - above.getBoundingClientRect().bottom) / scale,
    };
  };
  const waiting = useRef<HTMLDivElement>(null);
  // Early scroll follows the line about to be sung; highlighting still
  // follows the real song time.
  const scrollTime =
    lyricTime +
    (cueLine === undefined && settings.lyrics_early_scroll
      ? (settings.lyrics_early_scroll_ms ?? 200)
      : 0);
  // A short rewind, such as a corrected position, leaves the view where it
  // is until the song catches up. The words still follow the song.
  const followed = useRef({ lyrics, position: positionMs, time: scrollTime });
  const rewound = followed.current.position - positionMs;
  const holdScroll =
    lyrics.synced &&
    following &&
    selected === undefined &&
    followed.current.lyrics === lyrics &&
    rewound > 0 &&
    !engine.positionJumped(followed.current.position, positionMs) &&
    performance.now() >= lineSeekUntil.current;
  const followPosition = holdScroll ? followed.current.position : positionMs;
  const followTime = holdScroll ? followed.current.time : scrollTime;
  useLayoutEffect(() => {
    followed.current = { lyrics, position: followPosition, time: followTime };
  }, [lyrics, followPosition, followTime]);
  const introFrom = Math.min(0, songStartMs);
  const gaps = useMemo(() => {
    const list = vocalGaps(lyrics.lines).map((item) =>
      item.after === -1
        ? { ...item, start: Math.min(item.start, introFrom) }
        : item,
    );
    const first = lyrics.lines[0];
    if (
      first &&
      !list.some((item) => item.after === -1) &&
      first.start_ms - introFrom >= INTRO_GAP_MS
    )
      list.unshift({ start: introFrom, end: first.start_ms, after: -1 });
    return new Map(list.map((item) => [item.after, item]));
  }, [lyrics, introFrom]);
  const found = useMemo(() => {
    if (!lyrics.synced || selected !== undefined) return undefined;
    for (const item of gaps.values()) {
      if (followPosition >= item.start && followPosition < item.end) return item;
    }
    return undefined;
  }, [gaps, lyrics.synced, selected, followPosition]);
  const intro = gaps.get(-1);
  const gap = found?.after === -1 ? intro : found;
  const follows = lyrics.synced && playing && !cueLine ? readTime : undefined;
  const waitingDots = (item: VocalGap) => {
    const visible = gap?.start === item.start;
    return (
      <LyricCountdown
        key={item.start}
        ref={visible ? waiting : undefined}
        gap={item}
        time={
          visible && follows
            ? item.start
            : engine.countdownTime(item.start, item.end, positionMs)
        }
        readTime={visible ? readTime : undefined}
        playing={playing}
        reduceMotion={settings.reduce_motion}
        visible={visible}
        rightToLeft={rightToLeft}
      />
    );
  };
  const song = linesOf(lyrics.lines);
  useLayoutEffect(() => {
    const fonts = scroll.current?.ownerDocument.fonts;
    if (!fonts) return;
    for (const line of lyrics.lines) {
      const sample = /\p{Script=Hangul}/u.exec(line.text)?.[0];
      if (sample) {
        void fonts.load('700 1em "Lyssna Hangul"', sample).catch(() => {});
        break;
      }
    }
  }, [lyrics]);
  const active = Array.from(song.activeLines(scrollTime));
  const primary = song.primaryLine(followTime, selected ?? -1);
  const followedLines = holdScroll
    ? Array.from(song.activeLines(followTime))
    : active;
  /** Backing vocals being sung below the current line. */
  const backing = followedLines
    .filter((index) => index > primary && lyrics.lines[index].background)
    .join(",");
  const firstLead = followedLines.find(
    (index) => !lyrics.lines[index].background,
  );
  /** How far down the view went for backing vocals. It stays there as they
   *  finish, until the current line reaches it. */
  const backingFloor = useRef<number>(undefined);
  useEffect(() => {
    setFollowing(true);
  }, [lyrics]);
  // A restart, Previous or seek moves song time far in one step. Lyrics then
  // slide straight there instead of springing through the whole song.
  const lastPosition = useRef(lyricTime),
    jumped = useRef(false);
  const positionJumped = engine.positionJumped(lastPosition.current, lyricTime);
  if (positionJumped) jumped.current = true;
  lastPosition.current = lyricTime;
  const tuning = useMemo(
    () => JSON.stringify(settings.lyrics_animator ?? {}),
    [settings.lyrics_animator],
  );
  const hasDuet = useMemo(
    () => lyrics.lines.some((line) => line.opposite),
    [lyrics],
  );
  const appleStyle =
    presetOf(settings.lyrics_animator) === "AppleStyle" &&
    lyrics.synced &&
    !settings.lyrics_simple;
  useLayoutEffect(() => {
    tuneMotion(JSON.parse(tuning));
    const instance = new LyricAnimator(
      lyrics,
      (index) => lines.current[index] ?? null,
      !!settings.reduce_motion,
      !!settings.lyrics_simple,
      appleStyle,
      !!settings.lyrics_highlighter && lyrics.synced,
    );
    animator.current = instance;
    return instance.attachClock(scroll.current);
  }, [
    lyrics,
    settings.reduce_motion,
    settings.lyrics_simple,
    settings.lyrics_highlighter,
    tuning,
    appleStyle,
  ]);
  useLayoutEffect(() => {
    if (!lyrics.synced) return;
    if (positionJumped || cueLine) animator.current?.reset();
    if (!follows || positionJumped || cueLine)
      animator.current?.update(lyricTime);
  }, [lyricTime, follows, positionJumped, cueLine, lyrics, settings.reduce_motion]);
  useLayoutEffect(() => {
    animator.current?.follow(follows);
    return () => animator.current?.follow(undefined);
  }, [follows, lyrics, settings.reduce_motion, settings.lyrics_simple, tuning]);
  // Romanization, translations or a word filter change only the words: the
  // view stays on the current line instead of sliding to where it rewraps.
  const timing = useMemo(
    () => lyrics.lines.map((line) => line.start_ms).join(","),
    [lyrics],
  );
  // The first placement, as the page opens or an effect switches, lands on
  // the current line at once rather than sliding up from the top.
  const placed = useRef(false);
  // The TTML Creator hands its position back just after the page opens, so
  // a line change that soon is still part of the opening placement.
  const placedAt = useRef(0);
  const ticked = useRef(0);
  const wording = useRef({
    lyrics,
    timing,
    translations: settings.lyrics_translations,
  });
  // Rows' screen positions just before the new words render, so a rewrap
  // glides each row from where it was instead of jumping.
  const reflow = useRef<Map<Element, number> | null>(null);
  if (
    scroll.current &&
    !settings.reduce_motion &&
    wording.current.timing === timing &&
    (wording.current.lyrics !== lyrics ||
      wording.current.translations !== settings.lyrics_translations)
  ) {
    const tops = new Map<Element, number>();
    for (const row of scroll.current.children)
      tops.set(row, row.getBoundingClientRect().top);
    reflow.current = tops;
  }
  useLayoutEffect(() => {
    const before = wording.current;
    let reworded =
      before.timing === timing &&
      (before.lyrics !== lyrics ||
        before.translations !== settings.lyrics_translations);
    wording.current = {
      lyrics,
      timing,
      translations: settings.lyrics_translations,
    };
    const container = scroll.current,
      waitInBackground =
        !!gap &&
        gap.after >= 0 &&
        !lyrics.lines[primary]?.background &&
        !!lyrics.lines[gap.after + 1]?.background,
      line =
        gap && !waitInBackground ? waiting.current : lines.current[primary];
    const followsBacking =
      following && selected === undefined && !gap && lyrics.synced;
    if (!followsBacking || jumped.current || before.lyrics !== lyrics)
      backingFloor.current = undefined;
    const harmonies = followsBacking && backing ? backing.split(",") : [];
    const lead = firstLead === undefined ? null : lines.current[firstLead];
    if (!container || !line || !lyrics.synced) {
      scroller.velocity = 0;
      return;
    }
    let frame = 0,
      last = performance.now();
    // Within a device pixel the scroll is only the spring's position
    // snapped, so keep the spring's own value rather than the snapped one.
    if (
      Math.abs(scroller.position - container.scrollTop) >
      devicePixel() + 0.01
    )
      scroller.position = container.scrollTop;
    const tick = (time: number) => {
      frame = 0;
      if (!windowShown()) return;
      if (!frameDue(last, time)) {
        frame = requestAnimationFrame(tick);
        return;
      }
      last = time;
      ticked.current = time;
      presentScroll(container, scroller.tick(time));
      if (scroller.running) frame = requestAnimationFrame(tick);
      else {
        restScroll(container);
        noteHeldRest(container, true);
      }
    };
    let fitted = container.clientWidth,
      aimed = NaN;
    const retarget = () => {
      const stacked = container
        .closest(".lyrics-page")
        ?.classList.contains("narrow");
      // Playback follows the line's centre, independent of artwork. Wide
      // lyrics still begin above centre and stop at the padded credits.
      // The Now playing card starts right under its header and keeps one
      // faded line above the current one, as Spicy Lyrics' card does.
      // Expanded over the whole panel, it reads like the lyrics page: the
      // song starts a third down and the current line stays centred.
      const card = compact && !container.closest(".lyric-preview.expanded");
      const focus = engine.scrollFocus(card, container.clientHeight);
      const centred = !card;
      // Minimal lyrics in full screen begin lower, as in Spicy Lyrics.
      const opening =
        settings.lyrics_minimal && !compact && container.closest(".immersive")
          ? 0.4
          : 0.28;
      const leadTopPx = `${engine.leadTop(card, compact, !!stacked, container.clientHeight, opening, focus, lines.current[0]?.offsetHeight ?? 0)}px`;
      if (container.style.getPropertyValue("--lead-top") !== leadTopPx) {
        container.style.setProperty("--lead-top", leadTopPx);
      }
      scroller.target = engine.scrollTarget(
        line.offsetTop,
        line.offsetHeight,
        centred,
        focus,
        container.clientHeight,
        container.scrollHeight,
      );
      // Credits in view stay whole: when a pause's dots open near the end,
      // the lyrics move up rather than the credits being pushed off the
      // bottom. The current line still stays in view.
      const credits = container.querySelector<HTMLElement>(
        ":scope > .lyric-end-credits",
      );
      const end = container.scrollHeight - container.clientHeight;
      let furthest = end;
      if (harmonies.length || backingFloor.current !== undefined) {
        const base = scroller.target;
        [scroller.target, furthest] = engine.backingTarget(
          base,
          backingFloor.current ?? NaN,
          lead?.offsetTop ?? NaN,
          Float64Array.from(
            harmonies.flatMap((index) => {
              const row = lines.current[Number(index)];
              return [row?.offsetTop ?? 0, row?.offsetHeight ?? 0];
            }),
          ),
          container.clientHeight,
          end,
        );
        backingFloor.current =
          scroller.target > base ? scroller.target : undefined;
      }
      // Read from the row above: held credits are sticky, which moves
      // their own offsetTop.
      const above = credits?.previousElementSibling as HTMLElement | null;
      const holding =
        !!above &&
        above.offsetTop + above.offsetHeight <
          scroller.target + container.clientHeight;
      // The card keeps its faded line above the current one even here;
      // aiming at the line's top edge slid it to the very top and back.
      if (holding)
        scroller.target = engine.heldTarget(
          scroller.target,
          line.offsetTop,
          card,
          focus,
          Math.min(end, furthest),
        );
      // The dots grow over half a second; a spring chasing them would let
      // the credits dip out of view first. Shifting in the same frame keeps
      // them still while the lyrics move up.
      // Measured from where the lyrics end, not the whole-pixel scroll
      // height, which lags the dots' fractional growth.
      const viewport = container.getBoundingClientRect();
      const scale = viewport.height / container.clientHeight || 1;
      const gap = () =>
        (viewport.bottom - above!.getBoundingClientRect().bottom) / scale;
      // The gap is kept from when the scroll rested, so rounding can't add
      // up while the dots keep growing.
      const held = heldEnd.current;
      const anchored =
        holding &&
        following &&
        !!held &&
        Math.abs(container.scrollTop - held.top) < 2;
      if (anchored) {
        const shift = held.gap - gap();
        if (shift > 0) {
          restScroll(container);
          container.scrollTop += shift;
          scroller.position = container.scrollTop;
          scroller.shiftGlide(shift);
        }
      }
      // A pause opening above held credits only pushes the lyrics up; the
      // scroll stays where it rested rather than re-aiming at the dots.
      if (anchored && line === waiting.current)
        scroller.target = container.scrollTop;
      heldEnd.current = !holding
        ? null
        : anchored
          ? { top: container.scrollTop, gap: held.gap }
          : held;
      // Pinned only once the credits really sit in view: pinning them while
      // the scroll is still on its way, or in a card too short to reach
      // the target, drew them over the lines still below.
      holdEnd.current = holding;
      container.toggleAttribute(
        "data-hold-end",
        holding && (anchored || creditsInView(container, above!)),
      );
      // Resting where the browser draws, the glide ends without a last
      // half-pixel snap as the sub-pixel offset is dropped.
      scroller.target = Math.max(
        0,
        Math.min(
          end,
          zoomedScrollScale()
            ? onPixelGrid(scroller.target)
            : container.scrollTop +
                onPixelGrid(scroller.target - container.scrollTop),
        ),
      );
      const rewrapped = container.clientWidth !== fitted;
      const shift = scroller.target - aimed;
      fitted = container.clientWidth;
      aimed = scroller.target;
      if (!following) {
        scroller.velocity = 0;
        restScroll(container);
        setReturnDirection(
          container.scrollTop > scroller.target ? "up" : "down",
        );
        return;
      }
      // Opening a side panel rewraps the lyrics. The current line stays where
      // it is on screen, and a scroll already under way carries on from there.
      if (rewrapped && frame) {
        scroller.position += shift;
        scroller.shiftGlide(shift);
        presentScroll(container, scroller.position);
        return;
      }
      if (
        reworded ||
        rewrapped ||
        !placed.current ||
        (compact && settings.lyrics_compact_snap && jumped.current) ||
        performance.now() - placedAt.current < 400
      ) {
        if (!placed.current) placedAt.current = performance.now();
        placed.current = true;
        reworded = false;
        cancelAnimationFrame(frame);
        frame = 0;
        scroller.place();
        restScroll(container);
        container.scrollTop = scroller.position;
        return;
      }
      // Smooth scrolling off: the browser's own smooth scroll, not the spring.
      const native = settings.lyrics_smooth_scroll === false;
      if (jumped.current && !settings.reduce_motion && !native)
        scroller.startGlide(container.scrollTop, performance.now());
      if (settings.reduce_motion || native) {
        restScroll(container);
        container.scrollTo({
          top: scroller.target,
          behavior: native && !settings.reduce_motion ? "smooth" : "instant",
        });
        scroller.place();
      } else if (!frame) {
        last = performance.now();
        // A new line mid-glide carries on from the last frame drawn;
        // restarting the clock here lost the time since then.
        if (!scroller.running || last - ticked.current > 100)
          scroller.start(last);
        frame = requestAnimationFrame(tick);
      }
    };
    retarget();
    const tops = reflow.current;
    reflow.current = null;
    if (tops) {
      const view = container.getBoundingClientRect();
      const near = (top: number) =>
        top > view.top - view.height && top < view.bottom + view.height;
      for (const row of container.children) {
        const from = tops.get(row);
        if (from === undefined) continue;
        const to = row.getBoundingClientRect().top,
          shift = from - to;
        if (Math.abs(shift) < 0.5 || (!near(from) && !near(to))) continue;
        row.animate([{ translate: `0 ${shift}px` }, { translate: "0 0" }], {
          duration: 500,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        });
      }
    }
    const observer = new ResizeObserver(retarget);
    observer.observe(container);
    container.ownerDocument.fonts?.addEventListener("loadingdone", retarget);
    observer.observe(line);
    if (lead && lead !== line) observer.observe(lead);
    container
      .querySelectorAll(".lyric-wait, :scope > .lyric-end-credits")
      .forEach((row) => observer.observe(row));
    const album = container
      .closest(".lyrics-page")
      ?.querySelector(".lyrics-album");
    if (album) observer.observe(album);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      container.ownerDocument.fonts?.removeEventListener("loadingdone", retarget);
    };
  }, [
    primary,
    backing,
    firstLead,
    following,
    lyrics,
    settings.reduce_motion,
    settings.lyric_size,
    settings.romanized,
    settings.lyrics_translations,
    settings.lyrics_minimal,
    settings.lyrics_smooth_scroll,
    settings.lyrics_compact_snap,
    footerMode,
    gap?.start,
  ]);
  useLayoutEffect(() => {
    // Held until follow mode resumes, so a jump while browsing still glides.
    if (following) jumped.current = false;
  }, [positionMs, following]);
  useEffect(() => {
    if (following || !lyrics.synced) return;
    if (performance.now() - browsedAt.current < 750) return;
    const container = scroll.current,
      line = lines.current[primary];
    if (!container || !line) return;
    const view = container.getBoundingClientRect(),
      box = line.getBoundingClientRect();
    if (
      engine.resumeFollowing(
        performance.now(),
        browsedAt.current,
        box.top,
        box.bottom,
        view.top,
        view.bottom,
      )
    )
      setFollowing(true);
  }, [positionMs, following, primary, lyrics.synced]);
  const highlighter = !!settings.lyrics_highlighter && lyrics.synced;
  const lyricSizeStyle = useLyricSizeStyle(settings.lyric_size);
  const singerColours = settings.lyrics_sections !== false;
  const showSections =
    singerColours && settings.lyrics_section_headings !== false;
  const songVoices = useMemo(
    () => (singerColours ? resolveSongVoices(lyrics.lines) : undefined),
    [lyrics, singerColours],
  );
  const voiceFades = !!songVoices && lyrics.synced && !settings.reduce_motion;
  const voiceFadeClock = playing && !cueLine ? readTime : undefined;
  const voicedLines = useMemo(() => {
    if (!songVoices) return [];
    const list: { index: number; end: number }[] = [];
    for (let index = 0; index < lyrics.lines.length; index++) {
      if (songVoices[index]?.lineRgb) {
        list.push({ index, end: song.vocalEnd(index) });
      }
    }
    return list;
  }, [lyrics, songVoices, song]);
  useLayoutEffect(() => {
    if (!voiceFades || !voicedLines.length) return;
    const painted = new Set<HTMLElement>();
    const mains = new Map<number, HTMLElement>();
    let frame = 0;
    let last = 0;
    const paint = (now = performance.now()) => {
      frame = 0;
      if (!windowShown()) return;
      if (voiceFadeClock && !frameDue(last, now)) {
        frame = requestAnimationFrame(paint);
        return;
      }
      last = now;
      const time = voiceFadeClock?.() ?? lyricTime;
      let pending = false;
      const seen = new Set<HTMLElement>();
      for (let i = 0; i < voicedLines.length; i++) {
        const { index, end } = voicedLines[i];
        const since = time - end;
        if (since < 0 || since >= VOICE_FADE_MS) continue;
        let main = mains.get(index);
        if (!main || !main.isConnected) {
          const found = lines.current[index]?.querySelector<HTMLElement>(
            ".lyric-main",
          );
          if (!found) continue;
          mains.set(index, found);
          main = found;
        }
        pending = true;
        seen.add(main);
        painted.add(main);
        main.style.setProperty(
          "--voice-presence",
          (1 - since / VOICE_FADE_MS).toFixed(4),
        );
      }
      for (const main of painted) {
        if (seen.has(main)) continue;
        main.style.removeProperty("--voice-presence");
        painted.delete(main);
      }
      if (pending && voiceFadeClock) frame = requestAnimationFrame(paint);
    };
    const wake = () => {
      if (windowShown() && !frame) paint();
    };
    const stopShown = onWindowShown(wake);
    paint();
    return () => {
      stopShown();
      cancelAnimationFrame(frame);
      for (const main of painted) main.style.removeProperty("--voice-presence");
    };
  }, [voiceFades, voiceFadeClock, lyricTime, voicedLines]);
  const scrollingWriters = useRef<HTMLDivElement>(null);
  const writersScroll = footerMode === "no_writers" && writerNames.length > 0;
  useLayoutEffect(() => {
    const container = scroll.current,
      credits = scrollingWriters.current;
    if (!writersScroll || !container || !credits) return;
    // Writers clear the bottom fade even when the lyrics never scroll.
    const observer = new IntersectionObserver(
      ([entry]) =>
        container.toggleAttribute(
          "data-writers-visible",
          entry.intersectionRatio >= 1,
        ),
      { root: container, threshold: 1 },
    );
    observer.observe(credits);
    return () => {
      observer.disconnect();
      container.removeAttribute("data-writers-visible");
    };
  }, [writersScroll, lyrics]);
  const rainbow = !!settings.lyrics_rainbow;
  useLayoutEffect(() => {
    if (rainbow && scroll.current) return watchRainbowRows(scroll.current);
  }, [
    rainbow,
    lyrics,
    highlighter,
    settings.lyrics_animator,
    settings.lyrics_sections,
    gap?.start,
  ]);
  const rightToLeft = useMemo(() => rightToLeftSong(lyrics.lines), [lyrics]);
  const flipDuet = !!settings.lyrics_flip_duet !== rightToLeft;
  const pinnedLayer = useRef<HTMLDivElement>(null);
  const sungSection = useRef(-1);
  // Include rests inside a section, but never pin a heading in a gap
  // between sections. Earlier overlapping vocals keep their heading.
  const sections = useMemo(() => {
    const spans: { start: number; end: number }[] = [];
    lyrics.lines.forEach((line, index) => {
      const end = song.vocalEnd(index);
      if (line.section) spans.push({ start: line.start_ms, end });
      else {
        const span = spans.at(-1);
        if (span) {
          span.start = Math.min(span.start, line.start_ms);
          span.end = Math.max(span.end, end);
        }
      }
    });
    return spans;
  }, [lyrics, song]);
  sungSection.current = lyrics.synced
    ? sections.findIndex(({ start, end }) => start <= lyricTime && lyricTime < end)
    : -1;
  const drawPinned = useCallback(() => {
    if (scroll.current && pinnedLayer.current)
      drawPinnedHeadings(
        scroll.current,
        pinnedLayer.current,
        sungSection.current,
      );
  }, []);
  const pinned = pinSections && showSections;
  // After every render: new words, pauses and settings all move the rows.
  useLayoutEffect(drawPinned);
  useLayoutEffect(() => {
    const container = scroll.current;
    if (!pinned || !container) return;
    const observer = new ResizeObserver(drawPinned);
    observer.observe(container);
    for (const copy of pinnedLayer.current?.children ?? [])
      observer.observe(copy);
    return () => {
      observer.disconnect();
      container.style.removeProperty("--section-room");
      for (const row of container.querySelectorAll("[data-pinned]"))
        row.removeAttribute("data-pinned");
    };
  }, [pinned, lyrics, drawPinned]);
  if (lyrics.instrumental) return null;
  return (
    <div
      className={`lyrics-display ${compact ? "compact" : ""} ${footerMode !== "off" ? "has-pinned-footer" : ""} ${!lyrics.synced ? "static-lyrics" : ""} ${settings.reduce_motion ? "reduce-motion" : ""} ${settings.lyrics_simple ? "simple-lyrics" : ""} ${settings.lyrics_right_align ? "lyrics-right" : ""} ${flipDuet ? "lyrics-flip-duet" : ""} ${settings.lyrics_wide_duet === false ? "" : "lyrics-wide-duet"} ${settings.lyrics_line_hover ? "lyrics-line-hover" : ""} ${hasDuet ? "has-duet" : ""} ${settings.lyrics_minimal && !compact ? "minimal" : ""} ${highlighter ? "highlighter" : ""} ${settings.lyrics_keep_overlaps !== false ? "keep-overlaps" : ""} ${lyrics.synced && song.allSung(lyricTime) ? "all-sung" : ""} ${settings.lyrics_credits_follow && song.endsOnRight(flipDuet || !!settings.lyrics_right_align) ? "credits-right" : ""}`}
      data-following={following}
      data-rainbow-lyrics={rainbowMode(rainbow, settings.reduce_motion)}
      data-apple-style={appleStyle || undefined}
      style={
        {
          ...(compact ? {} : lyricSizeStyle),
          ...(highlighter
            ? {
                "--highlighter-ink": markerColour(
                  settings.lyrics_highlighter_color,
                ),
              }
            : {}),
        } as CSSProperties
      }
    >
      <div
        className="lyric-scroll overlay-scroll-content"
        data-at-end={atEnd}
        onScroll={(event) => {
          const node = event.currentTarget;
          // Only the Now playing card fades its top by scroll distance. The
          // value stops changing once the fade is whole, so scrolling does
          // not restyle the lyrics on every frame.
          if (compact) {
            const scrolled = `${Math.min(80, Math.round(node.scrollTop))}px`;
            if (node.style.getPropertyValue("--scrolled") !== scrolled)
              node.style.setProperty("--scrolled", scrolled);
          }
          setAtEnd(
            node.scrollTop + node.clientHeight >= node.scrollHeight - 24,
          );
          noteHeldRest(node, false);
          drawPinned();
          if (!following)
            setReturnDirection(
              node.scrollTop > scroller.target ? "up" : "down",
            );
        }}
        ref={scroll}
        onWheel={(event) => {
          if (event.deltaY !== 0) browse();
        }}
        onTouchStart={browse}
        tabIndex={0}
        onKeyDown={(event) => {
          if (
            [
              "ArrowUp",
              "ArrowDown",
              "PageUp",
              "PageDown",
              "Home",
              "End",
            ].includes(event.key)
          )
            browse();
        }}
      >
        <div ref={leadSpace} className="lyric-spacer" />
        {gaps.has(-1) && waitingDots(gaps.get(-1)!)}
        {lyrics.lines.map((line, index) => {
          const voice = songVoices?.[index];
          // Early scroll starts a line early but a word-synced or voiced one
          // stays lit until its vocals end, so the singer tint fades from there.
          const playing =
            active.includes(index) ||
            ((line.words.length > 0 || !!voice?.lineRgb) &&
              line.start_ms <= scrollTime &&
              lyricTime < song.vocalEnd(index));
          const past = !playing && scrollTime >= song.vocalEnd(index);
          const distance = Math.abs(index - primary);
          const blur =
            !lyrics.synced || playing || settings.lyrics_text_blur === false
              ? 0
              : lineBlur(distance) * (compact ? 0.625 : 1);
          return (
            <Fragment key={`${line.start_ms}-${index}`}>
              {showSections && line.section && (
                <SectionHeading
                  line={line}
                  blur={blur}
                  voices={voice?.headingVoices}
                />
              )}
              <LyricRow
                index={index}
                line={line}
                action={lineActions[index]}
                playing={playing}
                past={past}
                voiceTail={past && distance <= 3}
                blur={blur}
                synced={lyrics.synced}
                highlighter={highlighter}
                appleStyle={appleStyle}
                voiceRgb={voice?.lineRgb}
                voiceRgbs={voice?.voiceRgbs}
                // A line keeps following the song until its last word ends,
                // even after the next line takes over, so the pen finishes
                // at the singing's pace; then it keeps all its ink. Lines
                // not being sung hold still, so they skip rendering.
                time={
                  playing && follows && highlighter
                    ? line.start_ms
                    : song.highlighterTime(
                        index,
                        highlighter,
                        playing,
                        lyricTime,
                      )
                }
                readTime={highlighter ? follows : undefined}
                translation={translationMode(settings) === "inline"}
              />
              {gaps.has(index) && waitingDots(gaps.get(index)!)}
            </Fragment>
          );
        })}
        {footerMode !== "full" && (!compact || writerNames.length > 0) && (
          <div
            className={`lyric-end-credits ${footerMode === "no_writers" && writerNames.length ? "lyric-writers-end" : ""}`}
            ref={scrollingWriters}
          >
            {writerCredits}
            {footerMode === "off" && (
              <div className={upNext ? "lyric-credits-row" : undefined}>
                <LyricCredits lyrics={lyrics} expanded />
                {upNext}
              </div>
            )}
          </div>
        )}
        {centresShort && (
          <div ref={endSpace} className="lyric-end-space" aria-hidden="true" />
        )}
      </div>
      {pinned && (
        <div
          ref={pinnedLayer}
          className="lyric-pinned-sections"
          aria-hidden="true"
        >
          {lyrics.lines.map(
            (line, index) =>
              line.section && (
                <SectionHeading
                  key={`${line.start_ms}-${index}`}
                  line={line}
                  blur={0}
                  voices={songVoices?.[index]?.headingVoices}
                />
              ),
          )}
        </div>
      )}
      {!compact && (
        <OverlayScrollbar
          scroll={scroll}
          label="Scroll lyrics"
          browse={browse}
          edgeSelector=".lyrics-page, .lyrics-popout"
          contentKey={lyrics}
        />
      )}
      {footerMode !== "off" && (
        <div
          ref={pinnedCredits}
          className="lyric-end-credits lyric-pinned-footer"
          role="region"
          aria-label="Pinned lyrics footer"
        >
          {footerMode === "full" && writerCredits}
          <div className={upNext ? "lyric-credits-row" : undefined}>
            <LyricCredits lyrics={lyrics} expanded />
            {upNext}
          </div>
        </div>
      )}
      {!following &&
        lyrics.synced &&
        settings.lyrics_follow_button !== false && (
          <button
            type="button"
            className={settings.liquid_glass ? "follow-lyrics glass-follow" : "follow-lyrics"}
            title="Return to current lyric"
            aria-label="Return to current lyric"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setFollowing(true)}
          >
            {returnDirection === "up" ? (
              <ChevronUp size={28} strokeWidth={2.5} />
            ) : (
              <ChevronDown size={28} strokeWidth={2.5} />
            )}
          </button>
        )}
    </div>
  );
}

/** The song's lyrics page in the in-app sheet; without a song, the person's
 *  profile in the browser. */
const openLyssnaCredit = (username: string, song?: string) =>
  void (
    song
      ? rpc("open_song_page", { songId: song })
      : rpc("open_link", {
          url: `https://lyssna.org/${encodeURIComponent(username)}`,
        })
  ).catch(() => {});

const APPLE_MUSIC_PICTURE = new URL("./apple-music.jpg", import.meta.url).href;

function ReviewerAvatar({
  person,
  layer,
}: {
  person: LyssnaReviewer;
  layer: number;
}) {
  const [avatar, setAvatar] = useState(
    person.avatar_url?.startsWith("https://") ? person.avatar_url : undefined,
  );
  const count = person.reviews;
  const name = `Reviewed by ${person.username}${count ? ` (${count} review ${count === 1 ? "action" : "actions"})` : ""}`;
  return (
    <button
      className="contributor-avatar reviewer-avatar"
      style={{ "--avatar-layer": layer } as CSSProperties}
      title={name}
      aria-label={name}
      onClick={() => openLyssnaCredit(person.username)}
    >
      <UserRound aria-hidden="true" />
      {avatar && (
        <img src={avatar} alt="" onError={() => setAvatar(undefined)} />
      )}
    </button>
  );
}

function ContributorAvatar({
  person,
  layer,
  song,
}: {
  person: LyssnaCredit;
  layer: number;
  song?: string;
}) {
  const [avatar, setAvatar] = useState(
    person.source === "apple_music"
      ? APPLE_MUSIC_PICTURE
      : person.username && person.avatar_url?.startsWith("https://")
        ? person.avatar_url
        : undefined,
  );
  const name = person.username || "Deleted user";
  const share = `${name}: ${Math.round(person.share)}% of these lyrics (${Math.round(person.text_share)}% of the words, ${Math.round(person.timing_share)}% of the timing)`;
  const face = (
    <>
      <UserRound aria-hidden="true" />
      {avatar && (
        <img src={avatar} alt="" onError={() => setAvatar(undefined)} />
      )}
    </>
  );
  const style = { "--avatar-layer": layer } as CSSProperties;
  return person.username ? (
    <button
      className="contributor-avatar"
      style={style}
      title={share}
      aria-label={name}
      onClick={() => openLyssnaCredit(name, song)}
    >
      {face}
    </button>
  ) : (
    <span
      className="contributor-avatar"
      style={style}
      role="img"
      title={share}
      aria-label={name}
    >
      {face}
    </span>
  );
}

/** "Contributors:" with up to five stacked avatars, largest share first, and
 *  up to two of them named: those with more than 30% of the lyrics, or at
 *  least 30% of the words or of the timing. */
function LyssnaContributors({
  credits,
  reviewers = [],
  song,
}: {
  credits: LyssnaCredit[];
  reviewers?: LyssnaReviewer[];
  song?: string;
}) {
  const ranked = [...credits].sort((a, b) => b.share - a.share);
  // The reviewer who approved them sits second in the stack, unless they
  // already have a contributor's place.
  const reviewer = ranked.length
    ? reviewers.find(
        (person) =>
          person?.user_id &&
          person.username &&
          ranked.every((credit) => credit.user_id !== person.user_id),
      )
    : undefined;
  const shown = ranked.slice(0, reviewer ? 4 : 5);
  const stack: (LyssnaCredit | LyssnaReviewer)[] = [...shown];
  if (reviewer) stack.splice(1, 0, reviewer);
  const named = shown
    .filter(
      (person) =>
        ranked.length === 1 ||
        person.share > 30 ||
        person.text_share >= 30 ||
        person.timing_share >= 30,
    )
    .slice(0, 2);
  return (
    <span className="lyssna-contributors">
      <span>Contributors:</span>
      <span className="contributor-avatars">
        {stack.map((person, index) =>
          person === reviewer ? (
            <ReviewerAvatar
              key={`reviewer-${reviewer.user_id}`}
              person={reviewer}
              layer={stack.length - index}
            />
          ) : (
            <ContributorAvatar
              key={person.user_id ?? `deleted-${index}`}
              person={person as LyssnaCredit}
              layer={stack.length - index}
              song={song}
            />
          ),
        )}
      </span>
      {named.length > 0 && (
        <span className="contributor-names">
          {named.map((person, index) => (
            <span key={person.user_id ?? `deleted-${index}`}>
              {person.username ? (
                <button
                  className="contributor-name"
                  onClick={() => openLyssnaCredit(person.username!, song)}
                >
                  <Marquee text={person.username} className="community-name">
                    {person.username}
                  </Marquee>
                </button>
              ) : (
                "Deleted user"
              )}
              {index < named.length - 1 && ","}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

const LYRIC_SOURCE_NAMES: Record<string, string> = {
  lyssna: "Lyssna",
  apple_music: "Apple Music",
  apple: "Apple Music",
  spotify: "Spotify",
  ytmusic: "YouTube Music",
  youtube_music: "YouTube Music",
  lrclib: "LRCLIB",
  unison: "Unison",
  lrcred: "lrc.red",
  "lrc.red": "lrc.red",
};

export function lyricSourceName(source: string): string {
  return (
    LYRIC_SOURCE_NAMES[source] ??
    LYRIC_SOURCE_NAMES[source.toLowerCase()] ??
    (source ? source[0].toUpperCase() + source.slice(1) : source)
  );
}

const LyricCredits = memo(function LyricCredits({
  lyrics,
  expanded = false,
}: {
  lyrics: Lyrics;
  expanded?: boolean;
}) {
  const source = lyricSourceName(lyrics.source);
  const uncuratedNote = lyrics.uncurated && (
    <span className="lyrics-curation-note">
      These lyrics have not yet been curated
    </span>
  );
  const offered = lyrics.other_sync;
  const syncOffer = offered && (
    <span className="lyrics-curation-note">
      {offered === "apple" ? "Apple Music" : "Community"} sync available.{" "}
      <button
        className="lyrics-sync-switch"
        aria-label={`Switch to the ${offered === "apple" ? "Apple Music" : "community"} sync`}
        onClick={() =>
          void rpc("set_lyrics_song_source", { source: offered }).catch(
            () => {},
          )
        }
      >
        Switch
      </button>
    </span>
  );
  const credits = lyrics.credits?.filter(
    (person) => person.source !== "apple_music" || person.share >= 50,
  );
  if (lyrics.source === "lyssna" && credits?.length) {
    // Lyrics that are mostly Apple Music's original sync credit Apple Music first.
    const top = credits.reduce((best, person) =>
      person.share > best.share ? person : best,
    );
    const provider = top.source === "apple_music" ? "Apple Music" : "Lyssna";
    return (
      <div
        className={`lyric-source community-credits lyssna-credits ${expanded ? "expanded" : ""}`}
      >
        <span className="community-lead">Lyrics provided by: {provider}</span>
        <LyssnaContributors
          credits={credits}
          reviewers={lyrics.reviewers}
          song={lyrics.song_id}
        />
        {uncuratedNote}
        {syncOffer}
      </div>
    );
  }
  return (
    <div className={`lyric-source ${expanded ? "expanded" : ""}`}>
      {lyrics.source_credit && lyrics.source === "apple_music" ? (
        <>
          {"Lyrics provided by: "}
          <button
            className="community-profile"
            onClick={() =>
              void rpc("open_link", { url: lyrics.source_credit!.url }).catch(
                () => {},
              )
            }
            disabled={!lyrics.source_credit.url.startsWith("https://")}
          >
            Apple Music
          </button>
        </>
      ) : lyrics.unison ? (
        <UnisonCredit submitter={lyrics.unison} />
      ) : lyrics.source_credit ? (
        <button
          className="community-profile"
          onClick={() =>
            void rpc("open_link", { url: lyrics.source_credit!.url }).catch(
              () => {},
            )
          }
          disabled={!lyrics.source_credit.url.startsWith("https://")}
        >
          {lyrics.source_credit.text}
        </button>
      ) : (
        "Lyrics provided by: "
      )}
      {lyrics.source_credit ? null : lyrics.source === "lrc.red" ? (
        <button
          className="community-profile"
          onClick={() =>
            void rpc("open_link", { url: "https://lrc.red/" }).catch(() => {})
          }
        >
          lrc.red
        </button>
      ) : (
        source
      )}
      {lyrics.estimated_words
        ? lyrics.estimated_lines
          ? " (+ estimated line and word timing)"
          : " (+ estimated word timing)"
        : lyrics.syllable_splits
          ? " (+ syllable splits)"
          : lyrics.split_words && " (+ extra splits)"}
      {uncuratedNote}
      {syncOffer}
    </div>
  );
});

/** "Chorus · Dante" above the line a section starts, on its singer's side. */
const SectionHeading = memo(function SectionHeading({
  line,
  blur,
  voices,
}: {
  line: Line;
  blur: number;
  voices?: readonly HeadingVoice[];
}) {
  const singer = line.section_singer?.trim() ?? "";
  return (
    <div
      className={`lyric-section ${line.opposite ? "opposite" : ""}`}
      dir={textDirection(`${line.section ?? ""} ${singer}`)}
      style={{ "--blur": `${blur}px` } as CSSProperties}
    >
      <span>{line.section}</span>
      {singer && (
        <>
          <span className="lyric-section-dot" aria-hidden="true">
            ·
          </span>
          <span className="lyric-section-singer">
            {voices?.length
              ? voices.map((voice, index) => (
                  <Fragment key={index}>
                    {voice.before}
                    <span
                      className="lyric-section-voice"
                      style={{ "--voice-rgb": voice.rgb } as CSSProperties}
                    >
                      {voice.name}
                    </span>
                  </Fragment>
                ))
              : singer}
          </span>
        </>
      )}
    </div>
  );
});

/** Static lyric markup. LyricAnimator moves the syllables and letters. */

/** One lyric line. Memoised: while a song plays only the lines whose role,
 *  blur or ink changes render again, not every word of every line. */
const LyricRow = memo(function LyricRow({
  line,
  action,
  playing,
  past,
  voiceTail,
  blur,
  synced,
  highlighter,
  appleStyle,
  voiceRgb,
  voiceRgbs,
  time,
  readTime,
  translation,
  index,
}: {
  line: Line;
  index: number;
  action: {
    ref: (element: HTMLButtonElement | null) => void;
    click: () => void;
  };
  playing: boolean;
  past: boolean;
  voiceTail?: boolean;
  blur: number;
  synced: boolean;
  highlighter: boolean;
  appleStyle: boolean;
  voiceRgb?: string;
  voiceRgbs?: readonly string[];
  time: number;
  readTime?: () => number;
  translation?: boolean;
}) {
  const sharedLine =
    !!voiceRgb &&
    !highlighter &&
    line.words.some(
      (word) => (wordVoiceRgb(word, voiceRgbs) ?? voiceRgb) !== voiceRgb,
    );
  return (
    <button
      ref={action.ref}
      data-line-start={line.start_ms}
      data-line-end={line.end_ms}
      className={`lyric-line ${playing ? "active" : ""} ${line.background ? "background-vocal" : ""} ${line.opposite ? "opposite" : ""} ${line.sung_by ? `sung-${line.sung_by}` : ""} ${voiceRgb ? "has-voice" : ""} ${sharedLine ? "shared-line" : ""} ${voiceRgb && voiceTail ? "voice-tail" : ""} ${past ? "past" : ""}`}
      style={
        {
          "--blur": `${blur}px`,
          ...(voiceRgb && { "--voice-rgb": voiceRgb }),
        } as CSSProperties
      }
      dir={lineDirection(line)}
      data-review-line={index}
      onClick={action.click}
      disabled={!synced}
      // Clicking seeks without taking focus, so Space stays with play and
      // pause.
      onMouseDown={(event) => event.preventDefault()}
    >
      <span className="lyric-main">
        {highlighter ? (
          <HighlighterWords
            line={line}
            time={time}
            readTime={readTime}
            appleStyle={appleStyle}
          />
        ) : (
          <LyricWords
            line={line}
            voiceRgbs={voiceRgbs}
            appleStyle={appleStyle}
          />
        )}
      </span>
      {/* Lyrics can carry translations, such as Chinese under English; like
          Spicy Lyrics they stay hidden unless asked for. */}
      {line.reading && (
        // Sung like the line above it, with calmer motion.
        <span
          className="lyric-romanization sung"
          dir={lineDirection(line.reading)}
        >
          <LyricWords line={line.reading} appleStyle={appleStyle} />
        </span>
      )}
      {translation &&
        (line.translatedLine ? (
          <span
            className="lyric-translation sung"
            dir={lineDirection(line.translatedLine)}
          >
            <LyricWords line={line.translatedLine} appleStyle={appleStyle} />
          </span>
        ) : (
          line.translation && (
            <span
              className="lyric-translation"
              dir={textDirection(line.translation)}
            >
              {line.translation}
            </span>
          )
        ))}
    </button>
  );
});

const LyricWords = memo(function LyricWords({
  line,
  voiceRgbs,
  appleStyle,
}: {
  line: Line;
  voiceRgbs?: readonly string[];
  appleStyle: boolean;
}) {
  const groups = useMemo(() => wordGroups(line.words), [line]);
  if (!line.words.length)
    return <span className="lyric-plain">{line.text.split(/(\s+)/u).map((part, index) =>
      part.trim() ? <span className="review-plain-word" data-keep={/[-‐]/u.test(part) && !repeatingRun([{ text: part }]) || undefined} key={index}>{part}</span> : part)}</span>;
  return (
    <>
      {groups.flatMap((group, index) => {
        const repeat = repeatingRun(group);
        const runs: (typeof group)[] = [[]];
        group.forEach((word, part) => {
          runs.at(-1)!.push(word);
          if (repeat && part < group.length - 1 && /[-‐]$/u.test(word.text))
            runs.push([]);
        });
        let offset = 0;
        const appleTiming = appleStyle ? appleWordTiming(group) : undefined;
        return runs.map((run, piece) => {
          const at = offset;
          offset += run.length;
          return (
            <LyricWord
              key={`${index}-${piece}`}
              words={run}
              offset={at}
              total={group.length}
              voiceRgbs={voiceRgbs}
              appleTiming={appleTiming}
            />
          );
        });
      })}
    </>
  );
});

export function TimedLyricsPreview({
  state,
  onPlayer,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
}) {
  const { time: current, readTime } = useLyricClock(state, state.lyrics);
  // Re-render when romanized lyrics finish converting.
  useRomanization();
  useLyricGuides(state.settings);
  const analysis = useTimingAnalysis(
    state.lyrics,
    state.playback.item,
    state.settings,
  );
  const shown = filterWords(
    displayLyrics(
      state.lyrics,
      !!state.settings.experimental_word_sync,
      romanizeFor(state.settings, false),
      state.playback.item?.duration_ms,
      syllableMode(state.settings),
      analysis,
    ),
    state.settings.lyrics_word_filter,
  );
  const lyrics = useTranslations(shown, state.lyrics, state.settings, false);
  return lyrics ? (
    <LyricsDisplay
      lyrics={lyrics}
      writers={state.playback.item?.songwriters}
      positionMs={current}
      readTime={readTime}
      playing={state.playback.is_playing}
      settings={state.settings}
      songStartMs={lyricOffset(state.settings, state.playback.item?.uri)}
      compact
      onSeek={(ms) =>
        onPlayer({ command: "seek", positionMs: lyricSeek(state, ms) })
      }
    />
  ) : null;
}

const LYRICS_CARD_KEY = "lyssna.npv-lyrics-card";
type LyricsCardView = { open: boolean; expanded: boolean };
function savedCardView(): LyricsCardView {
  try {
    const saved = JSON.parse(localStorage.getItem(LYRICS_CARD_KEY) ?? "{}");
    return { open: saved.open !== false, expanded: saved.expanded === true };
  } catch {
    return { open: true, expanded: false };
  }
}
/** Spicy Lyrics' Now Playing lyrics card: open the lyrics page, expand the
 * card over the whole panel, or fold it down to its header. */
function LyricsCard({
  state,
  onPlayer,
  onLyrics,
  onExpand,
  folded = false,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  onLyrics: () => void;
  onExpand: (expanded: boolean) => void;
  folded?: boolean;
}) {
  const seasonal = seasonalSettings(state.settings);
  const winter = useWinter(
    seasonal.snowfall,
    seasonal.snowAll,
    state.playback.item?.uri,
    state.lyrics?.winter,
    seasonal.offset,
  );
  const [saved, setSaved] = useState(savedCardView);
  // While the TTML Creator is open the card folds without forgetting the
  // layout the listener chose; changes made meanwhile last until it closes.
  const [visit, setVisit] = useState<LyricsCardView | null>(
    folded ? { open: false, expanded: false } : null,
  );
  useEffect(() => {
    setVisit(folded ? { open: false, expanded: false } : null);
  }, [folded]);
  const view = visit ?? saved;
  const setView = visit ? setVisit : setSaved;
  const expanded = view.open && view.expanded;
  useEffect(() => {
    try {
      localStorage.setItem(LYRICS_CARD_KEY, JSON.stringify(saved));
    } catch {
      // A remembered layout is a convenience; the card works without it.
    }
  }, [saved]);
  useEffect(() => {
    onExpand(expanded);
    return () => onExpand(false);
  }, [expanded, onExpand]);
  return (
    <article
      className={`now-card lyric-preview ${view.open ? "" : "collapsed"} ${expanded ? "expanded" : ""}`}
      data-frost={(winter && seasonal.frost) || undefined}
      data-icy-glow={(winter && seasonal.glow) || undefined}
    >
      <div className="card-heading">
        <span>Lyrics</span>
        <div className="lyric-card-controls">
          <button
            className="lyric-card-control"
            onClick={onLyrics}
            title="Open lyrics"
          >
            <PanelLeftOpen size={18} />
          </button>
          <button
            className="lyric-card-control"
            onClick={() =>
              // Expanding a folded card opens it in the same step.
              setView({ open: true, expanded: !expanded })
            }
            title={expanded ? "Exit expanded lyrics" : "Expand lyrics"}
            aria-pressed={expanded}
          >
            {expanded ? (
              <FoldVertical size={18} />
            ) : (
              <UnfoldVertical size={18} />
            )}
          </button>
          <button
            className="lyric-card-control lyric-card-toggle"
            onClick={() => setView({ open: !view.open, expanded: false })}
            title={view.open ? "Hide lyrics" : "Show lyrics"}
            aria-expanded={view.open}
          >
            <ChevronUp size={18} />
          </button>
        </div>
      </div>
      {view.open && <TimedLyricsPreview state={state} onPlayer={onPlayer} />}
    </article>
  );
}

type Links = {
  onAlbum: (album: Album) => void;
  onArtist: (artist: Artist) => void;
};
export { DJArtwork };
export function DJPresentation({ playing }: { playing: boolean }) {
  return (
    <div className="dj-presentation" data-ask-dj>
      <DJArtwork />
      <div>
        <h2>DJ</h2>
        <p>{playing ? "Speaking…" : "Paused"}</p>
      </div>
    </div>
  );
}
/** Lyric views narrower than this stack a small header above the lyrics.
 * Low enough that a 1440px laptop with Now playing open keeps the
 * side-by-side layout (about 730px). */
const NARROW_LYRICS_PX = 640;
function useNarrowLyrics() {
  const page = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = page.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setNarrow(entry.contentRect.width < NARROW_LYRICS_PX),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [page, narrow] as const;
}
/** The toolbar shows while the pointer moves over the lyrics and fades a
 *  second after it stops. Kept as a data attribute so frequent re-renders
 *  of the page do not reset it. */
function useLyricsTools(page: RefObject<HTMLElement | null>) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wakeTools = () => {
    const element = page.current;
    if (!element) return;
    element.dataset.tools = "awake";
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      delete element.dataset.tools;
    }, 750);
  };
  const sleepTools = () => {
    clearTimeout(timer.current);
    if (page.current) delete page.current.dataset.tools;
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return { wakeTools, sleepTools };
}
function DJLyricsPage({
  state,
  onPlayer,
  immersive,
  children,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  immersive?: boolean;
  children?: ReactNode;
}) {
  const [page, narrow] = useNarrowLyrics();
  const { wakeTools, sleepTools } = useLyricsTools(page);
  const playing = state.playback.is_playing;
  return (
    <section
      ref={page}
      className={`lyrics-page dj-view ${narrow ? "narrow" : ""} ${state.settings.reduce_motion ? "reduce-motion" : ""}`}
      onMouseMove={wakeTools}
      onKeyDownCapture={wakeTools}
      onMouseLeave={sleepTools}
    >
      {children}
      <Ambience
        image={DJ_COVER}
        reduceMotion={state.settings.reduce_motion}
        animate={state.playback.is_playing}
      />
      <div className="lyrics-body dj-lyrics-message" role="status">
        <DJVoiceRing
          live={state.playback.is_playing && !state.settings.reduce_motion}
        />
        <h2>
          {state.playback.is_playing ? "DJ is speaking…" : "DJ is paused"}
        </h2>
        <p>
          Your DJ is setting up what plays next. Lyrics return when the next
          song starts.
        </p>
      </div>
      {immersive && (
        <div className="lyrics-fullscreen-controls">
          <div className="lyrics-fullscreen-buttons">
            <button
              className="icon-button lyrics-fullscreen-skip"
              title="Previous song"
              onClick={() => onPlayer({ command: "previous" })}
            >
              <SkipPreviousIcon />
            </button>
            <button
              className="icon-button lyrics-fullscreen-play"
              aria-label={playing ? "Pause" : "Play"}
              onClick={() => onPlayer({ command: playing ? "pause" : "play" })}
            >
              {playing ? <FullscreenPauseIcon /> : <FullscreenPlayIcon />}
            </button>
            <button
              className="icon-button lyrics-fullscreen-skip"
              title="Next song"
              onClick={() => onPlayer({ command: "next" })}
            >
              <SkipNextIcon />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
function AdLyricsPage({
  state,
  onPlayer,
  children,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  children?: ReactNode;
}) {
  const [page, narrow] = useNarrowLyrics();
  const ad = state.playback.ad!;
  return (
    <section
      ref={page}
      className={`lyrics-page ad-view ${narrow ? "narrow" : ""} ${state.settings.reduce_motion ? "reduce-motion" : ""}`}
    >
      {children}
      {ad.thumbnail_url && (
        <Ambience
          image={ad.thumbnail_url}
          reduceMotion={state.settings.reduce_motion}
          animate={state.playback.is_playing}
        />
      )}
      <div className="lyrics-body ad-lyrics-message" role="status">
        <AdFrame
          poster={ad.thumbnail_url ?? undefined}
          alt={ad.title || "Advertisement"}
        />
        <h2>{ad.title || "Advertisement"}</h2>
        <p>
          {ad.author && ad.author !== "YouTube Music"
            ? `Advertisement · ${ad.author}`
            : "Advertisement · Lyrics return when the song resumes."}
        </p>
        {ad.skippable ? (
          <button
            type="button"
            className="pill outline ad-lyrics-skip"
            onClick={() => onPlayer({ command: "skip_ad" })}
          >
            Skip ad
          </button>
        ) : ad.skip_in_sec != null && ad.skip_in_sec > 0 ? (
          <span className="player-ad-countdown">Skip in {ad.skip_in_sec}s</span>
        ) : null}
      </div>
    </section>
  );
}
export function LyricsPage(props: Parameters<typeof SongLyricsPage>[0]) {
  return props.state.playback.ad ? (
    <AdLyricsPage state={props.state} onPlayer={props.onPlayer}>
      {props.children}
    </AdLyricsPage>
  ) : props.state.narrating ? (
    <DJLyricsPage
      state={props.state}
      onPlayer={props.onPlayer}
      immersive={props.immersive}
    >
      {props.children}
    </DJLyricsPage>
  ) : (
    <SongLyricsPage {...props} />
  );
}
/** The credits fit whole where they would sit unpinned. Pinned, they would
 *  otherwise be pulled up over the lines above them. */
function creditsInView(container: HTMLElement, above: HTMLElement) {
  const credits = above.nextElementSibling as HTMLElement | null;
  const height = credits
    ? credits.offsetHeight + parseFloat(getComputedStyle(credits).marginTop)
    : 0;
  return (
    above.offsetTop + above.offsetHeight + height <=
    container.scrollTop + container.clientHeight + 2
  );
}
// Scroll offsets, and layers that are not animating, are drawn on whole
// device pixels, so a slowing glide crawled a pixel every few frames. The
// scroll keeps to that grid and the remainder is drawn as a translate,
// which Chrome only places between pixels while the layer is animating.
const subpixelHolds = new WeakMap<HTMLElement, Animation>();
// Firefox does not fold an enclosing iframe's CSS zoom into devicePixelRatio,
// while WebRender still snaps the scrolled layer to screen pixels.
let cachedZoomScale: number | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("resize", () => {
    cachedZoomScale = null;
  });
}
function zoomedScrollScale() {
  if (cachedZoomScale !== null) return cachedZoomScale;
  const dpr = window.devicePixelRatio || 1;
  try {
    const frame = window.frameElement;
    if (frame) {
      const zoom = parseFloat(getComputedStyle(frame).zoom);
      const parentDpr = window.parent?.devicePixelRatio || dpr;
      if (
        zoom > 0 &&
        Math.abs(zoom - 1) > 0.001 &&
        Math.abs(dpr - parentDpr) < 0.01
      )
        return (cachedZoomScale = dpr * zoom);
    }
  } catch {}
  return (cachedZoomScale = 0);
}
const scrollScale = () => zoomedScrollScale() || window.devicePixelRatio || 1;
const devicePixel = () => 1 / scrollScale();
const onPixelGrid = (value: number) => {
  const scale = scrollScale();
  return Math.round(value * scale) / scale;
};
// Steps from the current offset, which is on the grid the browser uses;
// that grid need not start at zero.
function presentScroll(container: HTMLElement, position: number) {
  const zoomed = zoomedScrollScale();
  const scale = zoomed || window.devicePixelRatio || 1;
  const pixel = 1 / scale;
  let drawn: number;
  if (zoomed) {
    const snapped = Math.round(position * scale) / scale;
    container.scrollTop = snapped;
    const clamped = Math.abs(container.scrollTop - snapped) > pixel * 0.55;
    drawn = clamped
      ? container.scrollTop
      : Math.round(container.scrollTop * scale) / scale;
  } else {
    const from = container.scrollTop;
    container.scrollTop = from + Math.round((position - from) * scale) / scale;
    drawn = container.scrollTop;
  }
  const rest = drawn - position;
  const offset = Math.abs(rest) > 0.001 && Math.abs(rest) <= pixel;
  if (offset && !subpixelHolds.has(container) && container.animate)
    subpixelHolds.set(
      container,
      container.animate(
        [
          { transform: "translateY(0px)" },
          { transform: "translateY(0.001px)" },
        ],
        { duration: 1e9 },
      ),
    );
  container.style.translate = offset ? `0 ${rest.toFixed(3)}px` : "";
}
function restScroll(container: HTMLElement) {
  container.style.translate = "";
  subpixelHolds.get(container)?.cancel();
  subpixelHolds.delete(container);
}
/** Up next pops in this long before the song ends. */
const UP_NEXT_LEAD_MS = 30_000;
const OUTRO_DELAY_MS = 1_500;
const OUTRO_MIN_MS = 8_000;
const INTRO_LEAD_MS = 1_500;
// Shorter than this, the video would only flash up before the lyrics.
const INTRO_MIN_MS = 4_000;
/** The longest exit in the Up next styles; content is dropped after it. */
const UP_NEXT_EXIT_MS = 220;
type UpNextBody = { track: Track; leaving: boolean; first: boolean };
/** The next song beside the credits. It rises in, leaves the way it came,
 *  and crossfades when the queue changes while it shows. */
function UpNext({
  track,
  reduceMotion,
  onPlay,
}: {
  track?: Track;
  reduceMotion: boolean;
  onPlay: (track: Track) => void;
}) {
  const [bodies, setBodies] = useState<UpNextBody[]>([]);
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(track);
  latest.current = track;
  const uri = track?.uri;
  useEffect(() => {
    const next = latest.current;
    if (!next) {
      setLeaving(true);
      const timer = setTimeout(() => {
        setBodies([]);
        setLeaving(false);
      }, UP_NEXT_EXIT_MS);
      return () => clearTimeout(timer);
    }
    setLeaving(false);
    setBodies((old) => {
      const live = old.filter((body) => !body.leaving);
      if (live.at(-1)?.track.uri === next.uri) return old;
      if (!live.length) return [{ track: next, leaving: false, first: true }];
      return [
        ...live.map((body) => ({ ...body, leaving: true })),
        { track: next, leaving: false, first: false },
      ];
    });
  }, [uri]);
  const swapping = bodies.some((body) => body.leaving);
  useEffect(() => {
    if (!swapping) return;
    const timer = setTimeout(
      () => setBodies((old) => old.filter((body) => !body.leaving)),
      UP_NEXT_EXIT_MS,
    );
    return () => clearTimeout(timer);
  }, [swapping]);
  if (!bodies.length) return null;
  return (
    <div className={`lyrics-up-next${leaving ? " leaving" : ""}`}>
      {bodies.map((body) => {
        const song =
          !body.leaving && track?.uri === body.track.uri ? track : body.track;
        const artists = artistNames(song);
        return (
          <button
            key={song.uri}
            className={`lyrics-up-next-body${body.first ? " first" : ""}${body.leaving ? " leaving" : ""}`}
            tabIndex={body.leaving || leaving ? -1 : undefined}
            data-context-route={song.id ? `track:${song.id}` : undefined}
            onClick={() => onPlay(song)}
          >
            <Cover images={song.album.images} />
            <span className="lyrics-up-next-text">
              <small>Up Next</small>
              <Marquee
                className="lyrics-up-next-title"
                text={song.name}
                reduceMotion={reduceMotion}
              >
                {song.name}
              </Marquee>
              {artists && (
                <Marquee
                  className="lyrics-up-next-artist"
                  text={artists}
                  reduceMotion={reduceMotion}
                >
                  {artists}
                </Marquee>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
/** The song after this one, with details the queue report may lack filled
 *  from songs Lyssna already knows. */
const needsTrackDetails = (item?: Track) =>
  !!item && (!item.name || !item.artists.length || !item.album.images.length);

function useUpNext(state: AppState) {
  const next = state.details.queue[0];
  const needsFill = needsTrackDetails(next);
  const known = useMemo(
    () =>
      needsFill
        ? knownTracks([
            state.tracks,
            ...Object.values(state.pages).map((page) => page.tracks),
          ])
        : null,
    [needsFill, state.tracks, state.pages],
  );
  const filled = useMemo(
    () => (next && known ? fillFromKnown(next, known) : next),
    [next, known],
  );
  return state.settings.lyrics_up_next === false ||
    state.narrating ||
    // Repeat-one plays this song again, so nothing else is next.
    state.playback.repeat_state === "track" ||
    !next?.name ||
    next.uri === state.playback.item?.uri
    ? undefined
    : filled;
}

/** Over a Canvas, the shorter of the title and the year-and-artists line sits
 *  on top. Both lines keep their own bottom offsets, which differ between
 *  layouts, so they trade places by shifting past each other. */
function useShortestFirst(
  details: React.RefObject<HTMLDivElement | null>,
  active: boolean,
  key: string,
) {
  useLayoutEffect(() => {
    const element = details.current;
    if (!element) return;
    const title = element.querySelector<HTMLElement>(":scope > .lyrics-title");
    const artists = element.querySelector<HTMLElement>(
      ":scope > .lyrics-artists",
    );
    const reset = () => {
      delete element.dataset.shortestFirst;
      element.style.removeProperty("--title-shift");
      element.style.removeProperty("--artists-shift");
    };
    if (!active || !title || !artists) return reset;
    const update = () => {
      const titleWidth =
        title.querySelector<HTMLElement>(".marquee-content")?.scrollWidth ??
        title.scrollWidth;
      const artistsWidth = [...artists.children].reduce((total, part) => {
        const content = part.querySelector<HTMLElement>(".marquee-content");
        return total + (content ?? (part as HTMLElement)).scrollWidth;
      }, 0);
      if (!artistsWidth || titleWidth <= artistsWidth) return reset();
      // Measured without transforms, so the swap never feeds back into itself.
      const titleBottom = title.offsetTop + title.offsetHeight;
      const artistsBottom = artists.offsetTop + artists.offsetHeight;
      element.dataset.shortestFirst = "";
      element.style.setProperty(
        "--artists-shift",
        `${title.offsetTop - artists.offsetTop}px`,
      );
      element.style.setProperty(
        "--title-shift",
        `${artistsBottom - titleBottom}px`,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(element.parentElement ?? element);
    observer.observe(title);
    observer.observe(artists);
    update();
    return () => {
      observer.disconnect();
      reset();
    };
  }, [details, active, key]);
}

function SongLyricsPage({
  state,
  onPlayer,
  onAlbum,
  onArtist,
  onImport,
  onRetry,
  onCreate,
  notify,
  marksInstrumental = false,
  onSave,
  onCanvasActive,
  immersive = false,
  queueOpen = false,
  banner,
  children,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  onImport: () => void;
  onRetry: () => void;
  /** Opens the TTML Creator to sync this song. */
  onCreate?: () => void;
  notify?: (message: string, error?: boolean) => void;
  /** Trusted or higher on Lyssna, so the song can be sent as instrumental. */
  marksInstrumental?: boolean;
  onSave: (track: Track) => void;
  onCanvasActive?: (active: boolean) => void;
  immersive?: boolean;
  /** The open queue already lists the next song. */
  queueOpen?: boolean;
  /** Stays on the page itself, where full screen moves the toolbar into the
   *  artwork. */
  banner?: ReactNode;
  children?: ReactNode;
} & Links) {
  const offset = lyricOffset(state.settings, state.playback.item?.uri);
  const durationMs = state.playback.item?.duration_ms ?? 0;
  const seekStepMs = Math.min(250, Math.max(50, durationMs / 1500));
  const moments = useMemo(
    () => lyricMoments(state.lyrics, state.settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      state.lyrics,
      state.settings.space_gravity,
      state.settings.lyrics_early_scroll,
      state.settings.lyrics_early_scroll_ms,
    ],
  );
  const {
    position: songTime,
    wait,
    read,
  } = usePlaybackClock(
    state,
    0,
    moments &&
      ((at) =>
        `${moments(at + offset)}|${Math.floor(at / seekStepMs)}|${durationMs - at <= UP_NEXT_LEAD_MS}`),
  );
  const current = songTime - wait + offset,
    track = state.playback.item;
  const shift = offset - wait;
  const readTime = useCallback(() => read() + shift, [read, shift]);
  const lyricSizeStyle = useLyricSizeStyle(state.settings.lyric_size);
  const seasonal = seasonalSettings(state.settings);
  const winter = useWinter(
    seasonal.snowfall,
    seasonal.snowAll,
    track?.uri,
    state.lyrics?.winter,
    seasonal.offset,
  );
  const playerVolume = useRef(1);
  playerVolume.current =
    (state.playback.device.volume_percent ??
      state.settings.volume_percent ??
      100) / 100;
  const readPlayerVolume = useCallback(() => playerVolume.current, []);
  const upNext = useUpNext(state);
  const upNextShown =
    !queueOpen &&
    !!track?.duration_ms &&
    track.duration_ms - songTime <= UP_NEXT_LEAD_MS;
  const upNextCard = (
    <UpNext
      track={upNextShown ? upNext : undefined}
      reduceMotion={state.settings.reduce_motion}
      onPlay={(song) =>
        onPlayer({ command: "skip_to", uri: song.uri, track: song })
      }
    />
  );
  // Full screen seek: preview while dragging, seek once on release.
  const [seeking, setSeeking] = useState<number | null>(null);
  const seekDragging = useRef(false);
  const pendingSeek = useRef<number | null>(null);
  // After release the bar holds the chosen spot until playback reports it,
  // instead of flicking back to the old time for a moment.
  const [landing, setLanding] = useState<{ to: number; at: number } | null>(
    null,
  );
  const landed =
    !landing ||
    Math.abs(songTime - landing.to) < 750 ||
    performance.now() - landing.at > 2000;
  useEffect(() => {
    if (landing && landed) setLanding(null);
  }, [landing, landed]);
  const seekShown = seeking ?? (landed ? songTime : landing!.to);
  // The bar only needs to move once it would show, or it restyles the page
  // on every frame Space Gravity renders.
  const seekBar = seeking ?? Math.floor(seekShown / seekStepMs) * seekStepMs;
  const commitSeek = () => {
    seekDragging.current = false;
    const target = pendingSeek.current;
    pendingSeek.current = null;
    setSeeking(null);
    if (target === null) return;
    onPlayer({ command: "seek", positionMs: target });
    setLanding({ to: target, at: performance.now() });
    wakeTools();
  };
  const cancelSeek = () => {
    seekDragging.current = false;
    pendingSeek.current = null;
    setSeeking(null);
  };
  // This page renders every frame; stable click handlers stop React from
  // rewriting them each time.
  const playing = state.playback.is_playing;
  const motion = useMotionCover(
    track,
    state.settings.animated_covers !== false && !state.settings.reduce_motion,
  );
  const previousSong = useCallback(
    () => onPlayer({ command: "previous" }),
    [onPlayer],
  );
  const nextSong = useCallback(() => onPlayer({ command: "next" }), [onPlayer]);
  const togglePlay = useCallback(
    () => onPlayer({ command: playing ? "pause" : "play" }),
    [onPlayer, playing],
  );
  const shuffle = state.playback.shuffle_state;
  const toggleShuffle = useCallback(
    () => onPlayer({ command: "shuffle", enabled: !shuffle }),
    [onPlayer, shuffle],
  );
  const repeat = state.playback.repeat_state || "off";
  const cycleRepeat = useCallback(
    () =>
      onPlayer({
        command: "repeat",
        repeat:
          repeat === "off" ? "context" : repeat === "context" ? "track" : "off",
      }),
    [onPlayer, repeat],
  );
  const saved = !!(track && state.saved[track.uri]);
  const toggleSaved = useCallback(() => {
    if (track) onSave(track);
  }, [onSave, track]);
  const backdrop = useRef<HTMLCanvasElement>(null);
  const visualiserFrame = useRef<VisualiserFrame | null>(null);
  const [page, measuredNarrow] = useNarrowLyrics();
  const { wakeTools, sleepTools } = useLyricsTools(page);
  // The toolbar's compact toggle forces the stacked layout.
  const narrow = measuredNarrow || !!state.settings.lyrics_compact;
  const [canvasShown, setCanvasShown] = useState(false);
  const motionAllowed =
    !state.settings.reduce_motion &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  // An album's animated cover stands in for a missing Canvas, unless it is
  // set to play in the cover.
  const canvasUrl =
    state.canvas_url ||
    (state.settings.animated_covers_in_cover ? undefined : motion);
  const isMusicVideo =
    !!youtubeEmbedId(state.canvas_url) ||
    (!!state.canvas_url?.startsWith("http://127.0.0.1:") &&
      !state.canvas_url.startsWith(location.origin));
  const canvas = !!(
    track &&
    canvasUrl &&
    (state.settings.canvas_lyrics || isMusicVideo) &&
    motionAllowed
  );
  const visibleCanvas =
    canvas && canvasShown && !state.settings.lyrics_hide_artwork;
  const details = useRef<HTMLDivElement>(null);
  useShortestFirst(
    details,
    canvas && !narrow,
    `${track?.uri}:${track?.name}:${state.settings.lyrics_year_position}:${immersive}`,
  );
  useEffect(() => {
    onCanvasActive?.(visibleCanvas);
    return () => onCanvasActive?.(false);
  }, [visibleCanvas, onCanvasActive]);
  const coverColour =
    useArtworkColor(imageOf(track?.album.images)) ?? "rgb(40 40 40)";
  // Space Gravity needs word timing, including estimates for static lyrics.
  const gravity = !!(
    state.settings.space_gravity &&
    state.lyrics &&
    !state.lyrics.instrumental &&
    (state.lyrics.synced || track?.duration_ms)
  );
  // Re-render when romanized lyrics finish converting.
  useRomanization();
  useLyricGuides(state.settings);
  const analysis = useTimingAnalysis(
    state.lyrics,
    track,
    state.settings,
    gravity,
  );
  const shownLyrics = filterWords(
    displayLyrics(
      state.lyrics,
      !!state.settings.experimental_word_sync || gravity,
      romanizeFor(state.settings),
      track?.duration_ms,
      syllableMode(state.settings),
      analysis,
    ),
    state.settings.lyrics_word_filter,
  );
  const lyrics = useTranslations(shownLyrics, state.lyrics, state.settings);
  const year = state.settings.lyrics_year_position ?? "left";
  // Cover art and Artist header put a plain image behind the lyrics; the
  // artist's header falls back to the cover until it is known.
  const background = state.settings.lyrics_background ?? "animated";
  const videoBackdrop = canvas && background === "animated";
  const cover = artworkFor(track?.album.images, 1280);
  const backgroundImage =
    background === "cover"
      ? cover
      : background === "artist"
        ? [
            state.details.artists.find(
              (artist) => artist.id && artist.id === track?.artists[0]?.id,
            )?.header_image ?? "",
          ].find(usableImage) || cover
        : undefined;
  // Both time labels reserve the duration's width, so the seek bar between
  // them keeps its length as the elapsed time changes.
  const timeChars = {
    "--time-chars": track ? formatTime(track.duration_ms).length : 4,
  } as CSSProperties;
  const seekPart = track ? (
    <>
      {/* A frosted glass track with a white fill; a transparent range
          on top handles dragging and the keyboard. */}
      <div
        className="lyrics-glass-seek"
        style={
          {
            "--range": `${(seekBar / Math.max(1, track.duration_ms || 1)) * 100}%`,
          } as CSSProperties
        }
      >
        <span className="lyrics-glass-fill" />
        <input
          type="range"
          aria-label="Seek position"
          min="0"
          max={track.duration_ms || 1}
          value={Math.min(seekBar, track.duration_ms || 1)}
          onChange={(event) => {
            // Chromium's change on mouseup carries song time, not the click.
            if (event.nativeEvent.type === "change") return;
            const value = Number(event.target.value);
            if (seekDragging.current) {
              pendingSeek.current = value;
              setSeeking(value);
            } else {
              pendingSeek.current = null;
              setSeeking(null);
              onPlayer({ command: "seek", positionMs: value });
              setLanding({ to: value, at: performance.now() });
              wakeTools();
            }
          }}
          onPointerDown={(event) => {
            seekDragging.current = true;
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {}
            wakeTools();
          }}
          // Releasing the pointer lets go of focus, which commits once. A
          // focused slider would otherwise show its keyboard ring as soon as
          // Space toggles playback.
          onPointerUp={(event) => {
            commitSeek();
            if (document.activeElement === event.currentTarget)
              event.currentTarget.blur();
          }}
          onKeyUp={commitSeek}
          onPointerCancel={cancelSeek}
          onLostPointerCapture={commitSeek}
          onBlur={commitSeek}
        />
      </div>
      <div className="lyrics-fullscreen-times">
        <time>{formatTime(seekShown)}</time>
        <time>{formatTime(track.duration_ms)}</time>
      </div>
    </>
  ) : null;
  const heartPart = track ? (
    <button
      className={`icon-button lyrics-fullscreen-like ${saved ? "is-saved" : ""}`}
      title={saved ? "Remove from Liked Songs" : "Save to Liked Songs"}
      onClick={toggleSaved}
    >
      <FullscreenHeartIcon />
    </button>
  ) : null;
  const transportPart = track ? (
    <>
      <button
        className={`icon-button lyrics-fullscreen-shuffle ${state.playback.shuffle_state ? "active" : ""}`}
        title="Shuffle"
        onClick={toggleShuffle}
      >
        <FullscreenShuffleIcon />
      </button>
      <button
        className="icon-button lyrics-fullscreen-skip"
        title="Previous song"
        onClick={previousSong}
      >
        <SkipPreviousIcon />
      </button>
      <button
        className="icon-button lyrics-fullscreen-play"
        aria-label={state.playback.is_playing ? "Pause" : "Play"}
        onClick={togglePlay}
      >
        {state.playback.is_playing ? (
          <FullscreenPauseIcon />
        ) : (
          <FullscreenPlayIcon />
        )}
      </button>
      <button
        className="icon-button lyrics-fullscreen-skip"
        title="Next song"
        onClick={nextSong}
      >
        <SkipNextIcon />
      </button>
      <button
        className={`icon-button lyrics-fullscreen-repeat ${repeat !== "off" ? "active" : ""}`}
        title="Repeat"
        onClick={cycleRepeat}
      >
        <FullscreenRepeatIcon one={repeat === "track"} />
      </button>
    </>
  ) : null;
  const volumePart = track ? (
    <>
      {state.settings.fullscreen_volume &&
        state.settings.fullscreen_volume !== "off" && (
          <FullscreenVolume
            state={state}
            onPlayer={onPlayer}
            side={state.settings.fullscreen_volume}
          />
        )}
    </>
  ) : null;
  // Over the cover, parts kept up by Always show in full screen, and all of
  // them when the song has no lyrics, sit outside the artwork as the fork's
  // do: the seek bar under the cover, the transport under the song details.
  const coverLayout =
    immersive && !canvas && !narrow && !state.settings.lyrics_hide_artwork;
  const noLyrics = !lyrics && !!state.lyric_error;
  // While a music video's intro runs, and once the last line is sung with
  // video still to come, the lyrics step aside and the video takes the
  // page; they come back just before the first line.
  const timed =
    canvas &&
    !narrow &&
    !!youtubeEmbedId(state.canvas_url) &&
    !!lyrics?.synced &&
    !lyrics.instrumental &&
    lyrics.lines.length > 0;
  const lastLineEnd = timed
    ? lyrics!.lines.reduce((end, line) => Math.max(end, line.end_ms), 0)
    : 0;
  const firstLineStart = timed
    ? lyrics!.lines.reduce(
        (start, line) => Math.min(start, line.start_ms),
        Infinity,
      )
    : 0;
  const outroAt = lastLineEnd + OUTRO_DELAY_MS;
  const introUntil = firstLineStart - INTRO_LEAD_MS;
  const outro =
    timed &&
    ((current >= outroAt &&
      (track.duration_ms ?? 0) - (outroAt - offset) >= OUTRO_MIN_MS) ||
      (current < introUntil && introUntil - offset >= INTRO_MIN_MS));
  const alwaysShow = state.settings.fullscreen_always_show ?? "none";
  const seekOutside =
    coverLayout && (noLyrics || alwaysShow === "time" || alwaysShow === "both");
  const transportOutside =
    coverLayout &&
    (noLyrics || alwaysShow === "controls" || alwaysShow === "both");
  const fullscreenControls = track ? (
    <div className="lyrics-fullscreen-controls" style={timeChars}>
      {!seekOutside && seekPart}
      <div className="lyrics-fullscreen-buttons">
        {heartPart}
        {!transportOutside && transportPart}
      </div>
      {volumePart}
    </div>
  ) : null;
  return (
    <section
      ref={page}
      data-frost={(winter && seasonal.frost) || undefined}
      data-icy-glow={(winter && seasonal.glow) || undefined}
      data-rainbow-lyrics={rainbowMode(
        state.settings.lyrics_rainbow,
        state.settings.reduce_motion,
      )}
      className={`lyrics-page ${canvas ? "canvas-lyrics" : ""} ${canvas && isMusicVideo ? "has-video" : ""} ${canvas && isMusicVideo && state.settings.fullscreen_video_background ? "video-background" : ""} ${canvas && noLyrics && isMusicVideo ? "ytm-fullscreen-video" : ""} ${narrow ? "narrow" : ""} ${state.settings.reduce_motion ? "reduce-motion" : ""} ${gravity ? "space-gravity" : ""} ${state.settings.lyrics_hide_artwork ? "no-artwork" : ""} ${state.settings.lyrics_artwork_right ? "artwork-right" : ""} ${background === "color" ? "colour-background" : ""} ${state.settings.lyrics_toolbar_bottom ? "toolbar-bottom" : ""} ${state.settings.glass_seek === false ? "flat-seek" : ""} ${coverLayout && noLyrics ? "no-lyrics" : ""} ${outro ? "lyrics-outro" : ""} ${lyrics?.instrumental ? "instrumental" : ""}`}
      style={
        {
          // Shared by the lyric lines and, in Space Gravity, its countdown.
          ...lyricSizeStyle,
          "--lyrics-cover-color": coverColour,
          ...(background === "color" ? { "--hero": coverColour } : {}),
        } as CSSProperties
      }
      data-seeking={seeking !== null || undefined}
      data-always-show={
        state.settings.fullscreen_always_show &&
        state.settings.fullscreen_always_show !== "none"
          ? state.settings.fullscreen_always_show
          : undefined
      }
      onMouseMove={wakeTools}
      onKeyDownCapture={wakeTools}
      onMouseLeave={sleepTools}
    >
      {children}
      {(background === "animated" || background === "static") && (
        <Ambience
          track={track}
          motion={background === "animated" ? motion : null}
          reduceMotion={state.settings.reduce_motion}
          animate={state.playback.is_playing && background === "animated"}
        />
      )}
      {backgroundImage && (
        <div
          className="lyrics-image-background"
          aria-hidden="true"
          style={
            {
              backgroundImage: `url("${backgroundImage.replace(/"/g, "%22")}")`,
              "--background-blur": `${state.settings.lyrics_background_blur ?? 0}px`,
            } as CSSProperties
          }
        />
      )}
      {videoBackdrop && (
        <canvas
          className="lyrics-canvas-backdrop"
          data-css-blur={IS_MAC || undefined}
          ref={backdrop}
          width={128}
          height={128}
          aria-hidden="true"
        />
      )}
      {track &&
        (seasonal.snowfall || seasonal.countdown || seasonal.fireworks) && (
          <Suspense fallback={null}>
            <SeasonalEffects
              snowfall={winter}
              settings={seasonal}
              trackKey={track.uri}
              playing={state.playback.is_playing}
              lines={state.lyrics?.lines}
              read={readTime}
              playerVolume={readPlayerVolume}
              onVolume={(volume) => onPlayer({ command: "volume", volume })}
              elsewhere={playingElsewhere(state)}
            />
          </Suspense>
        )}
      {state.settings.lyrics_visualiser && (
        <LyricsVisualiser
          playing={state.playback.is_playing}
          opacity={state.settings.lyrics_visualiser_opacity ?? 40}
          motion={visualiserFrame}
        />
      )}
      {banner}
      {track ? (
        <>
          <div
            className="lyrics-album"
            // The Canvas sits behind this box as a backdrop, so only the
            // title and artists open the song menu over it.
            data-context-route={
              track.id && !canvas ? `track:${track.id}` : undefined
            }
          >
            {canvas ? (
              <LyricsCanvas
                key={track.uri}
                url={canvasUrl!}
                poster={imageOf(track.album.images)}
                playing={state.playback.is_playing}
                syncTimeMs={
                  youtubeEmbedId(canvasUrl) ? songTime - wait : undefined
                }
                backdrop={videoBackdrop ? backdrop : undefined}
                fit={isMusicVideo && noLyrics ? "contain" : "cover"}
                onActive={setCanvasShown}
              />
            ) : (
              <div className="lyrics-media">
                <Cover
                  images={track.album.images}
                  fade={coverFade(state.settings)}
                  motion={motion}
                  onClick={() => onAlbum(track.album)}
                />
                {!narrow &&
                  !state.settings.lyrics_hide_artwork &&
                  fullscreenControls}
              </div>
            )}
            {seekOutside && (
              <div
                className="lyrics-fullscreen-controls lyrics-outside-controls outside-seek"
                style={timeChars}
              >
                {seekPart}
              </div>
            )}
            <div
              className="lyrics-details"
              ref={details}
              data-context-route={track.id ? `track:${track.id}` : undefined}
            >
              <TrackTitle
                track={track}
                onAlbum={onAlbum}
                reduceMotion={state.settings.reduce_motion}
                className="lyrics-title"
              />
              {/* The year stays put; only the artist names scroll. */}
              <div className="lyrics-artists">
                {track.album.release_date && year === "left" && (
                  <span className="lyrics-year">
                    {track.album.release_date.slice(0, 4)}
                    {/* Spaced like the artist's own inset on the far side. */}
                    <span className="lyrics-year-dot">·</span>
                  </span>
                )}
                <Marquee
                  text={artistNames(track)}
                  reduceMotion={state.settings.reduce_motion}
                >
                  <ArtistLinks artists={track.artists} onArtist={onArtist} />
                </Marquee>
                {track.album.release_date && year === "right" && (
                  <span className="lyrics-year right">
                    <span className="lyrics-year-dot">·</span>
                    {track.album.release_date.slice(0, 4)}
                  </span>
                )}
              </div>
              {lyrics?.instrumental && !narrow && (
                <p className="lyrics-instrumental-note">Instrumental</p>
              )}
            </div>
            {transportOutside && (
              <div className="lyrics-fullscreen-controls lyrics-outside-controls outside-transport">
                <div className="lyrics-fullscreen-buttons">{transportPart}</div>
              </div>
            )}
            {(canvas || narrow || state.settings.lyrics_hide_artwork) &&
              fullscreenControls}
          </div>
          <div className="lyrics-body">
            {lyrics && gravity ? (
              <Suspense fallback={null}>
                <SpaceGravityLyrics
                lyrics={lyrics}
                time={current}
                readTime={wait ? undefined : readTime}
                playing={state.playback.is_playing}
                reduceMotion={!motionAllowed}
                wordDensity={state.settings.gravity_word_density ?? 100}
                maxRotation={state.settings.gravity_max_rotation ?? 180}
                rotationSpeed={
                  (state.settings.gravity_rotation_speed ?? 100) / 100
                }
                bounceWords={state.settings.gravity_bounce}
                currentLineOnly={state.settings.gravity_current_line}
                textBlur={state.settings.lyrics_text_blur}
                visualiser={visualiserFrame}
                tuning={state.settings.lyrics_animator}
                highlighter={
                  state.settings.lyrics_highlighter && lyrics.synced
                    ? markerColour(state.settings.lyrics_highlighter_color)
                    : undefined
                }
                linkWidth={
                  state.settings.gravity_links === false
                    ? 0
                    : (state.settings.gravity_link_width ?? 100) / 100
                }
                onSeek={(positionMs) =>
                  onPlayer({
                    command: "seek",
                    positionMs:
                      state.playback.is_playing &&
                      state.settings.lyrics_seek_compensation !== false
                        ? lyricSeekTarget(lyricSeek(state, positionMs))
                        : lyricSeek(state, positionMs),
                  })
                }
                credits={
                  <>
                    <WriterCredits
                      names={
                        lyrics.songwriters?.length
                          ? lyrics.songwriters
                          : (track.songwriters ?? [])
                      }
                    />
                    <LyricCredits lyrics={lyrics} expanded />
                    {upNextCard}
                  </>
                }
              />
              </Suspense>
            ) : lyrics ? (
              <LyricsDisplay
                lyrics={lyrics}
                writers={state.playback.item?.songwriters}
                positionMs={current}
                readTime={wait ? undefined : readTime}
                playing={state.playback.is_playing}
                settings={state.settings}
                songStartMs={lyricOffset(
                  state.settings,
                  state.playback.item?.uri,
                )}
                upNext={upNextCard}
                pinSections
                onSeek={(ms) =>
                  onPlayer({
                    command: "seek",
                    positionMs: lyricSeek(state, ms),
                  })
                }
              />
            ) : !state.lyric_error &&
              state.settings.lyrics_skeleton !== false ? (
              <LyricsSkeleton />
            ) : state.lyric_error === NO_LYRICS &&
              state.settings.lyrics_no_lyrics_notice ===
                false ? null : state.lyric_error === NO_LYRICS ? (
              <div className="lyrics-message no-lyrics">
                <Mic2 />
                <h2>No lyrics yet</h2>
                <p>
                  Nobody has synced this song yet. Sync it in the TTML Creator,
                  or ask the community on Discord.
                </p>
                <div className="inline-actions">
                  {onCreate && (
                    <button className="pill primary" onClick={onCreate}>
                      <FilePenLine size={18} />
                      Open TTML Creator
                    </button>
                  )}
                  <button
                    className="pill"
                    onClick={() =>
                      void rpc("open_link", { url: DISCORD_INVITE }).catch(
                        () => {},
                      )
                    }
                  >
                    <MessagesSquare size={18} />
                    Join our Discord
                  </button>
                </div>
                <div className="lyrics-message-links">
                  <button onClick={onRetry}>Search again</button>
                  <span aria-hidden="true">·</span>
                  <button onClick={onImport}>Import a lyric file</button>
                  {notify && state.playback.item && (
                    <>
                      <span aria-hidden="true">·</span>
                      <RequestLyrics
                        track={state.playback.item}
                        notify={notify}
                      />
                      {marksInstrumental && (
                        <>
                          <span aria-hidden="true">·</span>
                          <MarkInstrumental
                            track={state.playback.item}
                            marked={false}
                            notify={notify}
                            plain
                          />
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="lyrics-message">
                <Mic2 />
                <h2>
                  {state.lyric_error ? "Lyrics unavailable" : "Finding lyrics…"}
                </h2>
                <p>
                  {state.lyric_error
                    ? "Try another lyrics source or import your lyric file."
                    : "Synced lyrics will appear here."}
                </p>
                {state.lyric_error && (
                  <div className="inline-actions">
                    <button className="pill primary" onClick={onRetry}>
                      <RotateCw size={18} />
                      Retry
                    </button>
                    <button className="pill" onClick={onImport}>
                      <Upload size={18} />
                      Import lyrics
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="lyrics-message">
          <Music2 />
          <h2>Play something you love</h2>
          <p>Your lyrics will appear here.</p>
        </div>
      )}
    </section>
  );
}

/** The backend's answer when every source had no lyrics (not a failure). */
export const NO_LYRICS = "No lyrics found for this song";
/** Ragged placeholder widths, fixed so the lines never reshuffle. */
const SKELETON_WIDTHS = [71, 56, 87, 48, 76, 63, 90, 52, 69, 81, 59, 74];
/** Placeholder lines where the lyrics will land, while they are fetched. */
function LyricsSkeleton() {
  return (
    <div className="lyrics-skeleton" role="status" aria-label="Loading lyrics">
      <div className="lyrics-skeleton-lines" aria-hidden="true">
        {SKELETON_WIDTHS.map((width, index) => (
          <span
            key={index}
            style={{ width: `${width}%`, "--line": index } as CSSProperties}
          />
        ))}
      </div>
    </div>
  );
}

/** Volume beside or below the full screen controls, as the fork's
 *  Fullscreen Volume Slider. */
function FullscreenVolume({
  state,
  onPlayer,
  side,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  side: "left" | "right" | "below";
}) {
  const device = state.playback.device;
  const [volume, setVolume] = useState(
    device.volume_percent ?? state.settings.volume_percent ?? 100,
  );
  const send = useRef(onPlayer);
  send.current = onPlayer;
  const control = useMemo(
    () =>
      new VolumeControl(
        (value) => send.current({ command: "volume", volume: value }),
        setVolume,
      ),
    [],
  );
  useEffect(() => () => control.dispose(), [control]);
  useEffect(() => {
    control.observe(
      device.volume_percent ??
        (state.settings.soloist ? state.settings.volume_percent : undefined),
      device.id ?? device.name,
    );
  }, [
    device.volume_percent,
    device.id,
    device.name,
    state.settings.soloist,
    state.settings.volume_percent,
    control,
  ]);
  // The level a tap on the speaker brings back after muting.
  const audible = useRef(volume || 50);
  if (volume) audible.current = volume;
  // The wheel nudges the volume 5% a notch; React's wheel listener is
  // passive, so the page would scroll too.
  const bar = useRef<HTMLDivElement>(null);
  const level = useRef(volume);
  level.current = volume;
  useEffect(() => {
    const node = bar.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const next = Math.max(
        0,
        Math.min(100, level.current + (event.deltaY < 0 ? 5 : -5)),
      );
      control.edit(next);
      control.finish();
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [control]);
  // Like the fork's: a frosted pill filled white from the bottom (or the
  // left, below the controls), its speaker inside the end of the fill,
  // growing wider while used.
  return (
    <div className={`lyrics-fullscreen-volume ${side}`}>
      <div
        ref={bar}
        className="lyrics-volume-pill"
        data-level={volume <= 0 ? "muted" : volume < 50 ? "low" : "high"}
        style={{ "--range": `${volume}%` } as CSSProperties}
      >
        <span className="lyrics-volume-fill" />
        <input
          type="range"
          aria-label="Full screen volume"
          min="0"
          max="100"
          value={volume}
          onPointerDown={() => control.begin()}
          onPointerUp={(event) => {
            control.finish();
            event.currentTarget.blur();
          }}
          onPointerCancel={() => control.finish()}
          onKeyUp={() => control.finish()}
          onBlur={() => control.finish()}
          onChange={(event) => control.edit(Number(event.target.value))}
        />
        <button
          className="lyrics-volume-icon"
          title={volume ? "Mute" : "Unmute"}
          onClick={() => {
            control.edit(volume ? 0 : audible.current);
            control.finish();
          }}
        >
          <FullscreenVolumeIcon />
        </button>
      </div>
    </div>
  );
}

export { preloadCanvas } from "./canvas-source";
const canvasRequests = new Set<string>();
export function prefetchCanvas(uri: string) {
  if (canvasRequests.has(uri)) return;
  canvasRequests.add(uri);
  void rpc("prefetch_canvas", { uris: [uri] }).catch(() =>
    canvasRequests.delete(uri),
  );
}

type ClockState = Parameters<typeof usePlaybackClock>[0];

/** Swaps a Spotify song's Canvas for its music video, kept to Spotify's audio. */
function SongVideoSwitch() {
  const { on, status } = useSongVideoMode();
  return (
    <div className="song-video-switch">
      <button
        className={`song-video-button ${on ? "active" : ""}`}
        aria-pressed={on}
        onClick={() => setSongVideoMode(!on)}
      >
        {on ? <ImageIcon size={16} /> : <Clapperboard size={16} />}
        {on ? "Switch to Canvas" : "Switch to Video"}
      </button>
      {on && status === "searching" && <span>Finding the video…</span>}
      {on && status === "none" && <span>No music video for this song</span>}
      {on && status === "age_restricted" && (
        <span>Sign in to YouTube Music for age-restricted videos</span>
      )}
    </div>
  );
}

/** Likes a YouTube Music song, which also adds it to Liked Songs. */
export function LikeButton({
  liked,
  size,
  onClick,
}: {
  liked: boolean;
  size: number;
  onClick: () => void;
}) {
  return (
    <button
      className={`icon-button like-track ${liked ? "is-saved" : ""}`}
      title={liked ? "Remove like" : "Like"}
      aria-pressed={liked}
      onClick={onClick}
    >
      <ThumbsUp size={size} fill={liked ? "currentColor" : "none"} />
    </button>
  );
}

/** Tells YouTube Music to recommend a song less. */
export function DislikeButton({
  disliked,
  size,
  onClick,
}: {
  disliked: boolean;
  size: number;
  onClick: () => void;
}) {
  return (
    <button
      className={`icon-button dislike-track ${disliked ? "active" : ""}`}
      title={disliked ? "Remove dislike" : "Dislike"}
      aria-pressed={disliked}
      onClick={onClick}
    >
      <ThumbsDown size={size} fill={disliked ? "currentColor" : "none"} />
    </button>
  );
}

function SyncedEmbed({
  id,
  poster,
  playing,
  clock,
}: {
  id: string;
  poster?: string;
  playing: boolean;
  clock: ClockState;
}) {
  const { position } = usePlaybackClock(clock, 0, (at) =>
    Math.floor(at / 1000),
  );
  return (
    <YouTubeVideo
      id={id}
      poster={poster}
      playing={playing}
      syncTimeMs={position}
      fit="cover"
    />
  );
}

function CanvasArtwork({
  track,
  url,
  clock,
  playing,
  reduceMotion,
  motion,
  onOpen,
}: {
  track: Track;
  url?: string;
  clock: ClockState;
  playing: boolean;
  reduceMotion: boolean;
  motion?: string | null;
  onOpen: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const { src, retry } = useCanvasSource(
    video,
    playing,
    reduceMotion ? undefined : url,
  );
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = video.current;
    if (!element || !src) return;
    let visible = true;
    const update = () => {
      if (playing && visible && windowShown() && !reduceMotion)
        void element.play().catch(() => {});
      else element.pause();
    };
    // A panel sliding in reports off-screen then on-screen in one batch;
    // only the newest entry is current.
    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false;
      update();
    });
    observer.observe(element);
    const stopShown = onWindowShown(update);
    update();
    return () => {
      observer.disconnect();
      stopShown();
      element.pause();
    };
  }, [src, playing, reduceMotion]);
  if (!url || failed || reduceMotion)
    return (
      <Cover
        images={track.album.images}
        className="now-artwork"
        motion={motion}
        onClick={onOpen}
      />
    );
  const embed = youtubeEmbedId(url);
  if (embed)
    return (
      <button
        className="canvas-artwork"
        aria-label="Open album"
        onClick={onOpen}
      >
        <SyncedEmbed
          id={embed}
          poster={imageOf(track.album.images)}
          playing={playing}
          clock={clock}
        />
      </button>
    );
  return (
    <button className="canvas-artwork" aria-label="Open album" onClick={onOpen}>
      <video
        ref={video}
        data-canvas-video
        crossOrigin="anonymous"
        src={src}
        muted
        loop
        playsInline
        autoPlay={playing && !reduceMotion}
        preload="auto"
        poster={imageOf(track.album.images)}
        onError={() => {
          if (!retry()) setFailed(true);
        }}
      />
    </button>
  );
}

export function NowPlaying({
  state,
  onPlayer,
  onAlbum,
  onArtist,
  onLyrics,
  onQueue,
  onFollow,
  onSave,
  onDislike,
  showLyricsPreview,
  foldLyrics,
  canvasInLyrics = false,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  onLyrics: () => void;
  onQueue: () => void;
  onFollow: (artist: Artist) => void;
  onSave: (track: Track) => void;
  onDislike: (track: Track) => void;
  showLyricsPreview: boolean;
  foldLyrics?: boolean;
  canvasInLyrics?: boolean;
} & Links) {
  const track = state.playback.item;
  // Local songs have no Spotify artist, so no About the artist card.
  const listed = track?.is_local
    ? undefined
    : (state.details.artists[0] ?? track?.artists[0]);
  // About details arrive by artist, often before the song's details, and
  // for upcoming songs ahead of time.
  const about = listed?.id ? state.artist_about[listed.id] : undefined;
  const artist: Artist | undefined =
    listed && about && !listed.about_loaded
      ? {
          ...listed,
          about_loaded: true,
          gallery_image: about.gallery_image || listed.gallery_image,
          header_image: about.header_image || listed.header_image,
          monthly_listeners:
            about.monthly_listeners ?? listed.monthly_listeners,
          verified: about.verified ?? listed.verified,
          biography: about.biography || listed.biography,
          images:
            listed.images?.length || !about.image
              ? listed.images
              : [{ url: about.image }],
        }
      : listed;
  const next = state.details.queue[0];
  const saved = track && state.saved[track.uri];
  const [lyricsExpanded, setLyricsExpanded] = useState(false);
  const motion = useMotionCover(
    track,
    state.settings.animated_covers !== false && !state.settings.reduce_motion,
  );
  // Follow buttons read the library's answer, which only arrives when asked.
  const followable = [
    ...(artist ? [artist] : []),
    ...(track && !track.is_local
      ? trackCredits(track).map((credit) => credit.artist)
      : []),
  ]
    .map((each) =>
      !each ? "" : (each.uri ?? (each.id ? `spotify:artist:${each.id}` : "")),
    )
    .filter(Boolean)
    .join("|");
  useEffect(() => {
    if (followable)
      void rpc("saved_status", { uris: followable.split("|") }).catch(() => {});
  }, [followable]);
  if (state.narrating)
    return (
      <aside className="now-playing dj-view" data-ask-dj>
        <Ambience
          image={DJ_COVER}
          reduceMotion={state.settings.reduce_motion}
          animate={state.playback.is_playing}
        />
        <div className="now-playing-scroll">
          <div className="section-heading">
            <h2>Now playing</h2>
          </div>
          <DJArtwork />
          <div className="now-track">
            <div className="now-track-text">
              <span className="song-title">DJ</span>
              <div className="now-artists">
                {state.playback.is_playing ? "Speaking…" : "Paused"}
              </div>
            </div>
          </div>
          <p className="dj-note">
            Your DJ picks music for you and talks between sets. Song details
            return when the next track starts.
          </p>
        </div>
      </aside>
    );
  // Spotify's Canvas layout: the video fills the panel top edge to edge with
  // the header and title laid over it.
  const canvas =
    !!track &&
    !!state.canvas_url &&
    !state.settings.reduce_motion &&
    !canvasInLyrics;
  // Like Spotify, the header names what the song plays from.
  const from = contextName(state.playback.context, {
    dj: !!state.dj_context,
    playlists: state.playlists,
    track,
  });
  const heading = (
    <div className={`section-heading ${canvas ? "canvas-hero-head" : ""}`}>
      <h2>{from || "Now playing"}</h2>
      <button className="icon-button" onClick={onLyrics} title="Open lyrics">
        <Maximize2 size={17} />
      </button>
    </div>
  );
  return (
    <aside
      className={`now-playing ${canvas ? "has-canvas" : ""} ${lyricsExpanded ? "lyrics-expanded" : ""}`}
    >
      {state.settings.npv_ambience !== false && (
        <Ambience
          track={track}
          motion={motion}
          reduceMotion={state.settings.reduce_motion}
          animate={state.playback.is_playing}
          // Only while Now playing shows the Canvas itself; with it on the
          // lyrics page, the panel keeps the album artwork's ambience.
          followCanvas={canvas}
        />
      )}
      <div className="now-playing-scroll">
        {!canvas && heading}
        {track ? (
          <>
            {canvas ? (
              <div className="canvas-hero">
                <CanvasArtwork
                  key={track.uri}
                  track={track}
                  url={state.canvas_url}
                  clock={state}
                  playing={state.playback.is_playing}
                  reduceMotion={state.settings.reduce_motion}
                  motion={motion}
                  onOpen={() => onAlbum(track.album)}
                />
                <div className="canvas-hero-shade" />
                {heading}
              </div>
            ) : (
              <CanvasArtwork
                key={track.uri}
                track={track}
                url={canvasInLyrics ? undefined : state.canvas_url}
                clock={state}
                playing={state.playback.is_playing}
                reduceMotion={state.settings.reduce_motion}
                motion={motion}
                onOpen={() => onAlbum(track.album)}
              />
            )}
            <div
              className={`now-track ${canvas ? "canvas-hero-track" : ""}`}
              data-context-route={track.id ? `track:${track.id}` : undefined}
            >
              <div className="now-track-text">
                <TrackTitle
                  track={track}
                  onAlbum={onAlbum}
                  reduceMotion={state.settings.reduce_motion}
                />
                <Marquee
                  text={artistNames(track)}
                  reduceMotion={state.settings.reduce_motion}
                  className="now-artists"
                >
                  <ArtistLinks artists={track.artists} onArtist={onArtist} />
                </Marquee>
                {(() => {
                  // YouTube Music shows views and likes here; Spotify's Now
                  // playing has no counts.
                  if (!track.uri.startsWith("ytm:")) return null;
                  const facts = state.facts[track.uri];
                  if (!facts || (facts.plays == null && facts.likes == null)) {
                    return null;
                  }
                  const parts: string[] = [];
                  if (facts.plays != null) {
                    parts.push(`${facts.plays.toLocaleString()} views`);
                  }
                  if (facts.likes != null) {
                    parts.push(`${facts.likes.toLocaleString()} likes`);
                  }
                  return <p className="now-track-stats">{parts.join(" · ")}</p>;
                })()}
              </div>
              {track.uri.startsWith("ytm:") ? (
                <>
                  <LikeButton
                    liked={!!saved}
                    size={20}
                    onClick={() => onSave(track)}
                  />
                  <DislikeButton
                    disliked={!!state.disliked[track.uri]}
                    size={20}
                    onClick={() => onDislike(track)}
                  />
                </>
              ) : (
                <button
                  className={`icon-button save-track ${saved ? "is-saved" : ""}`}
                  title={saved ? "Saved to Liked Songs" : "Save to Liked Songs"}
                  onClick={() => onSave(track)}
                >
                  {saved ? (
                    <CircleCheck size={24} fill="currentColor" stroke="#000" />
                  ) : (
                    <CirclePlus size={24} />
                  )}
                </button>
              )}
            </div>
            {!track.uri.startsWith("ytm:") && !track.is_local && (
              <SongVideoSwitch />
            )}
            {showLyricsPreview &&
              state.lyrics &&
              !state.lyrics.instrumental && (
                <LyricsCard
                  state={state}
                  onPlayer={onPlayer}
                  onLyrics={onLyrics}
                  onExpand={setLyricsExpanded}
                  folded={foldLyrics}
                />
              )}
            {artist && (
              <article className="now-card artist-card">
                {(() => {
                  const photo = artist.gallery_image || imageOf(artist.images);
                  const waiting = !artist.about_loaded;
                  return (
                    // Name, listeners and Follow sit on the photo, as on
                    // Spotify's About section, so the card has no empty band.
                    <div
                      className={`artist-portrait ${photo || waiting ? "" : "no-photo"}`}
                    >
                      {(photo || waiting) && (
                        <button
                          className="artist-portrait-open"
                          aria-label={`Open ${artist.name}`}
                          onClick={() => onArtist(artist)}
                        >
                          {/* Spotify's card shows the About section's photo;
                              until it is known, nothing, so the avatar never
                              flashes. */}
                          {!waiting && <img src={photo} alt={artist.name} />}
                        </button>
                      )}
                      <strong>About the artist</strong>
                      <div className="artist-card-row">
                        <div className="artist-card-who">
                          <button
                            className="text-link artist-card-name"
                            onClick={() => onArtist(artist)}
                          >
                            <span className="artist-card-name-text">
                              {artist.name}
                            </span>
                            {artist.verified && (
                              <VerifiedBadge label="Verified artist" />
                            )}
                          </button>
                          <p className="artist-stat">
                            {artist.monthly_listeners != null
                              ? `${artist.monthly_listeners.toLocaleString()} monthly listeners`
                              : artist.followers
                                ? `${artist.followers.total.toLocaleString()} followers`
                                : ""}
                          </p>
                        </div>
                        <button
                          className="pill outline"
                          onClick={() => onFollow(artist)}
                        >
                          {state.saved[
                            artist.uri ?? `spotify:artist:${artist.id}`
                          ]
                            ? "Following"
                            : artist.id?.startsWith("ytm:") ||
                                artist.uri?.startsWith("ytm:") ||
                                state.can_follow
                              ? "Follow"
                              : "Enable following"}
                        </button>
                      </div>
                    </div>
                  );
                })()}
                {artist.biography ? (
                  <div className="card-content artist-card-about">
                    <p className="artist-bio">{artist.biography}</p>
                  </div>
                ) : (
                  !!artist.genres?.length && (
                    <div className="card-content artist-card-about">
                      <p className="artist-genres">
                        {artist.genres.slice(0, 3).join(" · ")}
                      </p>
                    </div>
                  )
                )}
              </article>
            )}
            <CreditsCard
              track={track}
              saved={state.saved}
              onArtist={onArtist}
              onFollow={onFollow}
            />
            {next && (
              <article className="now-card queue-card">
                <div className="card-heading">
                  <span>Next in queue</span>
                  <button className="text-link muted" onClick={onQueue}>
                    Open queue
                  </button>
                </div>
                <button
                  className="next-track"
                  onClick={() =>
                    onPlayer({ command: "play", uri: next.uri, track: next })
                  }
                >
                  <Cover images={next.album.images} />
                  <div>
                    <Marquee
                      text={next.name}
                      reduceMotion={state.settings.reduce_motion}
                    >
                      {next.name}
                    </Marquee>
                    <span>{artistNames(next)}</span>
                  </div>
                </button>
              </article>
            )}
            <div className="playing-on">
              <span className={state.native_ready ? "ready-dot" : ""} />
              <div>
                <small>Playing on</small>
                <strong>
                  {state.playback.device.name.startsWith("Lyssna")
                    ? "This computer"
                    : state.playback.device.name || "This computer"}
                </strong>
              </div>
            </div>
          </>
        ) : (
          <div className="empty-now">
            <Music2 />
            <h3>Nothing playing yet</h3>
            <p>Pick a song to make yourself at home.</p>
          </div>
        )}
      </div>
    </aside>
  );
}

/** The play queue, shown in the right panel in place of Now playing. */
/** The Jam this computer hosts or joined, above the queue as in Spotify. */
function JamCard({
  jam,
  invite,
  hostName,
  onInvite,
  onCopy,
  onEnd,
  onControl,
}: {
  jam: Jam;
  invite: boolean;
  hostName: string;
  onInvite: (open: boolean) => void;
  onCopy: () => void;
  onEnd: () => void;
  onControl: (allowed: boolean) => void;
}) {
  const host =
    jam.members.find((member) => member.id === jam.owner_id) ?? jam.members[0];
  const name = host?.display_name || host?.username || hostName;
  return (
    <section className="jam-card" aria-label="Jam">
      <h2>{name ? `${name}\u2019s Jam` : "Jam"}</h2>
      <div className="jam-actions">
        <div
          className="jam-members"
          title={`${jam.members.length} in this Jam`}
        >
          {jam.members.slice(0, 3).map((member) =>
            member.image_url ? (
              <img key={member.id} src={member.image_url} alt="" />
            ) : (
              <span key={member.id} className="jam-member-initial">
                <span>
                  {(member.display_name || member.username).slice(0, 1)}
                </span>
              </span>
            ),
          )}
          {jam.members.length > 3 && (
            <span className="jam-member-more">+{jam.members.length - 3}</span>
          )}
        </div>
        <button className="jam-pill" onClick={() => onInvite(true)}>
          Invite
        </button>
        <button className="jam-pill" onClick={onEnd}>
          {jam.is_owner ? "End" : "Leave"}
        </button>
      </div>
      {invite && (
        <div className="jam-invite">
          <div className="jam-invite-head">
            <div>
              <strong>
                Invite friends to {jam.is_owner ? "your" : "this"} Jam
              </strong>
              <p>
                Copy and share the link with your friends, or ask them to scan
                the QR code.
              </p>
            </div>
            <button
              className="icon-button"
              onClick={() => onInvite(false)}
              aria-label="Close invite"
            >
              <X size={18} />
            </button>
          </div>
          <div className="jam-invite-body">
            <button className="jam-copy" onClick={onCopy}>
              <Copy size={18} />
              Copy link
            </button>
            {jam.qr_svg && (
              <img
                className="jam-qr"
                alt="Jam QR code"
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(jam.qr_svg)}`}
              />
            )}
          </div>
        </div>
      )}
      {jam.is_owner && (
        <label className="jam-control">
          <span>Let others change what's playing</span>
          <Toggle
            label="Let others change what's playing"
            checked={!jam.queue_only}
            onChange={onControl}
          />
        </label>
      )}
    </section>
  );
}

export function QueuePanel({
  state,
  onPlayer,
  onClose,
  jam,
  jamInvite = false,
  onJamInvite,
  onJamJoin,
  onJamCopy,
  onJamEnd,
  onJamControl,
}: {
  state: AppState;
  onPlayer: (request: PlayerRequest) => void;
  onClose: () => void;
  jam?: Jam | null;
  jamInvite?: boolean;
  onJamInvite?: (open: boolean) => void;
  onJamJoin?: () => void;
  onJamCopy?: () => void;
  onJamEnd?: () => void;
  onJamControl?: (allowed: boolean) => void;
}) {
  const track = state.playback.item;
  const motion = useMotionCover(
    track,
    state.settings.animated_covers !== false && !state.settings.reduce_motion,
  );
  const needsFill = useMemo(
    () => state.details.queue.some(needsTrackDetails),
    [state.details.queue],
  );
  const known = useMemo(
    () =>
      needsFill
        ? knownTracks([
            state.tracks,
            ...Object.values(state.pages).map((page) => page.tracks),
          ])
        : null,
    [needsFill, state.tracks, state.pages],
  );
  const raw = useMemo(
    () =>
      known
        ? state.details.queue.map((item) => fillFromKnown(item, known))
        : state.details.queue,
    [state.details.queue, known],
  );
  // Spotify can report the advanced queue a moment before the song changes.
  // The leaving song stays listed until then, so the list moves once.
  const hold = useRef({
    track: "",
    queue: [] as Track[],
    queued: 0,
    since: 0,
  });
  const holdTimer = useRef(0);
  const [, wake] = useState(0);
  const held = hold.current;
  const early =
    !!track &&
    held.track === track.uri &&
    raw.length > 0 &&
    held.queue.length > 1 &&
    held.queue[0].uri !== raw[0].uri &&
    held.queue[1].uri === raw[0].uri &&
    (!held.since || performance.now() - held.since < 1500);
  const queue = early ? [held.queue[0], ...raw] : raw;
  // Songs the listener queued play first, then the playing context's.
  const queued = Math.min(
    queue.length,
    early ? held.queued : (state.details.queued ?? 0),
  );
  const removable = Math.max(queued, state.details.removable ?? 0);
  const dj = !!state.dj_context;
  const from =
    contextName(state.playback.context, {
      dj,
      playlists: state.playlists,
      track,
    }) ?? "";
  useEffect(() => {
    if (!early) {
      hold.current = {
        track: track?.uri ?? "",
        queue: raw,
        queued: state.details.queued ?? 0,
        since: 0,
      };
      return;
    }
    if (held.since) return;
    held.since = performance.now();
    clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(
      () => wake((count) => count + 1),
      1600,
    );
  }, [early, track?.uri, raw, state.details.queued, held]);
  useEffect(() => () => clearTimeout(holdTimer.current), []);
  // Rows are keyed by song and repeat count, so the next song keeps its key
  // when it becomes Now playing and can slide up into that slot.
  const seen = new Map<string, number>();
  const keyOf = (item: Track) => {
    const count = seen.get(item.uri) ?? 0;
    seen.set(item.uri, count + 1);
    return `${item.uri}#${count}`;
  };
  const currentKey = track && !state.narrating ? keyOf(track) : "";
  const queueKeys = queue.map(keyOf);
  const rows = useRef(new Map<string, HTMLElement>());
  const tops = useRef(new Map<string, number>());
  const scroller = useRef<HTMLDivElement>(null);
  const order = [currentKey, ...queueKeys].join(" ");
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const origin = box.getBoundingClientRect().top - box.scrollTop;
    const previous = tops.current;
    const animate = previous.size > 0 && !state.settings.reduce_motion;
    const entries = [...rows.current.entries()];
    // Pass 1: read current visual positions and collect active animations.
    const shownTops = entries.map(
      ([, element]) => element.getBoundingClientRect().top - origin,
    );
    const animations = entries.map(([, element]) => element.getAnimations());
    // Pass 2: cancel running animations in one write batch.
    for (const list of animations) {
      for (const animation of list) animation.cancel();
    }
    // Pass 3: read resting layout positions and heights in one read batch.
    const next = new Map<string, number>();
    const moves: [HTMLElement, number | undefined, number, number][] = [];
    for (let i = 0; i < entries.length; i++) {
      const [key, element] = entries[i];
      const top = element.getBoundingClientRect().top - origin;
      next.set(key, top);
      const rest = previous.get(key);
      const before = rest === undefined ? undefined : rest + shownTops[i] - top;
      if (animate && (before === undefined || Math.abs(before - top) > 0.5))
        moves.push([element, before, top, element.offsetHeight]);
    }
    // Skip and Previous move the list by one place: rows slide that step
    // and songs joining the end fade in. Any other change (a reshuffle, a
    // new list) shows at once, since sliding or fading a whole list read as
    // the queue blanking and jumping.
    const moved = moves.filter(([, before]) => before !== undefined);
    const step = (before: number, top: number, height: number) =>
      Math.abs(before - top) <= height * 1.5;
    const stepped = moved.filter(([, before, top, height]) =>
      step(before!, top, height),
    );
    const shifted = moved.length
      ? stepped.length >= moved.length * 0.8
      : moves.length <= 3;
    // Pass 4: start WAAPI animations in one write batch.
    if (shifted)
      for (const [element, before, top, height] of moves) {
        if (before !== undefined && !step(before, top, height)) continue;
        element.animate(
          before !== undefined
            ? [
                { transform: `translateY(${before - top}px)` },
                { transform: "none" },
              ]
            : [{ opacity: 0 }, { opacity: 1 }],
          { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        );
      }
    tops.current = next;
  }, [order, state.settings.reduce_motion]);
  const row = (
    item: Track,
    key: string,
    current = false,
    removable = false,
  ) => (
    <button
      key={key}
      // Right-click opens the song menu, which can take these songs out.
      data-context-route={item.id ? `track:${item.id}` : undefined}
      data-removable={removable || undefined}
      ref={(element) => {
        if (element) rows.current.set(key, element);
        else rows.current.delete(key);
      }}
      className={`next-track queue-row ${current ? "current" : ""}`}
      onClick={
        current
          ? undefined
          : // Skip ahead to it, keeping the playlist and the rest of the queue.
            () => onPlayer({ command: "skip_to", uri: item.uri, track: item })
      }
      disabled={current}
    >
      <Cover images={item.album.images} />
      <div>
        <Marquee text={item.name} reduceMotion={state.settings.reduce_motion}>
          {item.name}
        </Marquee>
        <span>{artistNames(item)}</span>
      </div>
    </button>
  );
  return (
    <aside className="now-playing queue-panel">
      {/* Liquid Glass already draws this artwork behind the window. */}
      {!state.settings.liquid_glass && (
        <Ambience
          track={track}
          motion={motion}
          reduceMotion={state.settings.reduce_motion}
          animate={state.playback.is_playing}
        />
      )}
      <div className="now-playing-scroll" ref={scroller}>
        <div className="section-heading">
          <h2>Queue</h2>
          <div className="queue-header-actions">
            {!jam && onJamJoin && (
              <button
                className="text-link muted"
                onClick={onJamJoin}
                title="Join a Jam from a link you copied"
              >
                Join a Jam
              </button>
            )}
            <button
              className="icon-button"
              onClick={onClose}
              title="Close queue"
            >
              <X size={18} />
            </button>
          </div>
        </div>
        {jam && (
          <JamCard
            jam={jam}
            invite={jamInvite}
            hostName={state.profile?.display_name ?? ""}
            onInvite={(open) => onJamInvite?.(open)}
            onCopy={() => onJamCopy?.()}
            onEnd={() => onJamEnd?.()}
            onControl={(allowed) => onJamControl?.(allowed)}
          />
        )}
        {track && !state.narrating && (
          <section className="queue-section">
            <h3>Now playing</h3>
            {row(track, currentKey, true)}
          </section>
        )}
        {queued > 0 && (
          <section className="queue-section">
            <div className="queue-heading">
              <h3>Next in queue</h3>
              <button
                className="text-link muted"
                onClick={() => onPlayer({ command: "clear_queue" })}
              >
                Clear queue
              </button>
            </div>
            {queue
              .slice(0, queued)
              .map((item, index) => row(item, queueKeys[index], false, true))}
          </section>
        )}
        {/* DJ keeps its picks to itself, as in Spotify: only Now playing
            and songs the listener queued show. */}
        {!dj && (queued < queue.length || !queue.length) && (
          <section className="queue-section">
            <h3>{from ? `Next from: ${from}` : "Next up"}</h3>
            {queue.length ? (
              queue
                .slice(queued)
                .map((item, index) =>
                  row(
                    item,
                    queueKeys[queued + index],
                    false,
                    queued + index < removable,
                  ),
                )
            ) : (
              <p className="queue-empty">Nothing is queued yet.</p>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}

/** Performers plus songwriters, merged by name like Spotify's credits card. */
export function trackCredits(track: Track) {
  const credits = track.artists.map((artist) => ({
    name: artist.name,
    artist: artist as Artist | undefined,
    roles: ["Main Artist"],
  }));
  for (const writer of track.songwriters ?? []) {
    const existing = credits.find(
      (credit) => credit.name.toLowerCase() === writer.toLowerCase(),
    );
    if (existing) existing.roles.push("Writer");
    else credits.push({ name: writer, artist: undefined, roles: ["Writer"] });
  }
  return credits;
}

function CreditsCard({
  track,
  saved,
  onArtist,
  onFollow,
}: {
  track: Track;
  saved: Record<string, boolean>;
  onArtist: (artist: Artist) => void;
  onFollow: (artist: Artist) => void;
}) {
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [track.uri]);
  const credits = trackCredits(track);
  // Show all opens Spotify's full Credits dialog, when Spotify knows the song.
  return (
    <article className="now-card">
      <div className="card-heading">
        <span>Credits</span>
        {(track.id || credits.length > 3) && (
          <button className="text-link muted" onClick={() => setAll(true)}>
            Show all
          </button>
        )}
      </div>
      {all && track.id && (
        <CreditsDialog
          track={track}
          saved={saved}
          onArtist={onArtist}
          onFollow={onFollow}
          onClose={() => setAll(false)}
        />
      )}
      <div className="card-content credit-list">
        {(all && !track.id ? credits : credits.slice(0, 3)).map((credit) => (
          <div key={credit.name} className="credit">
            <div>
              {credit.artist ? (
                <button
                  className="text-link"
                  onClick={() => onArtist(credit.artist!)}
                >
                  {credit.name}
                </button>
              ) : (
                <span className="credit-name">{credit.name}</span>
              )}
              <p>{credit.roles.join(" • ")}</p>
            </div>
            {credit.artist?.id && (
              <button
                className="pill outline"
                onClick={() => onFollow(credit.artist!)}
              >
                {saved[
                  credit.artist.uri ?? `spotify:artist:${credit.artist.id}`
                ]
                  ? "Following"
                  : "Follow"}
              </button>
            )}
          </div>
        ))}
      </div>
    </article>
  );
}

export function HistoryChevron({ back }: { back: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="25"
      height="25"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points={back ? "15 4 7 12 15 20" : "9 4 17 12 9 20"} />
    </svg>
  );
}
