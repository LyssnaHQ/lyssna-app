import { useEffect, useRef } from "react";
import { rpc } from "./bridge";
import { frameDue } from "./frame-cap";
import { onWindowShown, windowShown } from "./volume-duck";

type Listener = (levels: number[]) => void;

const listeners = new Set<Listener>();
let timer: ReturnType<typeof setTimeout> | undefined;
let stopShownWatch: (() => void) | undefined;

async function poll() {
  timer = undefined;
  if (!listeners.size || !windowShown()) return;
  try {
    const bytes = await rpc<number[]>("audio_levels");
    if (Array.isArray(bytes)) {
      const levels = bytes.map((byte) => byte / 255);
      listeners.forEach((listener) => listener(levels));
    }
  } catch {
    // Not running natively; the bars keep their last height.
  }
  if (listeners.size && windowShown()) timer = setTimeout(poll, 33);
}

function wakePoll() {
  if (listeners.size && windowShown() && !timer) timer = setTimeout(poll, 0);
}

/** Maps a level relative to its recent peak to a bar height. Only a level
 * at its peak reaches 90%, and the curve keeps everyday levels lower. */
export function shape(ratio: number, floor: number) {
  const stretched = Math.min(1, Math.max(0, (ratio - floor) / (1 - floor)));
  return stretched ** 1.6 * 0.9;
}

export const hasLevelListeners = () => listeners.size > 0;

export function listenToLevels(listener: Listener) {
  listeners.add(listener);
  if (!stopShownWatch) stopShownWatch = onWindowShown(wakePoll);
  wakePoll();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      stopShownWatch?.();
      stopShownWatch = undefined;
    }
  };
}

/** Three bars that follow the bass, mids and treble of what this computer
 * is playing, or bounce on their own when `live` is off. */
export function LevelBars({
  className,
  live,
}: {
  className: string;
  live: boolean;
}) {
  const element = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const box = element.current;
    if (!live || !box) return;
    const bars = Array.from(box.children) as HTMLElement[];
    const targets = [0, 0, 0];
    const shown = [0, 0, 0];
    const peaks = [0.5, 0.5, 0.5];
    const prevHeights = [-1, -1, -1];
    let tallest = box.clientHeight || 17;
    let step = getComputedStyle(box).alignItems === "center" ? 2 : 1;
    let visible = true;
    let frame = 0;
    let drawnAt = 0;
    let stopLevels: (() => void) | undefined;

    const measure = () => {
      if (box.clientHeight > 0) {
        tallest = box.clientHeight;
        step = getComputedStyle(box).alignItems === "center" ? 2 : 1;
      }
    };
    const resize = new ResizeObserver(measure);
    resize.observe(box);

    const onLevels: Listener = (levels) => {
      for (let index = 0; index < 3 && index < levels.length; index++) {
        const level = levels[index];
        peaks[index] = Math.max(level, peaks[index] * 0.995, 0.5);
        targets[index] = shape(level / peaks[index], 0.35);
      }
    };

    const draw = (now: number) => {
      frame = 0;
      if (!visible || !windowShown()) return;
      if (!frameDue(drawnAt, now)) {
        frame = requestAnimationFrame(draw);
        return;
      }
      drawnAt = now;
      for (let index = 0; index < bars.length; index++) {
        const gap = targets[index] - shown[index];
        shown[index] += gap * (gap > 0 ? 0.55 : 0.2);
        const height =
          3 + step * Math.round((shown[index] * (tallest - 3)) / step);
        if (height !== prevHeights[index]) {
          prevHeights[index] = height;
          bars[index].style.height = `${height}px`;
        }
      }
      frame = requestAnimationFrame(draw);
    };

    const sync = () => {
      const active = visible && windowShown();
      if (active) {
        if (!stopLevels) stopLevels = listenToLevels(onLevels);
        if (!frame) frame = requestAnimationFrame(draw);
      } else {
        stopLevels?.();
        stopLevels = undefined;
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };

    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false;
      sync();
    });
    observer.observe(box);
    const stopShown = onWindowShown(sync);
    sync();

    return () => {
      stopLevels?.();
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      stopShown();
    };
  }, [live]);
  return (
    <span
      ref={element}
      className={`${className}${live ? " live" : ""}`}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
    </span>
  );
}
