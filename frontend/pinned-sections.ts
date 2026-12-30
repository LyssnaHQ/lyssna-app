/** Where a heading rests below the top of the lyrics. */
const restTop = (height: number) => Math.min(32, Math.max(14, height * 0.03));
/** Lyrics fade out over this share of the view, below the pinned heading. */
const FADE = 0.1;

export type PinnedHeading = { top: number; opacity: number };

/** Where each heading is drawn over the lyrics, given where it sits in them,
 *  from the top of the view. `undefined` leaves it to the lyrics. The latest
 *  heading past the resting place stays there until the next pushes it off. */
export function pinHeadings(
  rows: { top: number; height: number }[],
  viewHeight: number,
): (PinnedHeading | undefined)[] {
  const rest = restTop(viewHeight);
  return rows.map(({ top, height }, index) => {
    if (top >= rest + height + viewHeight * FADE) return undefined;
    const next = rows[index + 1];
    const pushed = next ? next.top - height * 1.25 : Infinity;
    const drawn = Math.min(Math.max(top, rest), pushed);
    return {
      top: drawn,
      opacity: Math.max(0, Math.min(1, (drawn + height) / (rest + height))),
    };
  });
}

/** Draws the headings in `layer` over those in `scroll`, one for one. */
export function drawPinnedHeadings(scroll: HTMLElement, layer: HTMLElement) {
  const originals = [
    ...scroll.querySelectorAll<HTMLElement>(":scope > .lyric-section"),
  ];
  const copies = [...layer.children] as HTMLElement[];
  if (originals.length !== copies.length) return;
  const view = layer.getBoundingClientRect();
  const scale = view.width / layer.offsetWidth || 1;
  const height = scroll.clientHeight;
  const rows = originals.map((row) => ({
    top: (row.getBoundingClientRect().top - view.top) / scale,
    height: row.offsetHeight,
  }));
  const pins = pinHeadings(rows, height);
  const rest = restTop(height);
  const blurs = originals.map((row, index) => {
    // Sharpens on its way up, from the blur it has among the lyrics.
    const away = Math.max(0, rows[index].top - rest);
    return pins[index] && away
      ? (parseFloat(getComputedStyle(row).getPropertyValue("--blur")) || 0) *
          Math.min(1, away / (rows[index].height + height * FADE))
      : 0;
  });
  let room = 0;
  pins.forEach((pin, index) => {
    const copy = copies[index];
    const shown = !!pin && pin.opacity > 0;
    originals[index].toggleAttribute("data-pinned", !!pin);
    copy.toggleAttribute("data-shown", shown);
    if (!pin || !shown) return;
    copy.style.translate = `0 ${pin.top}px`;
    copy.style.opacity = `${pin.opacity}`;
    copy.style.setProperty("--blur", `${blurs[index]}px`);
    room = Math.max(room, rest + rows[index].height);
  });
  const wanted = `${Math.round(room)}px`;
  if (scroll.style.getPropertyValue("--section-room") !== wanted)
    scroll.style.setProperty("--section-room", wanted);
}
