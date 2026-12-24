import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { youtubeEmbedId } from "./youtube-embed";
import {
  ArrowUpRight,
  Check,
  Download,
  Heart,
  LoaderCircle,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import {
  lineKind,
  loadWrapped,
  milestoneCount,
  milestonesPassed,
  storyDuration,
  storyHero,
  artistRanking,
  storyDeck,
  storyPlace,
  storySong,
  storySound,
  storyLayout,
  storyWaits,
  storyHolds,
  rankedArtists,
  yearHeading,
  countdownPlaces,
  withPlace,
  playClip,
  artistVideo,
  warmClips,
  stopWarming,
  storyChoices,
  type Wrapped,
  type WrappedCard,
  type WrappedDeck as Deck,
  type WrappedPick,
  type WrappedLine,
  type WrappedQuiz,
  type WrappedSong,
  type WrappedStory,
  type WrappedYear,
} from "./wrapped";
import { useMotionCover } from "./motion-cover";
import type { Track } from "./types";
import { WrappedRing } from "./WrappedRing";
import { WrappedBars } from "./WrappedBars";
import { WrappedDeck } from "./WrappedDeck";
import { WrappedPlace } from "./WrappedPlace";
import { drawCard, type CardStyle } from "./wrapped-card";
import { rpc } from "./bridge";
import {
  endWrapped,
  leaveWrapped,
  openWrapped,
  saveAnswer,
  savedAnswer,
} from "./wrapped-session";
import { prefetchCanvas } from "./components";
import "./WrappedView.css";

const HOLD_MS = 220;
const SETTLE_MS = 700;
const WARM_AFTER_MS = 2500;
/** The story's picture or colour burst gets the stage before its words. */
const LEAD_MS = 900;
/** A long line's words all appear within this long. */
const WORDS_MS = 550;
const LOOP_LEAD_MS = 300;

const isControl = (target: EventTarget | null) =>
  target instanceof Element &&
  !!target.closest(
    "button, a, input, [role=button], [role=tab], .wrapped-pile, .wrapped-place",
  );

function useStill(reduceMotion: boolean) {
  const [system, setSystem] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const read = () => setSystem(media.matches);
    media.addEventListener("change", read);
    return () => media.removeEventListener("change", read);
  }, []);
  return reduceMotion || system;
}

type LibraryPlaylist = { id: string; image?: string };

export function WrappedView({
  account,
  playingUri,
  playing,
  track,
  positionMs,
  observedAt,
  volume,
  reduceMotion,
  animatedCovers,
  canvasUrl,
  playlists,
  libraryIds,
  onAddPlaylist,
  onOpenPlaylist,
  onSeek,
  onPause,
  onResume,
  lyrics,
  onPlay,
  onPlayAt,
  isSaved,
  onSaveSong,
  onClose: onLeave,
}: {
  account: string;
  playingUri?: string;
  playing: boolean;
  track?: Track;
  /** Where the song was at `observedAt`. */
  positionMs: number;
  observedAt: number;
  /** The player's volume, 0 to 100. */
  volume: number;
  reduceMotion: boolean;
  animatedCovers: boolean;
  canvasUrl?: string;
  /** Library playlists by name, for lists that send only names. */
  playlists?: Map<string, LibraryPlaylist>;
  libraryIds?: Set<string>;
  onAddPlaylist?: (id: string) => Promise<unknown>;
  onOpenPlaylist: (id: string) => void;
  onSeek: (positionMs: number) => void;
  onPause?: () => void;
  onResume?: () => void;
  /** Lyrics for the playing song, shown above it while the Now playing
   * panel is closed. */
  lyrics?: ReactNode;
  onPlay: (uris: string[], offset: number) => void;
  onPlayAt: (uri: string, positionMs: number) => void;
  isSaved?: (uri: string) => boolean;
  onSaveSong?: (uri: string) => void;
  onClose: () => void;
}) {
  const [wrapped, setWrapped] = useState<Wrapped | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const still = useStill(reduceMotion);
  const [index, setIndex] = useState(() => openWrapped(account).index);
  const [paused, setPaused] = useState(false);
  const [chosen, setChosen] = useState<number | null>(null);
  const [music, setMusic] = useState(true);
  const [counted, setCounted] = useState("");
  const held = useRef<{ timer: number; holding: boolean } | null>(null);
  // Going elsewhere in the app keeps the place; closing starts over.
  useEffect(() => {
    openWrapped(account);
    return leaveWrapped;
  }, [account]);
  useEffect(() => {
    openWrapped(account).index = index;
  }, [account, index]);
  const closed = useRef(onLeave);
  closed.current = onLeave;
  const onClose = useCallback(() => {
    endWrapped();
    closed.current();
  }, []);

  useEffect(() => {
    let live = true;
    setFailed(false);
    loadWrapped(account).then(
      (result) => live && setWrapped(result),
      (reason) => {
        console.error("Wrapped didn't load:", reason);
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [account, attempt]);

  const stories = wrapped?.stories ?? [];
  const count = stories.length;
  const places = useMemo(() => countdownPlaces(stories), [stories]);
  const summary = useMemo(() => summaryContext(stories), [stories]);
  // One place past the last story is the closing page.
  const finale = !!wrapped && count > 0 && index >= count;
  const jump = useCallback((next: number) => {
    setPaused(false);
    setChosen(null);
    setIndex(next);
  }, []);
  const step = useCallback(
    (by: number) => {
      if (index + by > count) onClose();
      else jump(Math.max(index + by, 0));
    },
    [index, count, jump, onClose],
  );

  // Each section plays its song in Lyssna, as Spotify's own Wrapped does;
  // sections sharing a song carry on without restarting it.
  const story = stories[index];
  const remembered = useMemo(
    () => savedAnswer(account, story),
    [account, story],
  );
  const answered = chosen ?? remembered;
  const answer = useCallback(
    (choice: number) => {
      setChosen(choice);
      if (story) saveAnswer(account, story, choice);
    },
    [account, story],
  );
  const counting =
    !still &&
    !!story?.tiers?.length &&
    !!storyHero(story) &&
    counted !== story.id;
  const finishCount = useCallback(() => setCounted(story?.id ?? ""), [story]);
  const advance = useCallback(() => {
    if (counting) finishCount();
    else step(1);
  }, [counting, finishCount, step]);
  // The opening cards have no song of their own; the first one sets the mood.
  const firstSong = stories.findIndex((item) => storySong(item));
  const deck = useMemo(
    () => (story ? storyDeck(story, stories[index + 1]) : null),
    [stories, story, index],
  );
  const place = storyPlace(story);
  const [placeSong, setPlaceSong] = useState("");
  const sound = place || story?.audio ? undefined : story?.audio_url;
  const song =
    answered != null && story?.quiz?.reveal_song
      ? story.quiz.reveal_song
      : story && !sound && !place
        ? (storySong(story) ??
          deck?.cards[0].song ??
          (firstSong > index ? storySong(stories[firstSong]) : undefined))
        : undefined;
  const lastSong = useRef("");
  const upcoming = useRef(() => {});
  const songRef = useRef(song);
  songRef.current = song;
  // After an artist video the next story starts its own song; only when it
  // has none, or it is the song that was paused, does playback resume.
  const afterVideo = useCallback(() => {
    const next = songRef.current;
    if (!next || next.uri === playingRef.current) onResume?.();
    else lastSong.current = "";
  }, [onResume]);
  const playingRef = useRef(playingUri);
  playingRef.current = playingUri;
  // The song Wrapped started and where, so it can loop while a story waits.
  const started = useRef<{ uri: string; startMs: number }>(undefined);
  const players = useRef({ onPlay, onPlayAt, onSeek });
  players.current = {
    onPlay: (uris, offset) => {
      started.current =
        uris.length === 1 ? { uri: uris[0], startMs: 0 } : undefined;
      onPlay(uris, offset);
    },
    onPlayAt: (uri, startMs) => {
      started.current = { uri, startMs };
      onPlayAt(uri, startMs);
    },
    onSeek,
  };
  const startSongs = useCallback(
    (uris: string[], offset: number) => players.current.onPlay(uris, offset),
    [],
  );
  const startAt = useCallback(
    (uri: string, startMs: number) => players.current.onPlayAt(uri, startMs),
    [],
  );
  const durationMs = track?.duration_ms ?? 0;
  useEffect(() => {
    const looped = started.current;
    if (!playing || !durationMs || looped?.uri !== playingUri) return;
    const left = durationMs - positionMs - (Date.now() - observedAt);
    const timer = window.setTimeout(
      () => players.current.onSeek(looped?.startMs ?? 0),
      Math.max(0, left - LOOP_LEAD_MS),
    );
    return () => window.clearTimeout(timer);
  }, [playing, playingUri, durationMs, positionMs, observedAt]);
  useEffect(() => {
    if (!music || !song || song.uri === lastSong.current) return;
    if (song.uri === playingRef.current) {
      lastSong.current = song.uri;
      return;
    }
    let cancel = () => {};
    // Each new song costs an audio key and Spotify throttles them, so while
    // the listener skips ahead a story's song waits to see if they stay.
    const timer = window.setTimeout(() => {
      lastSong.current = song.uri;
      cancel = playClip(song, startSongs, startAt);
    }, SETTLE_MS);
    upcoming.current = () => {
      cancel();
      window.clearTimeout(timer);
    };
    return upcoming.current;
  }, [song, music]);
  // A song the listener picks plays even with the stories' music off.
  const picked = useCallback(() => {
    upcoming.current();
    lastSong.current = songRef.current?.uri ?? "";
    setMusic(true);
  }, []);
  const pickSongs = useCallback(
    (uris: string[], offset: number) => {
      picked();
      startSongs(uris, offset);
    },
    [picked, startSongs],
  );
  const pickAt = useCallback(
    (uri: string, startMs: number) => {
      picked();
      startAt(uri, startMs);
    },
    [picked, startAt],
  );
  const cancelSpot = useRef(() => {});
  useEffect(
    () => () => {
      cancelSpot.current();
      setPlaceSong("");
    },
    [index],
  );
  const toggleMusic = () => {
    setMusic(!music);
    if (music) {
      if (playing && started.current?.uri === playingUri) onPause?.();
      lastSong.current = "";
    } else if (!playing && song && song.uri === playingUri) onResume?.();
  };
  // Only what is about to play: each lined-up song costs an audio key, and
  // Spotify stalls playback when asked for many.
  useEffect(() => {
    stopWarming();
    if (!music) return;
    const timer = window.setTimeout(
      () =>
        warmClips([
          ...stories
            .slice(index + 1, index + 3)
            .flatMap((item) => storySong(item) ?? []),
          ...(stories[index]?.quiz?.reveal_song
            ? [stories[index].quiz.reveal_song]
            : []),
          ...(stories[index] ? storyChoices(stories[index]) : []),
        ]),
      WARM_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [stories, index, music]);
  useEffect(() => stopWarming, []);
  useEffect(() => {
    if (still || !music) return;
    const ahead = stories
      .slice(index + 1)
      .map(storySong)
      .find((next) => next && next.uri !== songRef.current?.uri);
    if (!ahead) return;
    const timer = window.setTimeout(
      () => prefetchCanvas(ahead.uri),
      WARM_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [stories, index, still, music]);

  // A quiz waits for its answer, and a timeline or the summary for the
  // listener to move on.
  const [videoState, setVideoState] = useState<{
    id: string;
    failed: boolean;
  }>();
  const videoNow =
    story?.video && videoState?.id === story.video.id ? videoState : undefined;
  const waiting =
    !!story &&
    (counting ||
      (storyWaits(story) && answered == null) ||
      (!!story.video && !videoNow));
  // These fill their bar, then stay until the listener moves on.
  const holds =
    !!story &&
    (still ||
      !!story.quiz ||
      !!deck ||
      !!place ||
      (!!story.video && !videoNow?.failed) ||
      storyHolds(stories, index));
  useEffect(() => {
    for (const ahead of stories.slice(index, index + 3))
      if (ahead.video) void artistVideo(ahead.video.id);
      else if (ahead.audio_url && !ahead.audio)
        void storySound(ahead.audio_url);
  }, [stories, index]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === " " && isControl(event.target)) return;
      const choice = Number(event.key) - 1;
      if (event.key === "ArrowRight") advance();
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === " ") setPaused((value) => !value);
      else if (event.key === "Escape") onClose();
      else if (
        waiting &&
        story?.quiz &&
        choice >= 0 &&
        choice < story.quiz.choices.length
      )
        answer(choice);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [step, advance, answer, onClose, waiting, story]);

  // Click to go on, right-click to go back; hold to pause.
  const press = (event: PointerEvent) => {
    if (event.button !== 0 || isControl(event.target)) return;
    const timer = window.setTimeout(() => {
      if (held.current) held.current.holding = true;
      setPaused(true);
    }, HOLD_MS);
    held.current = { timer, holding: false };
  };
  const release = () => {
    const hold = held.current;
    held.current = null;
    if (!hold) return;
    window.clearTimeout(hold.timer);
    if (hold.holding) {
      setPaused(false);
      return;
    }
    advance();
  };
  const back = (event: MouseEvent) => {
    event.preventDefault();
    if (!isControl(event.target)) step(-1);
  };

  const motion = useMotionCover(track, animatedCovers);
  const video =
    canvasUrl && !youtubeEmbedId(canvasUrl) && song && playingUri === song.uri
      ? canvasUrl
      : undefined;
  const cover =
    song && playingUri === song.uri
      ? (track?.album.images[0]?.url ?? song.image)
      : song?.image;
  const progress = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = progress.current;
    if (bar?.contains(document.activeElement))
      bar.querySelector<HTMLElement>("[aria-current]")?.focus();
  }, [index]);
  const likes = story?.id === "wrapped-twin-4" ? storySong(story) : undefined;
  // Some cards name no grain; the year's grain still belongs behind them.
  const grain = story?.texture ?? stories.find((item) => item.texture)?.texture;

  return (
    <section
      className={`wrapped-view ${story?.video ? "watching" : ""} ${still ? "still" : ""}`}
      aria-label="Your Wrapped"
      style={
        {
          "--wrapped-bg": story?.background ?? "#121212",
          "--wrapped-accent": story?.accent ?? "#cded74",
          "--wrapped-grain": grain ? `url("${grain}")` : "none",
          "--lead": still ? "0ms" : `${LEAD_MS}ms`,
        } as CSSProperties
      }
      onPointerDown={press}
      onPointerUp={release}
      onPointerCancel={() => {
        if (held.current) window.clearTimeout(held.current.timer);
        held.current = null;
        setPaused(false);
      }}
      onContextMenu={back}
    >
      <div className="wrapped-backdrop" aria-hidden>
        {cover && !video && !story?.video && (
          <img key={cover} className="wrapped-cover" src={cover} alt="" />
        )}
        {video && (
          <video
            key={video}
            className="wrapped-canvas"
            src={video}
            autoPlay
            muted
            loop
            playsInline
          />
        )}
        <span className="wrapped-blob one" />
        <span className="wrapped-blob two" />
        {!story?.video && !deck && !place && (
          <WrappedRing playing={playing} still={still} />
        )}
        {story && <span key={story.id} className="wrapped-burst" />}
      </div>
      <header className="wrapped-top">
        <nav
          ref={progress}
          className="wrapped-progress"
          aria-label="Wrapped stories"
        >
          {stories.map((item, at) => (
            <button
              key={item.id}
              aria-label={`${at + 1}. ${item.lines[0]?.text || item.label || "Story"}`}
              aria-current={at === index ? "step" : undefined}
              tabIndex={at === index ? 0 : -1}
              onClick={() => jump(at)}
              className={
                at < index || (still && at === index)
                  ? "seen"
                  : at === index
                    ? "now"
                    : ""
              }
            >
              {at === index && !still && (
                <i
                  key={`${item.id}-${answered ?? "open"}`}
                  style={{
                    animationDuration: `${storyDuration(item)}ms`,
                    animationPlayState:
                      paused || waiting ? "paused" : "running",
                  }}
                  onAnimationEnd={() => {
                    if (!holds) step(1);
                  }}
                />
              )}
            </button>
          ))}
          {count > 0 && (
            <button
              className={finale ? "seen" : ""}
              aria-label={`${count + 1}. The end`}
              aria-current={finale ? "step" : undefined}
              tabIndex={finale ? 0 : -1}
              onClick={() => jump(count)}
            />
          )}
        </nav>
        <div className="wrapped-controls">
          {story && !story.video && (
            <button
              aria-label="Play music as stories change"
              title={music ? "Turn music off" : "Turn music on"}
              aria-pressed={music}
              onClick={toggleMusic}
            >
              <Music size={18} />
            </button>
          )}
          {story && (
            <button
              aria-label={paused ? "Resume Wrapped" : "Pause Wrapped"}
              title={paused ? "Resume" : "Pause"}
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? (
                <Play size={18} fill="currentColor" />
              ) : (
                <Pause size={18} fill="currentColor" />
              )}
            </button>
          )}
          <button aria-label="Close Wrapped" title="Close" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
      </header>
      {!wrapped ? (
        <div className="wrapped-status" role="status">
          {failed ? (
            <div className="wrapped-retry">
              <p>
                Couldn't load your Wrapped. Check your connection and try again.
              </p>
              <button
                className="wrapped-save"
                onClick={() => setAttempt((value) => value + 1)}
              >
                <RotateCcw aria-hidden />
                <span>Try again</span>
              </button>
            </div>
          ) : (
            <LoaderCircle className="spin" size={32} aria-label="Loading" />
          )}
        </div>
      ) : finale ? (
        <article className="wrapped-story wrapped-end" aria-label="The end">
          <h1>That's your year</h1>
          <p>Thanks for listening with Lyssna.</p>
          <div>
            <button
              className="wrapped-save"
              onClick={() => {
                setCounted("");
                jump(0);
              }}
            >
              <RotateCcw aria-hidden />
              <span>Watch again</span>
            </button>
            <button className="wrapped-save plain" onClick={onClose}>
              <span>Done</span>
            </button>
          </div>
        </article>
      ) : !story ? (
        <div className="wrapped-status" role="status">
          <p>Spotify hasn't made a Wrapped for you yet.</p>
        </div>
      ) : place ? (
        <WrappedPlace
          key={story.id}
          story={story}
          scene={place}
          playingUri={playingUri}
          still={still}
          gain={voiceGain(volume)}
          quiet={!music || placeSong === story.id}
          paused={paused}
          onPlay={(picked) => {
            setPlaceSong(story.id);
            cancelSpot.current();
            cancelSpot.current = playClip(picked, pickSongs, pickAt);
          }}
          onNext={advance}
          playing={playing}
          onPause={onPause}
          onResume={afterVideo}
        />
      ) : (
        <StoryContent
          key={story.id}
          after={
            likes && onSaveSong ? (
              <button
                className={`wrapped-save ${isSaved?.(likes.uri) ? "done" : ""}`}
                disabled={isSaved?.(likes.uri)}
                onClick={() => onSaveSong(likes.uri)}
              >
                {isSaved?.(likes.uri) ? (
                  <Check aria-hidden />
                ) : (
                  <Heart aria-hidden />
                )}
                <span>
                  {isSaved?.(likes.uri)
                    ? "Saved to Liked Songs"
                    : "Save to Liked Songs"}
                </span>
              </button>
            ) : (
              story.save &&
              onAddPlaylist && (
                <SaveButton
                  save={story.save}
                  saved={libraryIds?.has(story.save.uri.split(":").pop() ?? "")}
                  onAdd={onAddPlaylist}
                />
              )
            )
          }
          story={withPlace(story, places.get(story.id))}
          playingUri={playingUri}
          video={video}
          motion={motion ?? undefined}
          trackCover={track?.album.images[0]?.url}
          summary={summary}
          still={still}
          playlists={playlists}
          answered={answered}
          onAnswer={answer}
          deck={deck}
          onNext={advance}
          counting={counting}
          onCounted={finishCount}
          onOpenPlaylist={onOpenPlaylist}
          onPlay={pickSongs}
          onPlayAt={pickAt}
        />
      )}
      {story?.video && (
        <ArtistVideo
          key={story.video.id}
          id={story.video.id}
          paused={paused}
          playing={playing}
          volume={volume}
          onState={setVideoState}
          onPause={onPause}
          onResume={afterVideo}
        />
      )}
      {sound && !song && (
        <StorySound
          key={sound}
          url={sound}
          on={music}
          playing={playing}
          volume={volume}
          onPause={onPause}
          onResume={() => music && afterVideo()}
        />
      )}
      {(track || (song && music)) &&
        !(sound && !song && music) &&
        !story?.video &&
        !finale && (
          <div
            className={`wrapped-now ${lyrics ? "with-lyrics" : ""}`}
            onPointerDown={(event) => event.stopPropagation()}
            onPointerUp={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
          >
            {lyrics && <div className="wrapped-now-lyrics">{lyrics}</div>}
            <button
              className="wrapped-now-song"
              title="Play full song"
              aria-label={`Play full song: ${track ? track.name : song?.title}`}
              onClick={() => {
                const uri = track?.uri ?? song?.uri;
                if (uri) pickAt(uri, 0);
              }}
            >
              {(track ? track.album.images[0]?.url : song?.image) && (
                <img
                  src={track ? track.album.images[0]?.url : song?.image}
                  alt=""
                  draggable={false}
                />
              )}
              <span>
                <strong>{track ? track.name : song?.title}</strong>
                <small>
                  {track
                    ? track.artists.map((artist) => artist.name).join(", ")
                    : song?.artists}
                </small>
              </span>
            </button>
          </div>
        )}
    </section>
  );
}

function StoryContent({
  story,
  playingUri,
  video,
  motion,
  trackCover,
  still,
  playlists: libraryPlaylists,
  summary,
  answered,
  onAnswer,
  onOpenPlaylist,
  onPlay,
  onPlayAt,
  after,
  counting,
  onCounted,
  deck,
  onNext,
}: {
  deck: Deck | null;
  onNext: () => void;
  after?: ReactNode;
  counting: boolean;
  onCounted: () => void;
  story: WrappedStory;
  playingUri?: string;
  video?: string;
  motion?: string;
  trackCover?: string;
  still: boolean;
  playlists?: Map<string, LibraryPlaylist>;
  summary: SummaryContext;
  answered: number | null;
  onAnswer: (choice: number) => void;
  onOpenPlaylist: (id: string) => void;
  onPlay: (uris: string[], offset: number) => void;
  onPlayAt: (uri: string, positionMs: number) => void;
}) {
  const [year, setYear] = useState(0);
  const hero = storyHero(story);
  const {
    lines,
    pictures,
    songs,
    entries: listed,
    facts,
    years,
    cards,
    picks,
    feature,
    dense,
    spotlight,
    playlists,
  } = storyLayout(story, summary.artists);
  const ranking = artistRanking(story);
  const entries = ranking ?? listed;
  const cancelClip = useRef(() => {});
  const playingNow = useRef(playingUri);
  playingNow.current = playingUri;
  useEffect(() => () => cancelClip.current(), []);
  const playCard = useCallback(
    (song: WrappedSong) => {
      if (song.uri === playingNow.current) return;
      cancelClip.current();
      cancelClip.current = playClip(song, onPlay, onPlayAt);
    },
    [onPlay, onPlayAt],
  );
  const uris = songs.map((song) => song.uri);
  const media =
    !!deck ||
    pictures.length > 0 ||
    songs.length > 0 ||
    entries.length > 0 ||
    years.length > 0 ||
    !!feature;
  // The song's Canvas, else its album's animated cover.
  const featureVideo =
    feature?.uri && feature.uri === playingUri ? video : undefined;
  // A lone cover is the playing song's album when the artwork matches.
  const ownsCover =
    (!!feature?.uri && feature.uri === playingUri) ||
    (!!feature?.image && sameArtwork(feature.image, trackCover));
  const featureMotion = ownsCover && !featureVideo ? motion : undefined;
  let order = 0;
  const enter = () => ({ "--enter": order++ }) as CSSProperties;
  if (cards.length)
    return (
      <article
        className="wrapped-story cards"
        aria-label={story.label || undefined}
      >
        <SummaryCards
          cards={cards}
          background={story.background ?? "#121212"}
          accent={story.accent ?? "#cded74"}
          summary={summary}
        />
      </article>
    );
  return (
    <article
      className={[
        "wrapped-story",
        media && "with-media",
        dense && "dense",
        spotlight && !deck && "spotlight",
        !media && lines.length > 14 && "long",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={story.label || undefined}
    >
      <div className="wrapped-words">
        {hero && (
          <div className="wrapped-hero" style={enter()}>
            {story.tiers && story.tiers.length > 0 ? (
              <Milestones
                value={hero.value}
                tiers={story.tiers}
                running={counting}
                onDone={onCounted}
              />
            ) : (
              <strong>
                <CountUp value={hero.value} delay={LEAD_MS} still={still} />
              </strong>
            )}
            {hero.label && <span>{hero.label}</span>}
          </div>
        )}
        {lines.map((line) => (
          <TextLine
            key={line.text}
            line={
              years.length
                ? { ...line, text: yearHeading(line.text, year) }
                : line
            }
            style={enter()}
            words={spotlight && !deck}
            song={story.audio}
          />
        ))}
        {after && (
          <div className="wrapped-after" style={enter()}>
            {after}
          </div>
        )}
        {picks.length > 0 && (
          <Picks
            picks={picks}
            playingUri={playingUri}
            enter={enter}
            onPlay={onPlay}
            onPlayAt={onPlayAt}
          />
        )}
        {facts.length > 0 && (
          <dl className="wrapped-facts">
            {facts.map((fact) => (
              <div key={fact.label} style={enter()}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {story.quiz && (
          <QuizCard
            quiz={story.quiz}
            answered={answered}
            still={still}
            onAnswer={onAnswer}
            enter={enter}
          />
        )}
      </div>
      {deck ? (
        <div className="wrapped-media">
          <WrappedDeck
            deck={deck}
            songs={story.songs}
            still={still}
            style={enter()}
            onPlay={playCard}
            onDone={onNext}
          />
        </div>
      ) : (
        media && (
          <div className="wrapped-media">
            {feature && (feature.image || featureVideo) && (
              <figure className="wrapped-feature">
                {featureVideo ? (
                  <video
                    key={featureVideo}
                    src={featureVideo}
                    autoPlay
                    muted
                    loop
                    playsInline
                  />
                ) : featureMotion ? (
                  <video
                    key={featureMotion}
                    className="motion"
                    src={featureMotion}
                    poster={feature.image}
                    autoPlay
                    muted
                    loop
                    playsInline
                  />
                ) : (
                  <img src={feature.image} alt="" draggable={false} />
                )}
                {"caption" in feature && feature.caption && (
                  <figcaption>{feature.caption}</figcaption>
                )}
              </figure>
            )}
            {years.length > 0 && (
              <YearTimeline
                years={years}
                shown={year}
                onShow={setYear}
                style={enter()}
                onPlay={onPlay}
                onPlayAt={onPlayAt}
              />
            )}
            {entries.length > 0 && (
              <ol className="wrapped-entries">
                {entries.map((entry, at) => {
                  const uri = entry.uri ?? entry.extra?.uri;
                  const owned = playlists
                    ? libraryPlaylists?.get(entry.title)
                    : undefined;
                  const image = entry.image ?? owned?.image;
                  const open = owned
                    ? () => onOpenPlaylist(owned.id)
                    : uri
                      ? () => onPlay([uri], 0)
                      : undefined;
                  const name = owned
                    ? `Open ${entry.title}`
                    : `Play ${entry.extra?.title ?? entry.title}`;
                  return (
                    <li
                      key={`${entry.title}:${at}`}
                      style={enter()}
                      className={
                        // A song list marks what is playing; Spotify's labelled
                        // lists build up to their last entry.
                        (
                          entries.some((item) => item.uri ?? item.extra?.uri)
                            ? uri === playingUri
                            : !!entry.eyebrow && at === entries.length - 1
                        )
                          ? "now"
                          : undefined
                      }
                      {...(open && {
                        role: "button",
                        tabIndex: 0,
                        title: name,
                        "aria-label": name,
                        "data-playable": "",
                        onClick: open,
                        onKeyDown: (event: ReactKeyboardEvent) => {
                          if (event.key !== "Enter" && event.key !== " ")
                            return;
                          event.preventDefault();
                          open();
                        },
                      })}
                    >
                      {(playlists || entries.length > 2) && !entry.eyebrow && (
                        <span className="wrapped-rank">
                          <b>{entry.rank ?? at + 1}</b>
                          {owned ? (
                            <ArrowUpRight className="line" aria-hidden />
                          ) : (
                            <Play aria-hidden />
                          )}
                        </span>
                      )}
                      {image && <img src={image} alt="" draggable={false} />}
                      <div>
                        {entry.eyebrow && <small>{entry.eyebrow}</small>}
                        <strong>{entry.title}</strong>
                        {entry.sub && <span>{entry.sub}</span>}
                        {entry.note && <p>{entry.note}</p>}
                        {entry.extra && (
                          <em>
                            <img
                              src={entry.extra.image}
                              alt=""
                              draggable={false}
                            />
                            {entry.extra.title}
                          </em>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {pictures.length > 0 && (
              <div className="wrapped-pictures" style={enter()}>
                {pictures.map((picture) => (
                  <figure key={picture.url}>
                    <img
                      src={picture.url}
                      alt={picture.alt ?? ""}
                      draggable={false}
                    />
                    {picture.alt && <figcaption>{picture.alt}</figcaption>}
                  </figure>
                ))}
              </div>
            )}
            {songs.length > 0 && (
              <ol
                className={`wrapped-songs ${songs.length > 5 ? "grid" : "ranked"}`}
                style={enter()}
              >
                {songs.map((song, at) => (
                  <li key={song.uri}>
                    <button
                      className={song.uri === playingUri ? "playing" : ""}
                      aria-label={`Play ${song.title} by ${song.artists}`}
                      onClick={() => onPlay(uris, at)}
                    >
                      {songs.length > 1 && songs.length <= 5 && (
                        <span className="wrapped-rank">{at + 1}</span>
                      )}
                      <span className="wrapped-song-art">
                        {song.image && (
                          <img src={song.image} alt="" draggable={false} />
                        )}
                        <Play size={20} fill="currentColor" />
                      </span>
                      <span className="wrapped-song-text">
                        <strong>{song.title}</strong>
                        <small>{song.artists}</small>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )
      )}
    </article>
  );
}

/** Spotify serves one picture at several sizes; the end of its id is the same. */
function sameArtwork(one?: string, other?: string) {
  const id = (url?: string) =>
    url?.match(/\/image\/[0-9a-f]{16}([0-9a-f]{24})/)?.[1];
  return !!id(one) && id(one) === id(other);
}

function TextLine({
  line,
  style,
  words,
  song,
}: {
  line: WrappedLine;
  style?: CSSProperties;
  words?: boolean;
  song?: WrappedSong;
}) {
  const tokens = words ? line.text.split(" ") : [];
  const by = song && line.text.startsWith(`${song.title} by `);
  if (by)
    return (
      <p
        className="wrapped-line song-line"
        style={{
          ...style,
          ...(line.boxed ? { "--wrapped-box": line.boxed } : {}),
        }}
      >
        <span>{song.title}</span>
        <small>{line.text.slice(song.title.length + 1)}</small>
      </p>
    );
  return (
    <p
      className={`wrapped-line ${lineKind(line.size)} ${line.boxed ? "boxed" : ""} ${line.byline ? "byline" : ""}`}
      style={{
        ...style,
        ...(line.boxed ? { "--wrapped-box": line.boxed } : {}),
      }}
    >
      {words ? (
        <span
          className="wrapped-words-in"
          style={
            {
              "--word-step": `${Math.min(90, WORDS_MS / Math.max(1, tokens.length - 1))}ms`,
            } as CSSProperties
          }
        >
          {tokens.map((word, at) => (
            <span
              key={at}
              className="wrapped-word"
              style={{ "--word": at } as CSSProperties}
            >
              {word}{" "}
            </span>
          ))}
        </span>
      ) : (
        <span>{line.text}</span>
      )}
    </p>
  );
}

function QuizCard({
  quiz,
  answered,
  still,
  onAnswer,
  enter,
}: {
  quiz: WrappedQuiz;
  answered: number | null;
  still: boolean;
  onAnswer: (choice: number) => void;
  enter: () => CSSProperties;
}) {
  const done = answered != null;
  const right = done && quiz.answer != null && answered === quiz.answer;
  const verdict =
    !done || quiz.answer == null ? [] : right ? quiz.right : quiz.wrong;
  const number = done ? quiz.after : quiz.before;
  return (
    <div className={`wrapped-quiz ${done ? "done" : ""}`}>
      {number != null && (
        <div className="wrapped-hero" style={enter()}>
          <strong key={done ? "after" : "before"}>
            {done && quiz.before != null ? (
              <CountUp value={number} from={quiz.before} still={still} />
            ) : (
              number.toLocaleString()
            )}
          </strong>
        </div>
      )}
      <div className="wrapped-choices" role="group" style={enter()}>
        {quiz.choices.map((choice, at) => {
          const state = !done
            ? ""
            : at === quiz.answer
              ? "correct"
              : at === answered
                ? "missed"
                : "other";
          return (
            <button
              key={choice.text}
              className={`wrapped-choice ${state} ${at === answered ? "picked" : ""}`}
              disabled={done}
              onClick={() => onAnswer(at)}
            >
              {choice.image && <img src={choice.image} alt="" />}
              <span>
                <strong>{choice.text}</strong>
                {choice.detail && <small>{choice.detail}</small>}
              </span>
              {state === "correct" && <Check size={22} strokeWidth={3} />}
            </button>
          );
        })}
      </div>
      {done && (
        <div className="wrapped-reveal">
          {verdict.map((line) => (
            <TextLine
              key={line.text}
              line={{ ...line, size: 2 }}
              style={{ "--enter": 0 } as CSSProperties}
            />
          ))}
          {quiz.reveal.map((line, at) => (
            <TextLine
              key={line.text}
              line={line}
              style={{ "--enter": at + 2 } as CSSProperties}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Names to tap, each playing its own songs from where its clip starts. */
function Picks({
  picks,
  playingUri,
  enter,
  onPlay,
  onPlayAt,
}: {
  picks: WrappedPick[];
  playingUri?: string;
  enter: () => CSSProperties;
  onPlay: (uris: string[], offset: number) => void;
  onPlayAt: (uri: string, positionMs: number) => void;
}) {
  const playing = picks.findIndex((pick) =>
    pick.songs.some((song) => song.uri === playingUri),
  );
  const [chosen, setChosen] = useState<number | null>(null);
  const [loading, setLoading] = useState<number | null>(null);
  const turns = useRef(new Map<number, number>());
  const cancel = useRef(() => {});
  const shown = chosen ?? playing;
  // Taps re-render the story above this list, which may change how many
  // entrances come first; fixed delays keep the buttons from fading in again.
  const fresh = [...picks.map(() => enter()), enter()];
  const styles = useRef(fresh);
  // Every tap plays something new: the genre's next song, never the one
  // already playing.
  const choose = (at: number) => {
    const songs = picks[at].songs;
    if (!songs.length) return;
    let turn = turns.current.get(at) ?? 0;
    if (songs[turn % songs.length].uri === playingUri) turn++;
    const song = songs[turn % songs.length];
    turns.current.set(at, turn + 1);
    setChosen(at);
    setLoading(at);
    cancel.current();
    const done = () => setLoading((now) => (now === at ? null : now));
    cancel.current = playClip(
      song,
      (uris, offset) => {
        done();
        onPlay(uris, offset);
      },
      (uri, positionMs) => {
        done();
        onPlayAt(uri, positionMs);
      },
    );
  };
  return (
    <div className="wrapped-picks" role="group">
      {picks.map((pick, at) => (
        <button
          key={pick.label}
          className={`wrapped-pick ${at === shown ? "now" : ""}`}
          aria-pressed={at === shown}
          title={`Play ${pick.label}`}
          style={styles.current[at]}
          onClick={() => choose(at)}
        >
          {loading === at ? (
            <LoaderCircle className="spin" aria-hidden />
          ) : at === shown ? (
            <WrappedBars />
          ) : (
            <Play aria-hidden />
          )}
          <span>{pick.label}</span>
        </button>
      ))}
      <small
        className="wrapped-picks-hint"
        style={styles.current[picks.length]}
      >
        Tap a genre to hear it
      </small>
    </div>
  );
}

/** Lyssna's own volume curve, so the voice sits level with the music. */
const voiceGain = (volume: number) =>
  volume > 0 ? 10 ** (2.5 * (Math.min(volume, 100) / 100 - 1)) : 0;

/** The artist's message: Spotify sends the picture and the voice apart, so
 * the two play side by side with the song paused underneath. */
function ArtistVideo({
  id,
  paused,
  playing,
  volume,
  onState,
  onPause,
  onResume,
}: {
  id: string;
  paused: boolean;
  playing: boolean;
  volume: number;
  onState: (state: { id: string; failed: boolean }) => void;
  onPause?: () => void;
  onResume?: () => void;
}) {
  const [files, setFiles] = useState<{ video: string; audio: string }>();
  const [state, setState] = useState<
    "loading" | "playing" | "blocked" | "finished" | "failed"
  >("loading");
  const picture = useRef<HTMLVideoElement>(null);
  const voice = useRef<HTMLAudioElement>(null);
  const wasPlaying = useRef(playing);
  const calls = useRef({ onPause, onResume, onState });
  calls.current = { onPause, onResume, onState };
  const fail = useCallback(() => {
    voice.current?.pause();
    setState("failed");
    calls.current.onState({ id, failed: true });
  }, [id]);
  useEffect(() => {
    let live = true;
    void artistVideo(id).then((found) => {
      if (!live) return;
      if (found) setFiles(found);
      else fail();
    });
    return () => {
      live = false;
    };
  }, [id, fail]);
  useEffect(() => {
    if (!files) return;
    const resume = wasPlaying.current;
    calls.current.onPause?.();
    return () => {
      if (resume) calls.current.onResume?.();
    };
  }, [files]);
  useEffect(() => {
    if (voice.current) voice.current.volume = voiceGain(volume);
  }, [volume, files]);
  const start = async () => {
    const video = picture.current;
    const audio = voice.current;
    if (!video || !audio) return;
    audio.currentTime = video.currentTime;
    try {
      await Promise.all([video.play(), audio.play()]);
    } catch (reason) {
      // Pausing or leaving mid-start isn't a refusal to play.
      if ((reason as DOMException).name !== "NotAllowedError") return;
      video.pause();
      audio.pause();
      setState("blocked");
    }
  };
  useEffect(() => {
    if (!files) return;
    if (paused) {
      picture.current?.pause();
      voice.current?.pause();
    } else if (!picture.current?.ended) void start();
  }, [paused, files]);
  const sync = () => {
    const video = picture.current;
    const audio = voice.current;
    if (
      video &&
      audio &&
      Math.abs(audio.currentTime - video.currentTime) > 0.12
    )
      audio.currentTime = video.currentTime;
  };
  if (state === "failed" || !files)
    return (
      <div className="wrapped-artist-video">
        <p role="status">
          {state === "failed" ? (
            <span>This artist's video isn't available right now.</span>
          ) : (
            <>
              <LoaderCircle className="spin" size={20} aria-hidden />
              <span>Loading the artist's video…</span>
            </>
          )}
        </p>
      </div>
    );
  return (
    <div className={`wrapped-artist-video ${state}`}>
      <video
        ref={picture}
        src={files.video}
        aria-label="Artist's video message"
        muted
        playsInline
        onPlaying={() => {
          setState("playing");
          onState({ id, failed: false });
          sync();
          if (!paused) void voice.current?.play().catch(() => undefined);
        }}
        onTimeUpdate={sync}
        onSeeked={sync}
        onWaiting={() => voice.current?.pause()}
        onEnded={() => {
          voice.current?.pause();
          setState("finished");
        }}
        onError={fail}
      />
      <audio ref={voice} src={files.audio} />
      {(state === "finished" || state === "blocked") && (
        <button
          className="wrapped-save"
          onClick={() => {
            if (picture.current?.ended) picture.current.currentTime = 0;
            void start();
          }}
        >
          {state === "finished" ? (
            <RotateCcw aria-hidden />
          ) : (
            <Play fill="currentColor" aria-hidden />
          )}
          <span>{state === "finished" ? "Watch again" : "Play video"}</span>
        </button>
      )}
    </div>
  );
}

function SaveButton({
  save,
  saved,
  onAdd,
}: {
  save: NonNullable<WrappedStory["save"]>;
  saved?: boolean;
  onAdd: (id: string) => Promise<unknown>;
}) {
  const [state, setState] = useState<"" | "saving" | "added" | "failed">("");
  const [playlist, setPlaylist] = useState<{
    name: string;
    image?: string;
  } | null>(null);
  const id = save.uri.split(":").pop() ?? "";
  useEffect(() => {
    let live = true;
    rpc<{ name: string; image?: string }>("wrapped_playlist", { id }).then(
      (found) => live && setPlaylist(found),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id]);
  const done = saved || state === "added";
  const saving = state === "saving" && !done;
  return (
    <div className="wrapped-playlist">
      <div className="wrapped-playlist-cover">
        {playlist?.image && (
          <img src={playlist.image} alt="" draggable={false} />
        )}
      </div>
      {playlist?.name && <strong>{playlist.name}</strong>}
      <button
        className={`wrapped-save ${done ? "done" : ""}`}
        disabled={done || saving}
        aria-busy={saving}
        onClick={() => {
          setState("saving");
          onAdd(id).then(
            () => setState("added"),
            () => setState("failed"),
          );
        }}
      >
        {done ? (
          <Check aria-hidden />
        ) : saving ? (
          <LoaderCircle className="spin" aria-hidden />
        ) : (
          <Plus aria-hidden />
        )}
        <span>{done ? save.done : save.label}</span>
      </button>
      {state === "failed" && !done && (
        <small role="alert">
          Spotify couldn't save this playlist. Try again in a moment.
        </small>
      )}
    </div>
  );
}

/** One year at a time, picked by the listener. */
function YearTimeline({
  years,
  shown,
  onShow,
  style,
  onPlay,
  onPlayAt,
}: {
  shown: number;
  onShow: (year: number) => void;
  years: WrappedYear[];
  style: CSSProperties;
  onPlay: (uris: string[], offset: number) => void;
  onPlayAt: (uri: string, positionMs: number) => void;
}) {
  const cancel = useRef(() => {});
  const pick = (at: number) => {
    onShow(at);
    const song = years[at].song;
    cancel.current();
    if (!song) return;
    // Clicking through years would ask Spotify for a key per year.
    const timer = window.setTimeout(() => {
      cancel.current = playClip(song, onPlay, onPlayAt);
    }, SETTLE_MS);
    cancel.current = () => window.clearTimeout(timer);
  };
  const year = years[shown];
  return (
    <div className="wrapped-years" style={style}>
      <div key={year.year} className="wrapped-year">
        <strong>{year.year}</strong>
        {(year.image || year.song) && (
          <div className="wrapped-year-song">
            {year.image && <img src={year.image} alt="" draggable={false} />}
            {year.song && (
              <span>
                <b>{year.song.title}</b>
                <small>{year.song.artists}</small>
              </span>
            )}
          </div>
        )}
        {year.text && <p>{year.text}</p>}
      </div>
      <div className="wrapped-year-picker" role="tablist">
        {years.map((item, at) => (
          <button
            key={item.year}
            role="tab"
            aria-selected={at === shown}
            className={at === shown ? "now" : at < shown ? "seen" : ""}
            onClick={() => pick(at)}
          >
            {item.year}
          </button>
        ))}
      </div>
    </div>
  );
}

type SummaryContext = {
  /** Every name in the Wrapped with its picture. */
  art: Map<string, string>;
  /** The year's top artists in order. */
  artists: string[];
  palette: string[];
  age?: number;
};

function summaryContext(stories: WrappedStory[]): SummaryContext {
  const art = new Map<string, string>();
  for (const story of stories) {
    for (const picture of story.pictures)
      if (picture.alt && !art.has(picture.alt))
        art.set(picture.alt, picture.url);
    for (const song of [story.audio, ...story.songs])
      if (song?.image && !art.has(song.title)) art.set(song.title, song.image);
  }
  const palette = [
    ...new Set(
      stories.flatMap((story) => (story.accent ? [story.accent] : [])),
    ),
  ];
  const age = stories.find((story) => story.quiz?.after != null)?.quiz?.after;
  return { art, artists: rankedArtists(stories), palette, age };
}

/** The summary as portrait cards to save and share. */
function SummaryCards({
  cards,
  background,
  accent,
  summary,
}: {
  cards: WrappedCard[];
  background: string;
  accent: string;
  summary: SummaryContext;
}) {
  const others = summary.palette.filter((colour) => colour !== accent);
  return (
    <div className="wrapped-cards">
      {cards.map((card, at) => {
        const named = card.sections.flatMap((section) => {
          const url =
            section.values[0] && summary.art.get(section.values[0].text);
          return section.values.length <= 2 && url ? [url] : [];
        });
        const filled = {
          ...card,
          sections: card.sections.map((section) =>
            !section.values.length && /age/i.test(section.label) && summary.age
              ? {
                  ...section,
                  values: [{ text: String(summary.age), big: true }],
                }
              : section,
          ),
        };
        const collage = named.length >= 2;
        return (
          <SummaryCard
            key={card.title}
            card={filled}
            seed={at}
            cardStyle={{
              background,
              accent: at === 0 ? accent : (others[at - 1] ?? accent),
              palette: summary.palette,
              art: collage ? named : card.image ? [card.image] : [],
              shape: collage ? "collage" : at === 0 ? "square" : "circle",
            }}
            style={{ "--enter": at } as CSSProperties}
          />
        );
      })}
    </div>
  );
}

function SummaryCard({
  card,
  seed,
  cardStyle,
  style,
}: {
  card: WrappedCard;
  seed: number;
  cardStyle: CardStyle;
  style: CSSProperties;
}) {
  const [png, setPng] = useState("");
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState("");
  const key = JSON.stringify([card, cardStyle]);
  useEffect(() => {
    let live = true;
    setFinished(false);
    setFailed(false);
    drawCard(card, cardStyle, seed, (drawn, whole) => {
      if (!live) return;
      setPng(drawn);
      setFinished(whole);
    }).catch((reason) => {
      console.error("Wrapped card didn't draw:", reason);
      if (live) setFailed(true);
    });
    return () => {
      live = false;
    };
    // The card is redrawn only when what it shows changes.
  }, [key, seed, attempt]);
  const save = () => {
    setSaved("Saving…");
    rpc<string>("save_wrapped_card", { name: card.title, png }).then(
      () => setSaved("Saved to Downloads"),
      () => setSaved("Couldn't save"),
    );
  };
  return (
    <figure className="wrapped-card" style={style}>
      {failed ? (
        <span className="wrapped-card-wait" role="status">
          Couldn't draw this card.
        </span>
      ) : png ? (
        <img src={png} alt={card.title} draggable={false} />
      ) : (
        <span className="wrapped-card-wait">
          <LoaderCircle className="spin" size={28} aria-label="Drawing" />
        </span>
      )}
      <figcaption>
        {failed ? (
          <button onClick={() => setAttempt((value) => value + 1)}>
            <RotateCcw size={16} />
            <span>Try again</span>
          </button>
        ) : (
          <button disabled={!finished} onClick={save}>
            <Download size={16} />
            <span>{saved || "Share"}</span>
          </button>
        )}
      </figcaption>
    </figure>
  );
}

/** The story's own sound, in place of whatever Lyssna was playing. */
function StorySound({
  url,
  on,
  playing,
  volume,
  onPause,
  onResume,
}: {
  url: string;
  on: boolean;
  playing: boolean;
  volume: number;
  onPause?: () => void;
  onResume: () => void;
}) {
  const [src, setSrc] = useState("");
  const player = useRef<HTMLAudioElement>(null);
  const interrupted = useRef(false);
  const calls = useRef({ playing, onPause, onResume });
  calls.current = { playing, onPause, onResume };
  useEffect(() => {
    let live = true;
    void storySound(url).then((found) => live && found && setSrc(found));
    return () => {
      live = false;
    };
  }, [url]);
  useEffect(() => {
    if (player.current) player.current.volume = voiceGain(volume);
  }, [volume, src]);
  useEffect(() => {
    const audio = player.current;
    if (!src || !on || !audio) return;
    if (calls.current.playing) {
      interrupted.current = true;
      calls.current.onPause?.();
    }
    void audio.play().catch(() => undefined);
    return () => audio.pause();
  }, [src, on]);
  useEffect(
    () => () => {
      if (interrupted.current) calls.current.onResume();
    },
    [],
  );
  return src ? <audio ref={player} src={src} loop /> : null;
}

/** The minutes climb in steps, resting at each milestone under its cheer. */
function Milestones({
  value,
  tiers,
  running,
  onDone,
}: {
  value: number;
  tiers: WrappedLine[];
  running: boolean;
  onDone: () => void;
}) {
  const [shown, setShown] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!running) return;
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      start ||= now + LEAD_MS;
      const at = milestoneCount(value, Math.max(0, now - start));
      setShown(at.shown);
      if (at.done) done.current();
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, running]);
  const count = running ? shown : value;
  const at = Math.min(milestonesPassed(count), tiers.length - 1);
  const tier = tiers[at];
  return (
    <>
      <strong>{count.toLocaleString()}</strong>
      <span
        key={at}
        className="wrapped-tier"
        style={
          { "--tier": tier.colour ?? "var(--wrapped-accent)" } as CSSProperties
        }
      >
        {tier.text}
      </span>
    </>
  );
}

/** Spotify counts its big numbers up; so does this. */
function CountUp({
  value,
  from = 0,
  delay = 0,
  still,
}: {
  still: boolean;
  value: number;
  from?: number;
  delay?: number;
}) {
  const [shown, setShown] = useState(from);
  useEffect(() => {
    if (still) return setShown(value);
    let frame = 0;
    let start = 0;
    const tick = (now: number) => {
      start ||= now + delay;
      const progress = Math.min(Math.max((now - start) / 1400, 0), 1);
      setShown(
        Math.round(from + (value - from) * (1 - Math.pow(1 - progress, 3))),
      );
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, from, delay, still]);
  return <>{shown.toLocaleString()}</>;
}
