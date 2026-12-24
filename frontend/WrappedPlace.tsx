import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { Mouse, Music2 } from "lucide-react";
import {
  sceneVideo,
  type WrappedScene,
  type WrappedSong,
  type WrappedStory,
} from "./wrapped";

/** How far the camera turns, as a share of the view. */
const PAN = 0.24;
const SPOTS = [
  { x: 0.28, y: 0.54 },
  { x: 0.72, y: 0.67 },
];
const KEYS: Record<string, [number, number]> = {
  ArrowLeft: [0.2, 0],
  ArrowRight: [-0.2, 0],
  ArrowUp: [0, 0.2],
  ArrowDown: [0, -0.2],
};
const DRAG = 5;
const clamp = (value: number) => Math.max(-1, Math.min(1, value));

const fade = (side: string, gradient?: { colour: string; alpha: number }) =>
  gradient
    ? `linear-gradient(${side}, color-mix(in srgb, ${gradient.colour} ${Math.round(gradient.alpha * 100)}%, transparent), transparent 45%)`
    : undefined;

/** The listener's place, looked around by dragging, scrolling or arrow keys.
 * Bringing one of its songs to the middle plays it. */
export function WrappedPlace({
  story,
  scene,
  playingUri,
  still,
  gain,
  quiet,
  paused,
  onPlay,
  onNext,
  playing,
  onPause,
  onResume,
}: {
  story: WrappedStory;
  scene: WrappedScene;
  playingUri?: string;
  still: boolean;
  /** How loud the place itself is, 0 to 1. */
  gain: number;
  /** A song or the music switch has silenced the place. */
  quiet: boolean;
  paused: boolean;
  onPlay: (song: WrappedSong) => void;
  onNext: () => void;
  playing: boolean;
  onPause?: () => void;
  onResume: () => void;
}) {
  const view = useRef<HTMLElement>(null);
  const spots = useRef<(HTMLButtonElement | null)[]>([]);
  const look = useRef({ x: 0, y: 0 });
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    from: { x: number; y: number };
    moving: boolean;
  }>(undefined);
  const middle = useRef(-1);
  const [explored, setExplored] = useState(false);
  const [files, setFiles] = useState<{ video: string; audio: string }>();
  const [shown, setShown] = useState(false);
  const picture = useRef<HTMLVideoElement>(null);
  const sound = useRef<HTMLAudioElement>(null);
  const songs = (scene.tracks ?? []).slice(0, SPOTS.length);

  const turn = (x: number, y: number) => {
    look.current = { x: clamp(x), y: clamp(y) };
    const style = view.current?.style;
    style?.setProperty("--look-x", String(look.current.x));
    style?.setProperty("--look-y", String(look.current.y));
    let nearest = -1;
    let closest = Infinity;
    songs.forEach((_, at) => {
      const away = Math.hypot(
        (SPOTS[at].x + look.current.x * PAN - 0.5) / 0.14,
        (SPOTS[at].y + look.current.y * PAN - 0.5) / 0.18,
      );
      // A song already in the middle takes a little more to leave it.
      const near = away <= (middle.current === at ? 1.12 : 0.9);
      spots.current[at]?.style.setProperty(
        "--near",
        String(near ? 1 : Math.max(0.62, 0.95 - away * 0.15)),
      );
      if (near && away < closest) {
        nearest = at;
        closest = away;
      }
    });
    if (nearest === middle.current) return;
    middle.current = nearest;
    if (nearest >= 0) onPlay(songs[nearest]);
  };
  const turned = useRef(turn);
  turned.current = turn;
  useLayoutEffect(() => {
    turned.current(0, 0);
    const surface = view.current;
    if (!surface) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      turned.current(
        look.current.x - event.deltaX / (surface.clientWidth * 0.35),
        look.current.y - event.deltaY / (surface.clientHeight * 0.35),
      );
      setExplored(true);
    };
    surface.addEventListener("wheel", wheel, { passive: false });
    return () => surface.removeEventListener("wheel", wheel);
  }, []);

  useEffect(() => {
    let live = true;
    void sceneVideo(scene).then((found) => live && found && setFiles(found));
    return () => {
      live = false;
    };
  }, [scene]);
  useEffect(() => {
    for (const player of [picture.current, sound.current])
      if (player) player.volume = gain;
  }, [gain, files]);
  const heard = !!files && !quiet && !still;
  // The place takes over from the player, and hands back unless one of its
  // songs was chosen.
  const interrupted = useRef(false);
  const calls = useRef({ playing, quiet, onPause, onResume });
  calls.current = { playing, quiet, onPause, onResume };
  useEffect(() => {
    if (!heard || !calls.current.playing) return;
    interrupted.current = true;
    calls.current.onPause?.();
  }, [heard]);
  useEffect(
    () => () => {
      if (interrupted.current && !calls.current.quiet) calls.current.onResume();
    },
    [],
  );
  useEffect(() => {
    if (!files) return;
    if (paused || still) picture.current?.pause();
    else void picture.current?.play().catch(() => undefined);
    if (paused || !heard) sound.current?.pause();
    else void sound.current?.play().catch(() => undefined);
  }, [files, paused, still, heard]);

  const heading = story.lines.findIndex((line) =>
    /^your listening place$/i.test(line.text),
  );
  const title = story.lines[heading + 1]?.text || story.label;
  const about = story.lines[heading + 2]?.text;

  const release = (event: PointerEvent<HTMLElement>, finished: boolean) => {
    const held = drag.current;
    if (held?.id !== event.pointerId) return;
    drag.current = undefined;
    delete event.currentTarget.dataset.dragging;
    if (finished && !held.moving) onNext();
  };

  return (
    <article
      ref={view}
      className="wrapped-place"
      tabIndex={0}
      aria-label={`${title}. Arrow keys look around.`}
      onKeyDown={(event) => {
        const by = KEYS[event.key];
        if (!by || event.target !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        event.nativeEvent.stopImmediatePropagation();
        turn(look.current.x + by[0], look.current.y + by[1]);
        setExplored(true);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || (event.target as Element).closest("button"))
          return;
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          from: look.current,
          moving: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const held = drag.current;
        if (held?.id !== event.pointerId) return;
        const x = event.clientX - held.x;
        const y = event.clientY - held.y;
        if (!held.moving && Math.hypot(x, y) < DRAG) return;
        held.moving = true;
        event.currentTarget.dataset.dragging = "";
        const { clientWidth, clientHeight } = event.currentTarget;
        turn(
          held.from.x + x / (clientWidth * 0.32),
          held.from.y + y / (clientHeight * 0.32),
        );
        setExplored(true);
      }}
      onPointerUp={(event) => release(event, true)}
      onPointerCancel={(event) => release(event, false)}
    >
      <div className="wrapped-land" aria-hidden>
        {scene.video?.thumbnail && (
          <img src={scene.video.thumbnail} alt="" draggable={false} />
        )}
        {files && (
          <video
            ref={picture}
            className={shown ? "shown" : ""}
            src={files.video}
            muted={!!files.audio || !heard}
            loop
            playsInline
            onPlaying={() => setShown(true)}
          />
        )}
      </div>
      {files?.audio && <audio ref={sound} src={files.audio} loop />}
      <div
        className="wrapped-land-shade"
        aria-hidden
        style={{
          backgroundImage: [
            fade("to bottom", scene.top_gradient) ??
              "linear-gradient(#0009, #0000 45%)",
            fade("to top", scene.bottom_gradient) ??
              "linear-gradient(to top, #0009, #0000 45%)",
          ].join(", "),
        }}
      />
      <div className="wrapped-place-words">
        <span>Your listening place</span>
        <h1>{title}</h1>
        {about && <p>{about}</p>}
      </div>
      <div className="wrapped-spots">
        {songs.map((song, at) => (
          <button
            key={`${song.uri}:${at}`}
            ref={(node) => {
              spots.current[at] = node;
            }}
            style={
              {
                left: `${SPOTS[at].x * 100}%`,
                top: `${SPOTS[at].y * 100}%`,
              } as CSSProperties
            }
            className={song.uri === playingUri ? "playing" : ""}
            aria-label={`Play ${song.title} by ${song.artists}`}
            onClick={() => {
              middle.current = -1;
              turn((0.5 - SPOTS[at].x) / PAN, (0.5 - SPOTS[at].y) / PAN);
              setExplored(true);
            }}
          >
            {song.image ? (
              <img src={song.image} alt="" draggable={false} />
            ) : (
              <Music2 size={20} aria-hidden />
            )}
            <span>
              <strong>{song.title}</strong>
              <small>{song.artists}</small>
            </span>
          </button>
        ))}
      </div>
      {!explored && (
        <span className="wrapped-explore" aria-hidden>
          <Mouse size={15} />
          <span>Drag to look around</span>
        </span>
      )}
    </article>
  );
}
