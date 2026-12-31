import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import "./scroll-row.css";

/** One row of cards that scrolls sideways: it fades where cards run past the
 * edge and shows an arrow at each side that has more. */
export function ScrollRow({
  className,
  count,
  expanded = false,
  children,
}: {
  className: string;
  count: number;
  /** Every card is wrapped into view, so nothing scrolls. */
  expanded?: boolean;
  children: ReactNode;
}) {
  const [clipped, setClipped] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setClipped(
        element.scrollLeft + element.clientWidth + 1 < element.scrollWidth,
      );
      setScrolled(element.scrollLeft > 1);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    element.addEventListener("scroll", schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      element.removeEventListener("scroll", schedule);
    };
  }, [expanded, count]);
  const step = (direction: 1 | -1) => {
    const element = row.current;
    const [first, second] = element?.children ?? [];
    if (!element || !first || !second) return;
    const pitch =
      second.getBoundingClientRect().left - first.getBoundingClientRect().left;
    // Cards lost in the fade count as unseen, so the next step starts on them.
    const seen = Math.max(1, Math.floor((element.clientWidth - 120) / pitch));
    const still =
      !!element.closest(".reduce-motion") ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollTo({
      left: (Math.round(element.scrollLeft / pitch) + direction * seen) * pitch,
      behavior: still ? "auto" : "smooth",
    });
  };
  return (
    <div className={`scroll-row ${expanded ? "expanded" : ""}`}>
      <div
        ref={row}
        className={`${className} ${expanded ? "expanded" : ""} ${clipped && !expanded ? "clipped" : ""}`}
      >
        {children}
      </div>
      <button
        className={`scroll-row-step previous ${scrolled && !expanded ? "available" : ""}`}
        tabIndex={-1}
        aria-label="Scroll left"
        onClick={() => step(-1)}
      >
        <ChevronLeft size={40} viewBox="-8 -8 40 40" />
      </button>
      <button
        className={`scroll-row-step next ${clipped && !expanded ? "available" : ""}`}
        tabIndex={-1}
        aria-label="Scroll right"
        onClick={() => step(1)}
      >
        <ChevronRight size={40} viewBox="-8 -8 40 40" />
      </button>
    </div>
  );
}
