const CYCLE_MS = 8000;
const PAINT =
  ".lyric-paint, .highlighter-piece:not(.emphasis), .highlighter-piece > .lyric-letter";
const LAYERS = ".lyric-main, .lyric-romanization, .lyric-translation";

export const rainbowMode = (enabled?: boolean, reduceMotion?: boolean) =>
  enabled ? (reduceMotion ? "static" : "animated") : undefined;

/** Starts every glyph's gradient at its row's left edge, so the colours run
 *  on from one syllable to the next. */
function alignMany(rows: Iterable<HTMLElement>) {
  const places: [HTMLElement, number][] = [];
  for (const row of rows) {
    for (const layer of row.querySelectorAll<HTMLElement>(LAYERS))
      for (const piece of layer.querySelectorAll<HTMLElement>(PAINT)) {
        let left = piece.offsetLeft;
        let parent = piece.offsetParent as HTMLElement | null;
        while (parent && parent !== layer) {
          left += parent.offsetLeft;
          parent = parent.offsetParent as HTMLElement | null;
        }
        places.push([piece, left]);
      }
  }
  for (const [piece, left] of places)
    piece.style.setProperty("--rainbow-x", `${-left}px`);
}

/** Paints rainbow rows only near the view, returning how to stop. */
export function watchRainbowRows(scroll: HTMLElement) {
  const view = scroll.ownerDocument.defaultView;
  if (!view) return;
  const near = new Set<HTMLElement>();
  const resize = new view.ResizeObserver((entries) => {
    const batch: HTMLElement[] = [];
    for (const { target } of entries) {
      if (near.has(target as HTMLElement)) batch.push(target as HTMLElement);
    }
    if (batch.length) alignMany(batch);
  });
  const observer = new view.IntersectionObserver(
    (entries) => {
      // Rows join one shared cycle, whenever they scroll into view.
      const delay = `${-(view.performance.now() % CYCLE_MS)}ms`;
      for (const { target, isIntersecting } of entries) {
        const row = target as HTMLElement;
        row.toggleAttribute("data-rainbow-near", isIntersecting);
        if (isIntersecting) {
          row.style.setProperty("--rainbow-delay", delay);
          near.add(row);
          resize.observe(row);
        } else if (near.delete(row)) resize.unobserve(row);
      }
    },
    { root: scroll, rootMargin: "64px 0px" },
  );
  for (const row of scroll.querySelectorAll<HTMLElement>(
    ".lyric-line, .lyric-section, .lyric-wait, .lyric-end-credits",
  ))
    observer.observe(row);
  const realign = () => alignMany(near);
  const fonts = scroll.ownerDocument.fonts;
  fonts?.addEventListener("loadingdone", realign);
  return () => {
    observer.disconnect();
    resize.disconnect();
    fonts?.removeEventListener("loadingdone", realign);
    for (const row of near) row.removeAttribute("data-rainbow-near");
  };
}
