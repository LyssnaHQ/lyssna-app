import { flushSync } from "react-dom";

/**
 * What a layout change moves. Only those parts are named for the
 * transition (see styles.css): named parts are drawn above the page and
 * unclipped while they move, so naming everything let lyrics cover the
 * closing Now playing panel and Canvas spill over the bars.
 */
export type LayoutChange = "lyrics";

/**
 * Apply a layout change with a short morph between the old and new layout,
 * using the browser's View Transitions. Without support, or with reduced
 * motion, it applies at once.
 */
export function animateLayout(
  update: () => void,
  change: LayoutChange,
  reduceMotion = false,
) {
  const start = (
    document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished: Promise<void>;
      };
    }
  ).startViewTransition;
  if (
    reduceMotion ||
    typeof start !== "function" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    update();
    return;
  }
  const root = document.documentElement;
  root.dataset.layoutChange = change;
  const transition = start.call(document, () => flushSync(update));
  void transition.finished.finally(() => {
    if (root.dataset.layoutChange === change) delete root.dataset.layoutChange;
  });
}

const SLIDE = {
  duration: 420,
  easing: "cubic-bezier(0.32, 0.72, 0, 1)",
};

export const SLIDE_END = "lyssna-side-slide-end";

let slide: {
  animation: Animation;
  closing: boolean;
  update?: () => void;
} | null = null;

/**
 * Open or close the right panel by sliding it in from the window edge. A
 * negative margin hands its space back to the page, so the page resizes live
 * on every frame instead of morphing between two snapshots. Toggling again
 * mid-slide turns the running slide around rather than starting another.
 */
export function slideSidePanel(
  opening: boolean,
  update: () => void,
  reduceMotion = false,
) {
  if (slide) {
    slide.closing = !slide.closing;
    slide.update = slide.closing ? update : undefined;
    slide.animation.reverse();
    return;
  }
  const panel = () =>
    document.querySelector<HTMLElement>(".workspace > .now-playing");
  if (
    reduceMotion ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    (!opening && !panel())
  ) {
    update();
    return;
  }
  if (opening) flushSync(update);
  const element = panel();
  const workspace = element?.parentElement;
  const page = workspace?.querySelector(".center-panel");
  if (!element || !workspace || !page) {
    if (!opening) update();
    return;
  }
  const edge =
    workspace.getBoundingClientRect().right -
    parseFloat(getComputedStyle(workspace).paddingRight);
  const hidden = {
    marginRight: `${page.getBoundingClientRect().right - edge}px`,
  };
  const shown = { marginRight: "0px" };
  workspace.dataset.sliding = "";
  const animation = element.animate(
    opening ? [hidden, shown] : [shown, hidden],
    { ...SLIDE, fill: "forwards" },
  );
  const current = (slide = {
    animation,
    closing: !opening,
    update: opening ? undefined : update,
  });
  const finish = () => {
    if (slide !== current) return;
    slide = null;
    delete workspace.dataset.sliding;
    if (current.closing && current.update) flushSync(current.update);
    animation.cancel();
    window.dispatchEvent(new Event(SLIDE_END));
  };
  animation.onfinish = finish;
  animation.oncancel = finish;
}
