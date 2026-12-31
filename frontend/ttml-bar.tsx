import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import { frameDue } from "./frame-cap";
import { formatTime } from "./ttml-creator-model";
import { onWindowActivity, windowActivity } from "./window-activity";

export interface BarSpan {
  start: number;
  end: number;
  current: boolean;
}

/** The song's loudness with the played part and the picked lines shaded;
 *  click or drag to seek. */
export const TtmlWave = memo(function TtmlWave({
  position,
  read,
  playing = false,
  duration,
  peaks,
  spans,
  onSeek,
}: {
  position: number;
  read?: () => number;
  playing?: boolean;
  duration: number;
  peaks: Uint8Array | null;
  spans: BarSpan[];
  onSeek: (ms: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const timeEl = useRef<HTMLSpanElement>(null);
  const lastTimeText = useRef("");
  const lastDrawnPlayedPx = useRef(-1);
  const waveCache = useRef<{
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
    scale: number;
    peaks: Uint8Array | null;
  } | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const draggingRef = useRef<number | null>(null);
  const hoverRef = useRef<number | null>(null);
  const live = useRef({
    position,
    read,
    playing,
    duration,
    peaks,
    spans,
    width: 0,
    height: 0,
  });
  const [size, setSize] = useState({ width: 0, height: 0 });
  live.current = {
    position,
    read,
    playing,
    duration,
    peaks,
    spans,
    width: size.width,
    height: size.height,
  };

  const draw = useCallback(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    const {
      width: viewWidth,
      height: viewHeight,
      duration: dur,
      peaks: curPeaks,
      spans: curSpans,
      position: curPos,
      read: curRead,
      playing: curPlaying,
    } = live.current;
    if (!element || !context || !viewWidth) return;
    const scale = devicePixelRatio || 1;
    const height = viewHeight || element.clientHeight;
    if (!height) return;
    const pixelW = Math.round(viewWidth * scale);
    const pixelH = Math.round(height * scale);
    if (element.width !== pixelW) element.width = pixelW;
    if (element.height !== pixelH) element.height = pixelH;

    let cached = waveCache.current;
    if (
      !cached ||
      cached.width !== viewWidth ||
      cached.height !== height ||
      cached.scale !== scale ||
      cached.peaks !== curPeaks
    ) {
      const off = cached?.canvas ?? document.createElement("canvas");
      off.width = pixelW;
      off.height = pixelH;
      const offCtx = off.getContext("2d");
      if (offCtx) {
        offCtx.setTransform(scale, 0, 0, scale, 0, 0);
        offCtx.clearRect(0, 0, viewWidth, height);
        const middle = height / 2;
        const reach = middle - 3;
        const columns = Math.ceil(viewWidth);
        const level = new Float32Array(columns + 1);
        if (curPeaks?.length) {
          const peakLen = curPeaks.length;
          for (let left = 0; left <= columns; left++) {
            const from = Math.floor((left / viewWidth) * peakLen);
            const to = Math.max(
              from + 1,
              Math.floor(((left + 1) / viewWidth) * peakLen),
            );
            let loud = 0;
            for (let index = from; index < to && index < peakLen; index++) {
              const v = curPeaks[index] / 255;
              if (v > loud) loud = v;
            }
            level[left] = loud;
          }
        }
        offCtx.beginPath();
        offCtx.moveTo(0, middle);
        for (let left = 0; left <= columns; left++) {
          const near =
            (level[left > 0 ? left - 1 : 0] +
              level[left] * 2 +
              level[left < columns ? left + 1 : columns]) *
            0.25;
          offCtx.lineTo(left, middle - Math.max(0.5, near * reach));
        }
        for (let left = columns; left >= 0; left--) {
          const near =
            (level[left > 0 ? left - 1 : 0] +
              level[left] * 2 +
              level[left < columns ? left + 1 : columns]) *
            0.25;
          offCtx.lineTo(left, middle + Math.max(0.5, near * reach));
        }
        offCtx.closePath();
        offCtx.fillStyle = "#1ed76066";
        offCtx.fill();
      }
      cached = {
        canvas: off,
        width: viewWidth,
        height,
        scale,
        peaks: curPeaks,
      };
      waveCache.current = cached;
    }

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, pixelW, pixelH);
    context.drawImage(cached.canvas, 0, 0);
    context.setTransform(scale, 0, 0, scale, 0, 0);

    const livePos = curPlaying && curRead ? curRead() : curPos;
    const shown = draggingRef.current ?? livePos;
    const span = Math.max(1, dur);
    const x = (ms: number) =>
      (Math.min(span, Math.max(0, ms)) / span) * viewWidth;
    const played = x(shown);
    context.fillStyle = "#1ed7601f";
    context.fillRect(0, 0, played, height);
    for (const line of curSpans) {
      if (!line.current) continue;
      const left = x(line.start);
      const right = Math.max(left + 1, x(line.end));
      context.fillStyle = "#1ed76033";
      context.fillRect(left, 0, right - left, height);
      context.fillStyle = "#1ed76099";
      context.fillRect(left, 0, 1, height);
      context.fillRect(right - 1, 0, 1, height);
    }
    const hover = hoverRef.current;
    if (hover !== null && draggingRef.current === null) {
      context.fillStyle = "#1ed760a6";
      context.fillRect(Math.round(hover), 0, 1, height);
      const label = formatTime((hover / viewWidth) * span);
      context.font = '11px "Cascadia Mono", Consolas, monospace';
      const box = context.measureText(label).width + 10;
      const at = hover + box + 4 > viewWidth ? hover - box - 4 : hover + 4;
      context.fillStyle = "#000000b3";
      context.beginPath();
      context.roundRect(at, 4, box, 16, 4);
      context.fill();
      context.fillStyle = "#fff";
      context.textBaseline = "middle";
      context.fillText(label, at + 5, 12.5);
    }
    context.fillStyle = "#1ed760";
    context.fillRect(Math.round(played) - 1, 0, 2, height);
    lastDrawnPlayedPx.current = Math.round(played * scale);
    const timeNode = timeEl.current;
    if (timeNode) {
      const nextText = formatTime(shown);
      if (nextText !== lastTimeText.current) {
        lastTimeText.current = nextText;
        if (timeNode.firstChild?.nodeType === Node.TEXT_NODE)
          timeNode.firstChild.nodeValue = nextText;
        else timeNode.textContent = nextText;
      }
    }
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      rectRef.current = null;
      const w = entry.contentRect.width;
      const h = entry.contentRect.height;
      setSize((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    draw();
  }, [size, peaks, spans, position, duration, playing, draw]);

  useEffect(() => {
    if (!playing || !read) return;
    let frame = 0;
    let shown = 0;
    let textAt = 0;
    const shownNow = () => !document.hidden && !windowActivity().minimized;
    const tick = (time: number) => {
      frame = 0;
      if (!shownNow()) return;
      if (frameDue(shown, time)) {
        shown = time;
        const { width: viewWidth, duration: dur, read: curRead } = live.current;
        const livePos = curRead ? curRead() : live.current.position;
        const curShown = draggingRef.current ?? livePos;
        const span = Math.max(1, dur);
        const scale = devicePixelRatio || 1;
        const playedPx = Math.round(
          (Math.min(span, Math.max(0, curShown)) / span) * viewWidth * scale,
        );
        if (
          playedPx !== lastDrawnPlayedPx.current ||
          draggingRef.current !== null
        ) {
          draw();
          textAt = time;
        } else if (time - textAt >= 50) {
          textAt = time;
          const timeNode = timeEl.current;
          if (timeNode) {
            const nextText = formatTime(curShown);
            if (nextText !== lastTimeText.current) {
              lastTimeText.current = nextText;
              if (timeNode.firstChild?.nodeType === Node.TEXT_NODE)
                timeNode.firstChild.nodeValue = nextText;
              else timeNode.textContent = nextText;
            }
          }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      if (!shownNow()) {
        if (frame) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
      } else if (!frame) {
        frame = requestAnimationFrame(tick);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    const stopActivity = onWindowActivity(sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stopActivity();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [playing, read, draw]);

  const getRect = () => {
    const element = canvas.current!;
    return (
      rectRef.current ?? (rectRef.current = element.getBoundingClientRect())
    );
  };
  const timeAt = (clientX: number) => {
    const box = getRect();
    return (
      (Math.min(box.width, Math.max(0, clientX - box.left)) / box.width) *
      duration
    );
  };
  const shown = draggingRef.current ?? position;
  return (
    <>
      <span ref={timeEl} className="ttml-bar-time">
        {formatTime(shown)}
      </span>
      <canvas
        ref={canvas}
        className={`ttml-bar-wave${peaks ? "" : " loading"}`}
        role="slider"
        aria-label="Song position"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={Math.round(shown / 1000) * 1000}
        tabIndex={0}
        onPointerEnter={(event) => {
          rectRef.current = event.currentTarget.getBoundingClientRect();
        }}
        onPointerDown={(event) => {
          rectRef.current = event.currentTarget.getBoundingClientRect();
          event.currentTarget.setPointerCapture(event.pointerId);
          draggingRef.current = timeAt(event.clientX);
          draw();
        }}
        onPointerMove={(event) => {
          const box = getRect();
          hoverRef.current = event.clientX - box.left;
          if (draggingRef.current !== null)
            draggingRef.current = timeAt(event.clientX);
          draw();
        }}
        onPointerLeave={() => {
          rectRef.current = null;
          hoverRef.current = null;
          draw();
        }}
        onPointerUp={(event) => {
          if (draggingRef.current === null) return;
          onSeek(timeAt(event.clientX));
          draggingRef.current = null;
          draw();
        }}
        onPointerCancel={() => {
          draggingRef.current = null;
          draw();
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          event.stopPropagation();
          onSeek(position + (event.key === "ArrowLeft" ? -3000 : 3000));
        }}
      />
      <span className="ttml-bar-time">{formatTime(duration)}</span>
    </>
  );
});

/** Playback speed beside the song in the player bar while the creator is open. */
export const CreatorSpeed = memo(function CreatorSpeed({
  speed,
  min,
  max,
  enabled,
  onSpeed,
}: {
  speed: number;
  min: number;
  max: number;
  enabled: boolean;
  onSpeed: (speed: number) => void;
}) {
  return (
    <div
      className="creator-speed"
      title={
        enabled ? "Playback speed" : "Speed works when Lyssna plays the song"
      }
    >
      <button
        type="button"
        className="creator-speed-reset"
        aria-label="Reset playback speed"
        title="Double-click to reset to 1.00×"
        disabled={!enabled}
        onDoubleClick={() => onSpeed(1)}
      >
        <Gauge size={16} />
      </button>
      <input
        type="range"
        aria-label="Playback speed"
        min={min}
        max={max}
        step={0.05}
        value={speed}
        disabled={!enabled}
        style={{
          ["--range" as string]: `${((speed - min) / (max - min)) * 100}%`,
        }}
        onChange={(event) => onSpeed(Number(event.target.value))}
        onDoubleClick={() => onSpeed(1)}
        // Focus left here would swallow the creator's keyboard shortcuts.
        onPointerUp={(event) => event.currentTarget.blur()}
      />
      <output>{speed.toFixed(2)}×</output>
    </div>
  );
});
