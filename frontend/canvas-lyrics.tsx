import { useEffect, useRef, useState, type RefObject } from "react";
import { canvasHeld, offerCanvas, useCanvasFrame } from "./canvas-frame";
import { IS_MAC } from "./platform";
import { useCanvasSource } from "./canvas-source";
import { frameDue } from "./frame-cap";
import { SLIDE_END } from "./layout-transition";
import { onWindowShown, windowShown } from "./volume-duck";
import { YouTubeVideo, youtubeEmbedId } from "./youtube-embed";

const AMBIENT_WIDTH = 80;
// Canvases run at 24 to 30 fps, so redrawing the backdrop faster buys nothing.
const AMBIENT_INTERVAL_MS = 1000 / 30;
const AMBIENT_FILTER = "blur(5px) saturate(2.5)";

type LyricsCanvasProps = {
  url: string;
  poster?: string;
  playing: boolean;
  syncTimeMs?: number;
  backdrop?: RefObject<HTMLCanvasElement | null>;
  fit: "cover" | "contain";
  onActive?: (active: boolean) => void;
};

export function LyricsCanvas(props: LyricsCanvasProps) {
  const embed = youtubeEmbedId(props.url);
  return embed ? (
    <LyricsEmbed id={embed} {...props} />
  ) : (
    <LyricsCanvasVideo key={props.url} {...props} />
  );
}

function LyricsEmbed({
  id,
  poster,
  playing,
  syncTimeMs,
  backdrop,
  fit,
  onActive,
}: LyricsCanvasProps & { id: string }) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  useEffect(() => {
    const canvas = backdrop?.current;
    if (video && canvas) return paintBackdrop(video, canvas);
  }, [video, backdrop, id]);
  return (
    <div className="cover lyrics-canvas-cover">
      <YouTubeVideo
        id={id}
        poster={poster}
        playing={playing}
        syncTimeMs={syncTimeMs}
        fit={fit}
        onActive={onActive}
        onVideo={setVideo}
      />
    </div>
  );
}

function LyricsCanvasVideo({
  url,
  poster,
  playing,
  syncTimeMs,
  backdrop,
  onActive,
}: LyricsCanvasProps) {
  const video = useRef<HTMLVideoElement>(null);
  const { src, retry } = useCanvasSource(video, playing, url);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (video.current) return offerCanvas(video.current);
  }, [url, failed]);
  const held = canvasHeld(useCanvasFrame().video);
  useEffect(() => {
    onActive?.(!!video.current && video.current.readyState >= 2);
  }, [url, onActive]);
  const latestSync = useRef(syncTimeMs);
  latestSync.current = syncTimeMs;
  const latestPlaying = useRef(playing);
  latestPlaying.current = playing;
  useEffect(() => {
    const element = video.current;
    if (
      !element ||
      canvasHeld(element) ||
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
    if (!element || !src) return;
    const sync = () => {
      if (playing && !held && windowShown()) void element.play().catch(() => {});
      else element.pause();
    };
    sync();
    return onWindowShown(sync);
  }, [playing, src, held]);
  useEffect(() => {
    const element = video.current;
    const canvas = backdrop?.current;
    if (element && canvas) return paintBackdrop(element, canvas);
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
          src={src}
          poster={poster}
          muted
          loop
          playsInline
          preload="auto"
          autoPlay={playing}
          onError={() => {
            if (retry()) return;
            setFailed(true);
            onActive?.(false);
          }}
          aria-label="Spotify Canvas"
        />
      )}
    </div>
  );
}

/** Reuse the sharp video's decoded frames for the soft backdrop. */
function paintBackdrop(video: HTMLVideoElement, canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d", {
    alpha: false,
    willReadFrequently: IS_MAC,
  });
  if (!context) return;
  let frame = 0;
  let videoFrame = 0;
  let last = 0;
  let lastTime = -1;
  let primed = false;
  type VideoWithCallback = HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: (now: number) => void) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };
  const vfc = video as VideoWithCallback;
  const cancelScheduled = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (videoFrame && vfc.cancelVideoFrameCallback) {
      vfc.cancelVideoFrameCallback(videoFrame);
      videoFrame = 0;
    }
  };
  const schedule = () => {
    if (!video.isConnected || video.paused || video.ended || !windowShown())
      return;
    if (vfc.requestVideoFrameCallback) {
      videoFrame = vfc.requestVideoFrameCallback((now) => {
        videoFrame = 0;
        draw(now);
      });
    } else {
      frame = requestAnimationFrame(draw);
    }
  };
  const draw = (now: number) => {
    frame = 0;
    if (
      (!primed ||
        (now - last >= AMBIENT_INTERVAL_MS &&
          frameDue(last, now) &&
          video.currentTime !== lastTime)) &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0 &&
      windowShown()
    ) {
      last = now;
      lastTime = video.currentTime;
      const scale =
        Math.max(
          canvas.width / video.videoWidth,
          canvas.height / video.videoHeight,
        ) * 1.3;
      const width = video.videoWidth * scale;
      const height = video.videoHeight * scale;
      context.globalAlpha = primed ? 0.3 : 1;
      context.drawImage(
        video,
        (canvas.width - width) / 2,
        (canvas.height - height) / 2,
        width,
        height,
      );
      if (!primed) canvas.dataset.painted = "";
      primed = true;
    }
    schedule();
  };
  const start = () => {
    cancelScheduled();
    if (!windowShown()) return;
    frame = requestAnimationFrame(draw);
  };
  const resize = () => {
    if (canvas.closest(".workspace[data-sliding]")) return;
    const height = Math.max(
      1,
      Math.round(
        (AMBIENT_WIDTH * canvas.clientHeight) / Math.max(1, canvas.clientWidth),
      ),
    );
    if (canvas.width === AMBIENT_WIDTH && canvas.height === height) return;
    canvas.width = AMBIENT_WIDTH;
    canvas.height = height;
    if (!IS_MAC) context.filter = AMBIENT_FILTER;
    primed = false;
    delete canvas.dataset.painted;
    cancelScheduled();
    draw(performance.now());
  };
  if (!IS_MAC) context.filter = AMBIENT_FILTER;
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  window.addEventListener(SLIDE_END, resize);
  const videoEvents = ["playing", "loadeddata", "seeked"];
  for (const event of videoEvents) video.addEventListener(event, start);
  const stopShown = onWindowShown(start);
  resize();
  start();
  return () => {
    cancelScheduled();
    observer.disconnect();
    window.removeEventListener(SLIDE_END, resize);
    for (const event of videoEvents) video.removeEventListener(event, start);
    stopShown();
    delete canvas.dataset.painted;
  };
}

