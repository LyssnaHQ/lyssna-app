import { useEffect, useRef, useState, type RefObject } from "react";
import { IS_MAC } from "./platform";
import { frameDue } from "./frame-cap";
import { YouTubeVideo, youtubeEmbedId } from "./youtube-embed";

const AMBIENT_WIDTH = 80;
// Canvases run at 24 to 30 fps, so redrawing the backdrop faster buys nothing.
const AMBIENT_INTERVAL_MS = 1000 / 30;
// Same grade as the lyrics ambience, so lyric contrast is unchanged.
const AMBIENT_FILTER = "blur(5px) saturate(2.5) brightness(0.65)";

type LyricsCanvasProps = {
  url: string;
  poster?: string;
  playing: boolean;
  syncTimeMs?: number;
  backdrop: RefObject<HTMLCanvasElement | null>;
  onActive?: (active: boolean) => void;
};

export function LyricsCanvas(props: LyricsCanvasProps) {
  const embed = youtubeEmbedId(props.url);
  return embed ? (
    <LyricsEmbed id={embed} {...props} />
  ) : (
    <LyricsCanvasVideo {...props} />
  );
}

function LyricsEmbed({
  id,
  poster,
  playing,
  syncTimeMs,
  backdrop,
  onActive,
}: LyricsCanvasProps & { id: string }) {
  const cover = useRef<HTMLDivElement>(null);
  // Beside lyrics the video fills the Canvas column like a Spotify Canvas;
  // without lyrics the whole frame shows.
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    // A cross-origin frame can't be sampled, so the blurred backdrop stays off.
    const canvas = backdrop.current;
    if (canvas) canvas.style.display = "none";
    const element = cover.current;
    const root = element?.closest<HTMLElement>(".lyrics-page");
    if (!element || !root) return;
    const resize = () => {
      setWhole(root.classList.contains("ytm-fullscreen-video"));
      root.style.setProperty(
        "--canvas-sharp-edge",
        `${element.getBoundingClientRect().width}px`,
      );
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    observer.observe(element);
    const classes = new MutationObserver(resize);
    classes.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => {
      observer.disconnect();
      classes.disconnect();
      if (canvas) canvas.style.display = "";
    };
  }, [backdrop, id]);
  return (
    <div ref={cover} className="cover lyrics-canvas-cover">
      <YouTubeVideo
        id={id}
        poster={poster}
        playing={playing}
        syncTimeMs={syncTimeMs}
        fit={whole ? "contain" : "cover"}
        onActive={onActive}
      />
    </div>
  );
}

/** One sharp video; its tiny, graded frame supplies the blurred lyrics backdrop. */
function LyricsCanvasVideo({
  url,
  poster,
  playing,
  syncTimeMs,
  backdrop,
  onActive,
}: {
  url: string;
  poster?: string;
  playing: boolean;
  syncTimeMs?: number;
  backdrop: RefObject<HTMLCanvasElement | null>;
  onActive?: (active: boolean) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    onActive?.(false);
  }, [url, onActive]);
  const latestSync = useRef(syncTimeMs);
  latestSync.current = syncTimeMs;
  const latestPlaying = useRef(playing);
  latestPlaying.current = playing;
  useEffect(() => {
    const element = video.current;
    if (
      !element ||
      syncTimeMs === undefined ||
      element.readyState < 1 ||
      element.seeking
    ) {
      return;
    }
    const target = syncTimeMs / 1000;
    if (
      Number.isFinite(element.duration) &&
      element.duration > 0 &&
      target <= element.duration &&
      Math.abs(element.currentTime - target) > 0.6
    ) {
      element.currentTime = target;
      if (playing && element.paused) void element.play().catch(() => {});
    }
  }, [syncTimeMs, playing, url]);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const onLoaded = () => {
      const ms = latestSync.current;
      if (
        ms !== undefined &&
        Number.isFinite(element.duration) &&
        element.duration > 0
      ) {
        const target = Math.min(ms / 1000, element.duration);
        if (Math.abs(element.currentTime - target) > 0.4) {
          element.currentTime = target;
        }
      }
      if (latestPlaying.current && element.paused) {
        void element.play().catch(() => {});
      }
    };
    element.addEventListener("loadedmetadata", onLoaded);
    return () => element.removeEventListener("loadedmetadata", onLoaded);
  }, [url]);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (playing) void element.play().catch(() => {});
    else element.pause();
  }, [playing, url]);
  useEffect(() => {
    const element = video.current,
      canvas = backdrop.current,
      context = canvas?.getContext("2d", {
        alpha: false,
        willReadFrequently: IS_MAC,
      });
    if (!element || !canvas || !context) return;
    const root = element.closest<HTMLElement>(".lyrics-page"),
      cover = element.parentElement;
    if (!root || !cover) return;
    const resize = () => {
      if (root.classList.contains("ytm-fullscreen-video")) {
        cover.style.aspectRatio = "";
      } else if (element.videoWidth) {
        cover.style.aspectRatio = `${element.videoWidth}/${element.videoHeight}`;
      }
      root.style.setProperty(
        "--canvas-sharp-edge",
        `${cover.getBoundingClientRect().width}px`,
      );
      // Keep frame copies small and match the backdrop's displayed aspect ratio.
      const width = AMBIENT_WIDTH;
      const height = Math.max(
        1,
        Math.round(
          (width * canvas.clientHeight) / Math.max(1, canvas.clientWidth),
        ),
      );
      if (canvas.width !== width || canvas.height !== height) {
        // Resizing clears the canvas and its filter. A paused video draws no
        // new frames, so repaint the current one now; entering or leaving
        // full screen would otherwise leave the backdrop blank.
        canvas.width = width;
        canvas.height = height;
        primed = false;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame((now) => draw(now));
      }
    };
    let frame = 0,
      last = 0,
      lastTime = -1,
      // False until the backdrop holds a real frame; the first draw replaces
      // instead of blending.
      primed = false;
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    observer.observe(cover);
    element.addEventListener("loadedmetadata", resize);
    const draw = (now: number) => {
      if (
        // An empty backdrop takes the current frame at once, paused or not.
        (!primed ||
          (now - last >= AMBIENT_INTERVAL_MS &&
            frameDue(last, now) &&
            element.currentTime !== lastTime)) &&
        element.readyState >= 2 &&
        element.videoWidth > 0 &&
        element.videoHeight > 0 &&
        !document.hidden
      ) {
        last = now;
        lastTime = element.currentTime;
        const scale =
            Math.max(
              canvas.width / element.videoWidth,
              canvas.height / element.videoHeight,
            ) * 1.3,
          width = element.videoWidth * scale,
          height = element.videoHeight * scale;
        context.imageSmoothingEnabled = true;
        if (!IS_MAC) context.filter = AMBIENT_FILTER;
        // Blending into the previous frame keeps the glow from flickering
        // with fast cuts.
        context.globalAlpha = primed ? 0.3 : 1;
        context.drawImage(
          element,
          (canvas.width - width) / 2,
          (canvas.height - height) / 2,
          width,
          height,
        );
        context.globalAlpha = 1;
        primed = true;
      }
      if (element.isConnected && !element.paused && !element.ended)
        frame = requestAnimationFrame(draw);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    };
    element.addEventListener("playing", start);
    element.addEventListener("loadeddata", start);
    element.addEventListener("seeked", start);
    start();
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener("playing", start);
      element.removeEventListener("loadeddata", start);
      element.removeEventListener("seeked", start);
      element.removeEventListener("loadedmetadata", resize);
      observer.disconnect();
      context.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [url, backdrop, failed]);
  return (
    <div className="cover lyrics-canvas-cover">
      {failed ? (
        <img src={poster} alt="Album artwork" />
      ) : (
        <video
          ref={video}
          data-canvas-video
          // Lets the Now Playing ambience read frames into WebGL; the CDN
          // allows any origin.
          crossOrigin="anonymous"
          // Active means a frame is on screen. A paused video keeps its
          // frame, so pausing must not swap the page back to the artwork.
          onLoadedData={() => onActive?.(true)}
          onPlaying={() => onActive?.(true)}
          src={url}
          poster={poster}
          muted
          loop
          playsInline
          preload="auto"
          autoPlay={playing}
          onError={() => {
            setFailed(true);
            onActive?.(false);
            if (backdrop.current) backdrop.current.style.display = "none";
          }}
          aria-label="Spotify Canvas"
        />
      )}
    </div>
  );
}

