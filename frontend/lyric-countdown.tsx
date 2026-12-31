import {
  memo,
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type Ref,
} from "react";
import { frameDue } from "./frame-cap";
import {
  CountdownSprings,
  countdownDots,
  countdownVisible,
  type CountdownDot,
  type VocalGap,
} from "./lyric-motion";
import { onWindowActivity, windowActivity } from "./window-activity";

const dotCache = new WeakMap<HTMLElement, [string, string, string, string]>();

function applyDot(element: HTMLElement | null, dot: CountdownDot) {
  if (!element) return;
  const o = dot.opacity.toFixed(3);
  const l = dot.lift.toFixed(4);
  const s = dot.scale.toFixed(4);
  const g = dot.glow.toFixed(3);
  const prev = dotCache.get(element);
  const style = element.style;
  if (!prev) {
    dotCache.set(element, [o, l, s, g]);
    style.setProperty("--dot-opacity", o);
    style.setProperty("--dot-lift", l);
    style.setProperty("--dot-scale", s);
    style.setProperty("--dot-glow", g);
    return;
  }
  if (prev[0] !== o) {
    prev[0] = o;
    style.setProperty("--dot-opacity", o);
  }
  if (prev[1] !== l) {
    prev[1] = l;
    style.setProperty("--dot-lift", l);
  }
  if (prev[2] !== s) {
    prev[2] = s;
    style.setProperty("--dot-scale", s);
  }
  if (prev[3] !== g) {
    prev[3] = g;
    style.setProperty("--dot-glow", g);
  }
}

/** Shared waiting dots for the normal and floating lyrics views. */
export const LyricCountdown = memo(function LyricCountdown({
  gap,
  time,
  readTime,
  playing = false,
  reduceMotion = false,
  visible = true,
  rightToLeft = false,
  className = "",
  ref,
}: {
  gap: VocalGap;
  time: number;
  readTime?: () => number;
  playing?: boolean;
  reduceMotion?: boolean;
  visible?: boolean;
  rightToLeft?: boolean;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dotRefs = useRef<(HTMLElement | null)[]>([]);
  const readRef = useRef(readTime);
  readRef.current = readTime;
  const bindRoot = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: HTMLDivElement | null }).current = node;
    },
    [ref],
  );
  const live = visible && playing && !!readTime && !reduceMotion;
  const at = live ? readTime() : time;
  const shown = visible && countdownVisible(gap, at);
  const springs = useRef<CountdownSprings>(null);
  springs.current ??= new CountdownSprings();
  useEffect(() => {
    const owned = springs.current;
    return () => {
      owned?.dispose();
      if (springs.current === owned) springs.current = null;
    };
  }, []);
  const lastDots = useRef<CountdownDot[] | null>(null);
  // Avoid racing the rAF loop's spring clock during live playback re-renders.
  const dots =
    live && lastDots.current
      ? lastDots.current
      : (lastDots.current = springs.current.frame(
          countdownDots(gap, at, reduceMotion),
          at,
          performance.now(),
          reduceMotion,
        ));
  useEffect(() => {
    if (!live) return;
    let frame = 0;
    let last = 0;
    let lastHidden = "";
    const step = (now: number) => {
      frame = 0;
      if (document.hidden || windowActivity().minimized) return;
      if (frameDue(last, now)) {
        last = now;
        const read = readRef.current;
        if (read && springs.current) {
          const current = read();
          const next = springs.current.frame(
            countdownDots(gap, current, false),
            current,
            now,
            false,
          );
          lastDots.current = next;
          for (let i = 0; i < next.length; i++) {
            applyDot(dotRefs.current[i] ?? null, next[i]);
          }
          const hidden = String(!countdownVisible(gap, current));
          if (hidden !== lastHidden) {
            lastHidden = hidden;
            rootRef.current?.setAttribute("aria-hidden", hidden);
          }
        }
      }
      frame = window.requestAnimationFrame(step);
    };
    const sync = () => {
      if (document.hidden || windowActivity().minimized) {
        if (frame) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
      } else if (!frame) {
        frame = window.requestAnimationFrame(step);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    const stopActivity = onWindowActivity(sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stopActivity();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [live, gap]);
  return (
    <div
      ref={bindRoot}
      aria-hidden={!shown}
      className={`lyric-wait ${className} ${gap.opposite ? "opposite" : ""}`}
      role="status"
      aria-label="Instrumental break"
    >
      <span className="lyric-wait-dots" dir={rightToLeft ? "rtl" : "ltr"}>
        {dots.map((dot, index) => (
          <i
            key={index}
            ref={(node) => {
              dotRefs.current[index] = node;
            }}
            style={
              {
                "--dot-opacity": dot.opacity,
                "--dot-lift": dot.lift,
                "--dot-scale": dot.scale,
                "--dot-glow": dot.glow,
              } as CSSProperties
            }
          />
        ))}
      </span>
    </div>
  );
});
