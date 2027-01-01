import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useLyricSizeStyle } from "./lyric-size";
import "./styles.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Heart, X } from "lucide-react";
import { rpc } from "./bridge";
import { useAppFonts } from "./custom-fonts";
import { lyricOffset } from "./lyric-offset";
import { sendPlayer, useDesktopState } from "./desktop-state";
import {
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  RepeatIcon,
  ShuffleIcon,
} from "./player-icons";
import { Ambience, useBackgroundBrightness } from "./ambience";
import { useMotionCover } from "./motion-cover";
import {
  DJPresentation,
  LyricsDisplay,
  NO_LYRICS,
  useLyricClock,
  usePosition,
  lyricSeek,
} from "./components";
import { displayLyrics, syllableMode } from "./word-sync";
import { romanizeFor, useRomanization } from "./romanization";
import { useTimingAnalysis } from "./song-analysis";
import { rainbowMode } from "./rainbow-text";
import { useTranslations } from "./translations";
import { useLyricGuides } from "./lyric-guides";
import { filterWords } from "./word-filter";
import { emptyState, formatTime } from "./state";
import type { PlayerRequest } from "./types";

/** The window label the desktop side gives the lyrics popout. */
export const POPOUT_VIEW = "lyrics-popout";

/** Spicy Lyrics' popup lyrics: the song's lyrics alone in a frameless
 *  window, over its ambience, with the title in a corner and a seek bar
 *  below; the close button and playback controls show while the pointer
 *  moves. It follows the same desktop events as the main window. */
export function LyricsPopout() {
  const [state, dispatch] = useDesktopState();
  const fonts = useAppFonts(state.settings);
  useBackgroundBrightness(state.settings.lyrics_background_brightness);
  // Controls wake on pointer movement and fade a moment after it stops.
  const [awake, setAwake] = useState(false);
  const sleep = useRef<ReturnType<typeof setTimeout>>(undefined),
    // Held awake while the pointer rests on the controls.
    holding = useRef(false);
  const wake = () => {
    setAwake(true);
    clearTimeout(sleep.current);
    sleep.current = setTimeout(() => {
      if (!holding.current) setAwake(false);
    }, 2000);
  };
  useEffect(() => () => clearTimeout(sleep.current), []);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void getCurrentWindow().close();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  const track = state.playback.item;
  useEffect(() => {
    document.title = track ? `${track.name} · Lyrics` : "Lyssna Lyrics";
  }, [track?.name]);
  // Re-render when romanized lyrics finish converting.
  useRomanization();
  useLyricGuides(state.settings);
  const analysis = useTimingAnalysis(state.lyrics, track, state.settings);
  const shown =
    state.lyrics &&
    filterWords(
      displayLyrics(
        state.lyrics,
        !!state.settings.experimental_word_sync,
        romanizeFor(state.settings),
        track?.duration_ms,
        syllableMode(state.settings),
        analysis,
      ),
      state.settings.lyrics_word_filter,
    );
  const lyrics = useTranslations(shown, state.lyrics, state.settings);
  const play = (request: PlayerRequest) => sendPlayer(state, request, dispatch);
  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => dispatch({ type: "toast_clear" }), 6000);
    return () => clearTimeout(timer);
  }, [state.toast, dispatch]);
  const lyricSizeStyle = useLyricSizeStyle(state.settings.lyric_size);
  const motion = useMotionCover(
    track,
    state.settings.animated_covers !== false && !state.settings.reduce_motion,
  );
  const year = track?.album.release_date?.slice(0, 4);
  const saved = !!(track && state.saved[track.uri]);
  const repeat = state.playback.repeat_state || "off";
  const toggleSaved = () => {
    if (!track) return;
    dispatch({ type: "saved", uri: track.uri, saved: !saved });
    void rpc("save_item", { uri: track.uri, saved: !saved }).catch(() =>
      dispatch({ type: "saved", uri: track.uri, saved }),
    );
  };
  return (
    <div
      className="lyrics-popout"
      data-rainbow-lyrics={rainbowMode(
        state.settings.lyrics_rainbow,
        state.settings.reduce_motion,
      )}
      data-awake={awake || undefined}
      data-tauri-drag-region
      onPointerMove={wake}
      onPointerDown={wake}
      onPointerLeave={() => {
        clearTimeout(sleep.current);
        setAwake(false);
      }}
      style={
        {
          ...fonts,
          ...lyricSizeStyle,
        } as CSSProperties
      }
    >
      <Ambience
        track={track}
        motion={motion}
        animate={state.playback.is_playing}
        reduceMotion={state.settings.reduce_motion}
      />
      <button
        className="icon-button lyrics-popout-close"
        aria-label="Close lyrics popout"
        title="Close"
        onClick={() => void getCurrentWindow().close()}
      >
        <X size={18} />
      </button>
      {!state.narrating && (
        <header className="lyrics-popout-title" data-tauri-drag-region>
          <strong>
            <bdi>{track?.name ?? "Nothing playing"}</bdi>
          </strong>
          {track && (
            <span>
              {year && `${year} · `}
              {track.artists.map((artist) => artist.name).join(", ")}
            </span>
          )}
        </header>
      )}
      <main className="lyrics-popout-lyrics" data-tauri-drag-region>
        {state.narrating ? (
          <DJPresentation playing={state.playback.is_playing} />
        ) : lyrics && !lyrics.instrumental ? (
          <PopoutLyrics
            state={state}
            lyrics={lyrics}
            onSeek={(ms) =>
              play({ command: "seek", positionMs: lyricSeek(state, ms) })
            }
          />
        ) : (
          <p className="lyrics-popout-message">
            {lyrics?.instrumental
              ? "Instrumental"
              : state.lyric_error
                ? state.lyric_error === NO_LYRICS
                  ? "No lyrics yet"
                  : "Lyrics unavailable"
                : track
                  ? "Finding lyrics…"
                  : ""}
          </p>
        )}
      </main>
      {!state.narrating && (
        <PopoutSeek
          state={state}
          onSeek={(ms) => play({ command: "seek", positionMs: ms })}
        />
      )}
      <div
        className="lyrics-popout-controls"
        onPointerEnter={() => (holding.current = true)}
        onPointerLeave={() => (holding.current = false)}
      >
        <button
          className={`icon-button lyrics-popout-like ${saved ? "is-saved" : ""}`}
          title={saved ? "Remove from Liked Songs" : "Save to Liked Songs"}
          disabled={!track}
          onClick={toggleSaved}
        >
          <Heart size={24} fill={saved ? "currentColor" : "none"} />
        </button>
        <div className="lyrics-popout-transport">
          <button
            className={`icon-button ${state.playback.shuffle_state ? "active" : ""}`}
            title="Shuffle"
            onClick={() =>
              play({
                command: "shuffle",
                enabled: !state.playback.shuffle_state,
              })
            }
          >
            <ShuffleIcon size={20} />
          </button>
          <button
            className="icon-button"
            title="Previous song"
            onClick={() => play({ command: "previous" })}
          >
            <PreviousIcon size={22} />
          </button>
          <button
            className="icon-button lyrics-popout-play"
            aria-label={state.playback.is_playing ? "Pause" : "Play"}
            onClick={() =>
              play({ command: state.playback.is_playing ? "pause" : "play" })
            }
          >
            {state.playback.is_playing ? (
              <PauseIcon size={26} />
            ) : (
              <PlayIcon size={26} />
            )}
          </button>
          <button
            className="icon-button"
            title="Next song"
            onClick={() => play({ command: "next" })}
          >
            <NextIcon size={22} />
          </button>
          <button
            className={`icon-button ${repeat !== "off" ? "active" : ""}`}
            title="Repeat"
            onClick={() =>
              play({
                command: "repeat",
                repeat:
                  repeat === "off"
                    ? "context"
                    : repeat === "context"
                      ? "track"
                      : "off",
              })
            }
          >
            <RepeatIcon size={20} one={repeat === "track"} />
          </button>
        </div>
      </div>
      {state.toast?.error && (
        <div className="toast error" role="status">
          <span>{state.toast.message}</span>
          <button
            className="icon-button"
            aria-label="Dismiss notification"
            onClick={() => dispatch({ type: "toast_clear" })}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

type PopoutState = Parameters<typeof usePosition>[0] & {
  settings: typeof emptyState.settings;
  playback: typeof emptyState.playback;
};

/** The lyrics, following song time every frame on their own. */
function PopoutLyrics({
  state,
  lyrics,
  onSeek,
}: {
  state: PopoutState;
  lyrics: NonNullable<typeof emptyState.lyrics>;
  onSeek: (ms: number) => void;
}) {
  const { time: current, readTime } = useLyricClock(state, lyrics);
  return (
    <LyricsDisplay
      pinSections
      lyrics={lyrics}
      writers={state.playback.item?.songwriters}
      positionMs={current}
      readTime={readTime}
      playing={state.playback.is_playing}
      settings={state.settings}
      songStartMs={lyricOffset(state.settings, state.playback.item?.uri)}
      onSeek={onSeek}
    />
  );
}

/** Song time and a seek bar; a drag previews, release seeks. */
function PopoutSeek({
  state,
  onSeek,
}: {
  state: PopoutState;
  onSeek: (ms: number) => void;
}) {
  const duration = state.playback.item?.duration_ms || 0;
  const current = usePosition(
    state,
    Math.min(250, Math.max(50, duration / 1500)),
  );
  const [seeking, setSeeking] = useState<number | null>(null);
  const shown = seeking ?? current;
  const uri = useRef(state.playback.item?.uri);
  if (uri.current !== state.playback.item?.uri) {
    uri.current = state.playback.item?.uri;
    if (seeking !== null) setSeeking(null);
  }
  const commit = () => {
    if (seeking === null) return;
    onSeek(seeking);
    setSeeking(null);
  };
  return (
    <footer className="lyrics-popout-seek">
      <input
        aria-label="Seek position"
        type="range"
        min="0"
        max={duration || 1}
        value={Math.min(shown, duration || 1)}
        disabled={!duration}
        style={
          {
            "--range": `${(shown / Math.max(1, duration)) * 100}%`,
          } as CSSProperties
        }
        onChange={(event) => {
          // Chromium's change on mouseup carries song time, not the click.
          if (event.nativeEvent.type !== "change")
            setSeeking(Number(event.target.value));
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span>
        <time>{formatTime(shown)}</time>
        <time>{formatTime(duration)}</time>
      </span>
    </footer>
  );
}
