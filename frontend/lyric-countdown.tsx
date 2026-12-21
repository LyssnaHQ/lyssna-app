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

function applyDot(element: HTMLElement | null, dot: CountdownDot) {
  if (!element) return;
  const style = element.style;
  style.setProperty("--dot-opacity", String(dot.opacity));
  style.setProperty("--dot-lift", String(dot.lift));
  style.setProperty("--dot-scale", String(dot.scale));
  style.setProperty("--dot-glow", String(dot.glow));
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
  // Springs ease each dot toward its target at the display refresh rate.
  const springs = useRef<CountdownSprings>(null);
  springs.current ??= new CountdownSprings();
  const dots = springs.current.frame(
    countdownDots(gap, at, reduceMotion),
    at,
    performance.now(),
    reduceMotion,
  );
  useEffect(() => {
    if (!live) return;
    let frame = 0;
    let last = 0;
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
          for (let i = 0; i < next.length; i++) {
            applyDot(dotRefs.current[i] ?? null, next[i]);
          }
          rootRef.current?.setAttribute(
            "aria-hidden",
            String(!countdownVisible(gap, current)),
          );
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
