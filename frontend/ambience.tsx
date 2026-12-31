import { memo, useEffect, useRef, useState } from "react";
import Kawarp from "@kawarp/core";
import type { Track } from "./types";
import { SLIDE_END } from "./layout-transition";
import { releaseCanvas } from "./release-canvas";
import {
  ambienceFps,
  ambienceSize,
  onWindowActivity,
  windowActivity,
} from "./window-activity";
export const MAX_BACKGROUND_BRIGHTNESS = 150;
/** Every artwork background's shade in this window follows the setting. */
export function useBackgroundBrightness(percent = 100) {
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--ambience-brightness",
      String(percent / 100),
    );
  }, [percent]);
}
export const Ambience = memo(function Ambience({
  track,
  image,
  reduceMotion = false,
  animate = false,
  warp = 1,
  speed = 1,
  shade = true,
  saturation = 3,
  followCanvas = false,
  motion: motionCover = null,
}: {
  track?: Track;
  /** Artwork URL used instead of the track's album art. */
  image?: string;
  reduceMotion?: boolean;
  animate?: boolean;
  /** Kawarp warp intensity; 1 matches the lyrics page. */
  warp?: number;
  /** Kawarp animation speed; 1 matches the lyrics page. */
  speed?: number;
  /** Omit when the parent applies this same gradient with its other shading. */
  shade?: boolean;
  /** Kawarp colour boost. 3, its maximum, stands in for Spicy Lyrics'
   * `saturate(2.5)` filter on top of 1.5 without a full-panel filter pass. */
  saturation?: number;
  /** Warp the panel's playing Canvas video instead of the artwork, as Spicy
   * Lyrics' Now Playing background does; "window" follows whichever Canvas
   * the window shows, the lyrics page's first. */
  followCanvas?: boolean | "window";
  /** The album's animated cover, warped in place of its still artwork. */
  motion?: string | null;
}) {
  const source = image ?? track?.album.images?.[0]?.url ?? "",
    surface = useRef<HTMLCanvasElement>(null),
    renderer = useRef<Kawarp | null>(null),
    resume = useRef<((settleMs?: number) => void) | null>(null),
    following = useRef<HTMLVideoElement | null>(null),
    // The animated cover's own hidden video, and a way to show it again
    // once a Canvas stops taking over.
    motionVideo = useRef<HTMLVideoElement | null>(null),
    showMotion = useRef<(() => boolean) | null>(null),
    artwork = useRef(source),
    motion = useRef({ animate, reduceMotion });
  motion.current = { animate, reduceMotion };
  // A GPU reset, as a game can cause, loses the canvas's WebGL context and
  // leaves a flat colour. Each loss swaps in a fresh canvas and renderer.
  const [generation, setGeneration] = useState(0);
  artwork.current = source;
  useEffect(() => {
    const canvas = surface.current;
    if (!canvas) return;
    let engine: Kawarp;
    try {
      engine = new Kawarp(canvas, {
        warpIntensity: 1,
        blurPasses: 8,
        animationSpeed: 1,
        saturation,
        dithering: 0.008,
        transitionDuration: 500,
        tintIntensity: 0,
        scale: 1,
        highPrecisionOutput: true,
      });
    } catch {
      // The GPU may still be coming back; try again shortly.
      const retry = setTimeout(() => setGeneration((value) => value + 1), 2000);
      return () => clearTimeout(retry);
    }
    renderer.current = engine;
    const lost = (event: Event) => {
      event.preventDefault();
      setGeneration((value) => value + 1);
    };
    canvas.addEventListener("webglcontextlost", lost);
    let frame = 0,
      last = 0,
      // Still ambience keeps drawing until this time so artwork crossfades,
      // which run on the wall clock, finish instead of freezing at the start.
      settle = 0,
      visible = true,
      disposed = false;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)"),
      allowed = () =>
        !disposed &&
        visible &&
        !document.hidden &&
        ambienceFps(windowActivity()) > 0 &&
        motion.current.animate &&
        !motion.current.reduceMotion &&
        !reduced.matches;
    const settling = () =>
      !disposed &&
      visible &&
      !document.hidden &&
      !windowActivity().minimized &&
      performance.now() < settle;
    const tick = (time: number) => {
      if (!allowed() && !settling()) return;
      // A 60 Hz display's frames can arrive a hair early.
      if (
        time - last >=
        1000 / Math.max(1, ambienceFps(windowActivity())) - 1
      ) {
        engine.renderFrame();
        last = time;
      }
      frame = requestAnimationFrame(tick);
    };
    const syncMotionVideo = () => {
      const video = motionVideo.current;
      if (!video) return;
      if (allowed() && !following.current) {
        if (video.paused) void video.play().catch(() => {});
      } else if (!video.paused) {
        video.pause();
      }
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      if (disposed) return;
      syncMotionVideo();
      engine.start();
      engine.stop();
      engine.renderFrame();
      // Kawarp samples video frames only while its own loop runs. Ours paces
      // the drawing, so the engine is marked playing without that loop.
      if ((following.current || motionVideo.current) && allowed())
        (engine as unknown as { isPlaying: boolean }).isPlaying = true;
      if (allowed() || settling()) frame = requestAnimationFrame(tick);
    };
    resume.current = (settleMs = 0) => {
      settle = Math.max(settle, performance.now() + settleMs);
      restart();
    };
    const resize = () => {
      // Resizing reallocates every blur buffer; doing that each frame of a
      // panel slide exhausted the GPU and broke the canvas.
      if (canvas.closest(".workspace[data-sliding]")) return;
      const box = canvas.getBoundingClientRect(),
        longest = ambienceSize(windowActivity()),
        scale = Math.min(
          1,
          longest / Math.max(1, box.width),
          longest / Math.max(1, box.height),
        ),
        width = Math.max(1, Math.round(box.width * scale)),
        height = Math.max(1, Math.round(box.height * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        engine.resize();
      }
      restart();
    };
    const sizes = new ResizeObserver(resize);
    window.addEventListener(SLIDE_END, resize);
    sizes.observe(canvas);
    resize();
    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false;
      restart();
    });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", restart);
    const stopActivity = onWindowActivity(restart);
    reduced.addEventListener("change", restart);
    return () => {
      disposed = true;
      canvas.removeEventListener("webglcontextlost", lost);
      cancelAnimationFrame(frame);
      sizes.disconnect();
      window.removeEventListener(SLIDE_END, resize);
      observer.disconnect();
      document.removeEventListener("visibilitychange", restart);
      stopActivity();
      reduced.removeEventListener("change", restart);
      resume.current = null;
      renderer.current = null;
      engine.dispose();
      releaseCanvas(canvas);
    };
  }, [generation]);
  useEffect(() => {
    if (!followCanvas) return;
    const engine = renderer.current;
    if (!engine) return;
    let failed: HTMLVideoElement | null = null;
    const stopFollowing = () => {
      if (!following.current) return;
      following.current = null;
      delete surface.current?.dataset.source;
      engine.unloadVideo();
      if (showMotion.current?.()) return;
      if (artwork.current)
        void engine
          .loadImage(artwork.current)
          .then(() => resume.current?.(engine.transitionDuration + 100))
          .catch(() => {});
    };
    // The panel's own Canvas comes and goes with songs; look for it twice a
    // second rather than threading the element through every parent. Only
    // this ambience's panel is searched, so the lyrics page's Canvas never
    // tints Now Playing.
    const panel = surface.current?.parentElement?.parentElement;
    const look = () => {
      if (document.hidden || windowActivity().minimized) return;
      const video =
        followCanvas === "window"
          ? (document.querySelector<HTMLVideoElement>(
              ".lyrics-page video[data-canvas-video]",
            ) ??
            document.querySelector<HTMLVideoElement>(
              ".now-playing video[data-canvas-video]",
            ))
          : panel?.querySelector<HTMLVideoElement>("video[data-canvas-video]");
      if (!video || video === failed) return stopFollowing();
      if (video === following.current) return;
      try {
        engine.loadVideo(video, {
          // Canvases are 9:16; keep that shape in the colour map.
          sampleWidth: 72,
          sampleHeight: 128,
          // Canvases run at 24 to 30 fps, so faster sampling adds nothing.
          frameRate: Math.min(30, Math.max(1, ambienceFps(windowActivity()))),
          // Fast cuts ease in instead of flashing across the panel.
          smoothing: 100,
          onError: () => {
            failed = video;
            stopFollowing();
          },
        });
      } catch {
        failed = video;
        return;
      }
      following.current = video;
      if (surface.current) surface.current.dataset.source = "canvas";
      resume.current?.();
    };
    look();
    const timer = setInterval(look, 500);
    return () => {
      clearInterval(timer);
      stopFollowing();
    };
  }, [followCanvas, generation]);
  useEffect(() => {
    const engine = renderer.current;
    if (!motionCover || !engine) return;
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = "auto";
    let ready = false,
      broken = false;
    const show = () => {
      if (!ready || broken || following.current) return false;
      try {
        engine.loadVideo(video, {
          sampleWidth: 96,
          sampleHeight: 96,
          frameRate: Math.min(30, Math.max(1, ambienceFps(windowActivity()))),
          smoothing: 100,
          onError: fail,
        });
      } catch {
        fail();
        return false;
      }
      motionVideo.current = video;
      if (surface.current) surface.current.dataset.source = "motion";
      resume.current?.();
      return true;
    };
    function fail() {
      broken = true;
      if (motionVideo.current !== video) return;
      motionVideo.current = null;
      delete surface.current?.dataset.source;
      engine?.unloadVideo();
      if (artwork.current)
        void engine
          ?.loadImage(artwork.current)
          .then(() => resume.current?.(engine.transitionDuration + 100))
          .catch(() => {});
    }
    showMotion.current = show;
    video.addEventListener(
      "playing",
      () => {
        ready = true;
        show();
      },
      { once: true },
    );
    video.addEventListener("error", fail);
    video.src = motionCover;
    void video.play().catch(() => {});
    return () => {
      showMotion.current = null;
      fail();
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [motionCover, generation]);
  useEffect(() => {
    if (!source || following.current || motionVideo.current) return;
    let cancelled = false;
    const engine = renderer.current;
    void engine
      ?.loadImage(source)
      .then(() => {
        if (!cancelled) resume.current?.(engine.transitionDuration + 100);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [source, generation]);
  useEffect(() => {
    resume.current?.();
  }, [animate, reduceMotion]);
  useEffect(() => {
    renderer.current?.setOptions({
      warpIntensity: warp,
      animationSpeed: speed,
      saturation,
    });
  }, [warp, speed, saturation, generation]);
  return (
    <div
      className={`ambience ${reduceMotion ? "still" : ""}`}
      aria-hidden="true"
    >
      <canvas
        key={generation}
        width={512}
        height={288}
        ref={surface}
        className="ambient-layer"
      />
      {shade && <div className="ambient-shade" />}
    </div>
  );
});
