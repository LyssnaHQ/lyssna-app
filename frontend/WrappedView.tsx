import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, Play, X } from "lucide-react";
import {
  lineKind,
  loadWrapped,
  storyHero,
  type Wrapped,
  type WrappedStory,
} from "./wrapped";
import "./WrappedView.css";

const SONGS_SHOWN = 5;
const PICTURES_SHOWN = 5;

export function WrappedView({
  account,
  playingUri,
  onPlay,
  onClose,
}: {
  account: string;
  playingUri?: string;
  onPlay: (uris: string[], offset: number) => void;
  onClose: () => void;
}) {
  const [wrapped, setWrapped] = useState<Wrapped | null>(null);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);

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

  const count = wrapped?.stories.length ?? 0;
  const step = useCallback(
    (by: number) =>
      setIndex((current) => Math.min(Math.max(current + by, 0), count - 1)),
    [count],
  );

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === "ArrowRight") step(1);
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "Escape") onClose();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [step, onClose]);

  const story = wrapped?.stories[index];
  return (
    <section className="wrapped-view" aria-label="Your Wrapped">
      <button
        className="wrapped-close"
        aria-label="Close Wrapped"
        title="Close Wrapped"
        onClick={onClose}
      >
        <X size={20} />
      </button>
      {!wrapped ? (
        <div className="wrapped-status" role="status">
          {error ? (
            <p>Couldn't load your Wrapped. {error}</p>
          ) : (
            <LoaderCircle className="spin" size={28} aria-label="Loading" />
          )}
        </div>
      ) : !story ? (
        <div className="wrapped-status" role="status">
          <p>Spotify hasn't made a Wrapped for you yet.</p>
        </div>
      ) : (
        <>
          <div className="wrapped-progress" aria-hidden>
            {wrapped.stories.map((item, at) => (
              <span key={item.id} className={at <= index ? "seen" : ""} />
            ))}
          </div>
          <button
            className="wrapped-step wrapped-back"
            aria-label="Previous story"
            disabled={index === 0}
            onClick={() => step(-1)}
          >
            <ChevronLeft size={28} />
          </button>
          <StoryCard
            key={story.id}
            story={story}
            playingUri={playingUri}
            onPlay={onPlay}
          />
          <button
            className="wrapped-step wrapped-next"
            aria-label="Next story"
            disabled={index === count - 1}
            onClick={() => step(1)}
          >
            <ChevronRight size={28} />
          </button>
          <p className="wrapped-count">
            {index + 1} / {count}
          </p>
        </>
      )}
    </section>
  );
}

function StoryCard({
  story,
  playingUri,
  onPlay,
}: {
  story: WrappedStory;
  playingUri?: string;
  onPlay: (uris: string[], offset: number) => void;
}) {
  const hero = storyHero(story);
  const uris = story.songs.map((song) => song.uri);
  return (
    <article
      className="wrapped-card"
      aria-label={story.label || undefined}
      style={
        {
          "--wrapped-bg": story.background ?? "#1f1f1f",
          "--wrapped-accent": story.accent ?? "#cded74",
        } as CSSProperties
      }
    >
      <div className="wrapped-card-body">
        {hero && (
          <p className="wrapped-hero">
            <strong>{hero.value}</strong>
            {hero.label && <span>{hero.label}</span>}
          </p>
        )}
        {story.lines.map((line) => (
          <p key={line.text} className={`wrapped-line ${lineKind(line.size)}`}>
            {line.text}
          </p>
        ))}
        {story.summary && !story.lines.some((line) => line.text === story.summary) && (
          <p className="wrapped-summary">{story.summary}</p>
        )}
        {story.pictures.length > 0 && (
          <div className="wrapped-pictures">
            {story.pictures.slice(0, PICTURES_SHOWN).map((picture) => (
              <figure key={picture.url}>
                <img src={picture.url} alt={picture.alt ?? ""} draggable={false} />
                {picture.alt && <figcaption>{picture.alt}</figcaption>}
              </figure>
            ))}
          </div>
        )}
        {story.songs.length > 0 && (
          <ol className="wrapped-songs">
            {story.songs.slice(0, SONGS_SHOWN).map((song, at) => (
              <li key={song.uri}>
                <button
                  className={song.uri === playingUri ? "playing" : ""}
                  aria-label={`Play ${song.title} by ${song.artists}`}
                  onClick={() => onPlay(uris, at)}
                >
                  {song.image ? (
                    <img src={song.image} alt="" draggable={false} />
                  ) : (
                    <span className="wrapped-song-art" />
                  )}
                  <span className="wrapped-song-text">
                    <strong>{song.title}</strong>
                    <span>{song.artists}</span>
                  </span>
                  <Play size={16} fill="currentColor" />
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </article>
  );
}
