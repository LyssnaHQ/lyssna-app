import { useLayoutEffect, type RefObject } from "react";

/** Keeps a popover pinned under (or above) its trigger, matching its width. */
export function useAnchoredPopover(
  open: boolean,
  trigger: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const element = panel.current;
    const anchor = trigger.current;
    if (!open || !element || !anchor || !element.showPopover) return;
    if (!element.matches(":popover-open")) element.showPopover();
    const place = () => {
      const gap = 6;
      const box = anchor.getBoundingClientRect();
      const above = box.top - gap;
      const below = window.innerHeight - box.bottom - gap;
      element.style.width = `${box.width}px`;
      const opensAbove =
        below < Math.min(element.scrollHeight, 224) && above > below;
      element.style.left = `${Math.max(gap, Math.min(box.left, window.innerWidth - box.width - gap))}px`;
      element.style.top = opensAbove ? "auto" : `${box.bottom + gap}px`;
      element.style.bottom = opensAbove
        ? `${window.innerHeight - above}px`
        : "auto";
      element.style.setProperty(
        "--popover-available-height",
        `${Math.max(0, (opensAbove ? above : below) - gap)}px`,
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    observer.observe(element);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [open, panel, trigger]);
}
