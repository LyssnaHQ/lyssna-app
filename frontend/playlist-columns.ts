import { useState, type CSSProperties, type DragEvent } from "react";

export type Column = "album" | "added" | "plays";
const KEY = "lyssna.playlist-columns";
export const DEFAULT_COLUMNS: readonly Column[] = ["album", "added", "plays"];
const WIDTHS: Record<Column, string> = {
  album: "minmax(120px, 4fr)",
  added: "140px",
  plays: "110px",
};

/** A saved order, with unknown names dropped and missing ones added back. */
export function readColumns(saved: unknown): Column[] {
  const known = (Array.isArray(saved) ? saved : []).filter(
    (item, index, all): item is Column =>
      DEFAULT_COLUMNS.includes(item) && all.indexOf(item) === index,
  );
  return [...known, ...DEFAULT_COLUMNS.filter((item) => !known.includes(item))];
}

/** Puts a column just before or after another. */
export function moveColumn(
  order: readonly Column[],
  from: Column,
  to: Column,
  after: boolean,
) {
  if (from === to) return [...order];
  const rest = order.filter((column) => column !== from);
  rest.splice(rest.indexOf(to) + (after ? 1 : 0), 0, from);
  return rest;
}

function saved() {
  try {
    return readColumns(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return [...DEFAULT_COLUMNS];
  }
}

/** The order of a playlist's middle columns, changed by dragging headings. */
export function usePlaylistColumns(shown: readonly Column[], enabled: boolean) {
  const [order, setOrder] = useState(saved);
  const [dragged, setDragged] = useState<Column>();
  const [drop, setDrop] = useState<{ column: Column; after: boolean }>();
  const visible = order.filter((column) => shown.includes(column));
  const movable = enabled && visible.length > 1;
  const end = () => {
    setDragged(undefined);
    setDrop(undefined);
  };
  const heading = (column: Column) => {
    if (!movable) return {};
    return {
      draggable: true,
      className: `movable-column${dragged === column ? " dragged" : ""}${
        drop?.column === column && dragged !== column
          ? drop.after
            ? " drop-after"
            : " drop-before"
          : ""
      }`,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", column);
        setDragged(column);
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!dragged) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const after = event.clientX > box.left + box.width / 2;
        if (drop?.column !== column || drop.after !== after)
          setDrop({ column, after });
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        if (dragged && drop) {
          const next = moveColumn(order, dragged, drop.column, drop.after);
          setOrder(next);
          try {
            localStorage.setItem(KEY, JSON.stringify(next));
          } catch {
            /* The order lasts until Lyssna closes. */
          }
        }
        end();
      },
      onDragEnd: end,
    };
  };
  const style: CSSProperties | undefined = movable
    ? ({
        "--columns": visible.map((column) => WIDTHS[column]).join(" "),
        ...Object.fromEntries(
          visible.map((column, index) => [`--${column}-order`, index + 1]),
        ),
      } as CSSProperties)
    : undefined;
  return { movable, heading, style };
}
