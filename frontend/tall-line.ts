/** One wrapped row of a lyric line: when its first word starts, and where it
 *  sits below the line's top. */
export interface SungRow {
  start: number;
  top: number;
  bottom: number;
}

/** A row scrolls into view this long before it is sung, as on the Stream
 *  Deck's touch strip. */
const FOLLOW_AHEAD_MS = 900;

/** The rows a line wrapped into. Lines without word times are shared out by
 *  length. */
export function sungRows(line: HTMLElement): SungRow[] {
  const main = line.querySelector<HTMLElement>(".lyric-main");
  const view = line.ownerDocument.defaultView;
  if (!main || !view) return [];
  // Offsets ignore the words' own motion, unlike their painted boxes.
  const topOf = (element: HTMLElement) => {
    let top = 0;
    let node: HTMLElement | null = element;
    while (node && node !== line && line.contains(node)) {
      top += node.offsetTop;
      node = node.offsetParent as HTMLElement | null;
    }
    return node === line ? top : top - line.offsetTop;
  };
  const mainTop = topOf(main);
  const count = Math.round(
    main.offsetHeight / parseFloat(view.getComputedStyle(main).lineHeight),
  );
  if (!(count > 1)) return [];
  const height = main.offsetHeight / count;
  const starts = new Array<number>(count).fill(Infinity);
  const place = (piece: HTMLElement, start: number, end: number) => {
    // A long phrase timed as one piece can itself cover several rows.
    const rows = Math.max(1, Math.round(piece.offsetHeight / height));
    const middle = topOf(piece) + piece.offsetHeight / rows / 2 - mainTop;
    const first = Math.floor(middle / height);
    for (let part = 0; part < rows; part++) {
      const row = Math.min(count - 1, Math.max(0, first + part));
      starts[row] = Math.min(
        starts[row],
        start + ((end - start) * part) / rows,
      );
    }
  };
  const timed = main.querySelectorAll<HTMLElement>(".lyric-syllable");
  if (timed.length)
    for (const piece of timed)
      place(piece, Number(piece.dataset.start), Number(piece.dataset.end));
  else {
    const words = [...main.querySelectorAll<HTMLElement>(".review-plain-word")];
    const sizes = words.map((word) => word.textContent?.length ?? 0);
    const total = sizes.reduce((sum, size) => sum + size, 0) || 1;
    const from = Number(line.dataset.lineStart);
    const span = Number(line.dataset.lineEnd) - from;
    let used = 0;
    words.forEach((word, index) => {
      const start = from + (span * used) / total;
      used += sizes[index];
      place(word, start, from + (span * used) / total);
    });
  }
  return starts.flatMap((start, row) =>
    Number.isFinite(start)
      ? [
          {
            start,
            top: mainTop + row * height,
            bottom: mainTop + (row + 1) * height,
          },
        ]
      : [],
  );
}

/** How far a line taller than `room` has scrolled up at `time`, where the row
 *  being sung starts, and when to look again. */
export function followSung(
  rows: readonly SungRow[],
  time: number,
  lineHeight: number,
  room: number,
) {
  let singing = 0;
  let coming = 0;
  let next = Infinity;
  rows.forEach(({ start }, index) => {
    if (start <= time) singing = index;
    else next = Math.min(next, start);
    if (start - FOLLOW_AHEAD_MS <= time) coming = index;
    else next = Math.min(next, start - FOLLOW_AHEAD_MS);
  });
  if (!rows.length || lineHeight <= room)
    return { offset: 0, singingTop: 0, next: Infinity };
  // The last row brings any romanization and translation below it into view.
  const shown = coming === rows.length - 1 ? lineHeight : rows[coming].bottom;
  const singingTop = rows[singing].top;
  return {
    offset: Math.max(0, Math.min(shown - room, singingTop)),
    singingTop,
    next,
  };
}
