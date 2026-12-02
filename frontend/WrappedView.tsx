import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { Download, LoaderCircle, Pause, Play, X } from "lucide-react";
import {
  exportWrapped,
  lineKind,
  loadWrapped,
  storyDuration,
  storyHero,
  storySong,
  storyLayout,
  clipStart,
  type Wrapped,
  type WrappedStory,
} from "./wrapped";
import "./WrappedView.css";

const HOLD_MS = 220;

export function WrappedView({
  account,
  playingUri,
  onPlay,
  onPlayAt,
  onClose,
}: {
  account: string;
  playingUri?: string;
  onPlay: (uris: string[], offset: number) => void;
  onPlayAt: (uri: string, positionMs: number) => void;
  onClose: () => void;
}) {
  const [wrapped, setWrapped] = useState<Wrapped | null>(null);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const held = useRef<{ timer: number; holding: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    loadWrapped(account).then(
      (result) => live && setWrapped(result),
      (reason) => live && setError(String(reason)),
    );
    return () => {
      live = false;
    };
  }, [account]);

  const stories = wrapped?.stories ?? [];
  const count = stories.length;
  const step = useCallback(
    (by: number) => {
      setPaused(false);
      setIndex((current) => {
        const next = current + by;
        if (next >= count) {
          onClose();
          return current;
        }
        return Math.max(next, 0);
      });
    },
    [count, onClose],
  );

  // Each section plays its song in Lyssna, as Spotify's own Wrapped does;
  // sections sharing a song carry on without restarting it.
  const story = stories[index];
  const song = story ? storySong(story) : undefined;
  const lastSong = useRef("");
  const playingRef = useRef(playingUri);
  playingRef.current = playingUri;
  const players = useRef({ onPlay, onPlayAt });
  players.current = { onPlay, onPlayAt };
  useEffect(() => {
    if (!song || song.uri === lastSong.current) return;
    if (song.uri === playingRef.current) {
      lastSong.current = song.uri;
      return;
    }
    let live = true;
    clipStart(song).then((start) => {
      if (!live) return;
      lastSong.current = song.uri;
      if (start == null) players.current.onPlay([song.uri], 0);
      else players.current.onPlayAt(song.uri, start);
    });
    return () => {
      live = false;
    };
  }, [song]);
  useEffect(() => {
    for (const ahead of stories.slice(index + 1, index + 4)) {
      const next = storySong(ahead);
      if (next) void clipStart(next);
    }
  }, [stories, index]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === "ArrowRight") step(1);
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === " ") setPaused((value) => !value);
      else if (event.key === "Escape") onClose();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [step, onClose]);

  // Tap the left third to go back, elsewhere to go on; hold to pause.
  const press = (event: PointerEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const timer = window.setTimeout(() => {
      if (held.current) held.current.holding = true;
      setPaused(true);
    }, HOLD_MS);
    held.current = { timer, holding: false };
  };
  const release = (event: PointerEvent) => {
    const hold = held.current;
    held.current = null;
    if (!hold) return;
    window.clearTimeout(hold.timer);
    if (hold.holding) {
      setPaused(false);
      return;
    }
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    step(event.clientX - box.left < box.width / 3 ? -1 : 1);
  };

  return (
    <section
      className="wrapped-view"
      aria-label="Your Wrapped"
      style={
        {
          "--wrapped-bg": story?.background ?? "#121212",
          "--wrapped-accent": story?.accent ?? "#cded74",
          "--wrapped-grain": story?.texture ? `url("${story.texture}")` : "none",
        } as CSSProperties
      }
      onPointerDown={press}
      onPointerUp={release}
      onPointerCancel={() => {
        if (held.current) window.clearTimeout(held.current.timer);
        held.current = null;
        setPaused(false);
      }}
    >
      <div className="wrapped-backdrop" aria-hidden>
        <span className="wrapped-blob one" />
        <span className="wrapped-blob two" />
        <span className="wrapped-ring" />
      </div>
      <header className="wrapped-top">
        <div className="wrapped-progress" aria-hidden>
          {stories.map((item, at) => (
            <span
              key={item.id}
              className={at < index ? "seen" : at === index ? "now" : ""}
            >
              {at === index && (
                <i
                  key={item.id}
                  style={{
                    animationDuration: `${storyDuration(item)}ms`,
                    animationPlayState: paused ? "paused" : "running",
                  }}
                  onAnimationEnd={() => step(1)}
                />
              )}
            </span>
          ))}
        </div>
        <div className="wrapped-controls">
          {wrapped && count > 0 && (
            <button className="wrapped-export" title="Export Wrapped for Spotify" onClick={() => exportWrapped(wrapped)}>
              <Download size={16} />
              Export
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
          {error ? (
            <p>Couldn't load your Wrapped. {error}</p>
          ) : (
            <LoaderCircle className="spin" size={32} aria-label="Loading" />
          )}
        </div>
      ) : !story ? (
        <div className="wrapped-status" role="status">
          <p>Spotify hasn't made a Wrapped for you yet.</p>
        </div>
      ) : (
        <StoryContent
          key={story.id}
          story={story}
          playingUri={playingUri}
          onPlay={onPlay}
        />
      )}
      {song && (
        <div className="wrapped-now" aria-live="polite">
          {song.image && <img src={song.image} alt="" draggable={false} />}
          <span>
            <strong>{song.title}</strong>
            <small>{song.artists}</small>
          </span>
        </div>
      )}
    </section>
  );
}

function StoryContent({
  story,
  playingUri,
  onPlay,
}: {
  story: WrappedStory;
  playingUri?: string;
  onPlay: (uris: string[], offset: number) => void;
}) {
  const hero = storyHero(story);
  const { lines, pictures, songs, dense } = storyLayout(story);
  const uris = songs.map((song) => song.uri);
  const media = pictures.length > 0 || songs.length > 0;
  let order = 0;
  const enter = () => ({ "--enter": order++ }) as CSSProperties;
  return (
    <article
      className={`wrapped-story ${media ? "with-media" : ""} ${dense ? "dense" : ""} ${!media && lines.length > 14 ? "long" : ""}`}
      aria-label={story.label || undefined}
    >
      <div className="wrapped-words">
        {hero && (
          <p className="wrapped-hero" style={enter()}>
            <CountUp value={hero.value} />
            {hero.label && <span>{hero.label}</span>}
          </p>
        )}
        {lines.map((line) => (
          <p
            key={line.text}
            className={`wrapped-line ${lineKind(line.size)} ${line.boxed ? "boxed" : ""}`}
            style={{
              ...enter(),
              ...(line.boxed ? { "--wrapped-box": line.boxed } : {}),
            }}
          >
            <span>{line.text}</span>
          </p>
        ))}
      </div>
      {media && (
        <div className="wrapped-media">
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
      )}
    </article>
  );
}

/** Spotify counts its big numbers up; so does this. */
function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min((now - start) / 1400, 1);
      setShown(Math.round(value * (1 - Math.pow(1 - progress, 3))));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <strong>{shown.toLocaleString()}</strong>;
}
