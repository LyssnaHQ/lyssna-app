import type { MouseEvent, PointerEvent } from "react";

// A drag from a field onto the backdrop can produce a click on their common
// ancestor. Remember the press across rerenders and require both ends outside.
const pressed = new WeakSet<HTMLElement>();

export function dismissOnBackdrop(close: () => void) {
  return {
    onPointerDownCapture(event: PointerEvent<HTMLElement>) {
      if (event.target === event.currentTarget && event.button === 0)
        pressed.add(event.currentTarget);
      else pressed.delete(event.currentTarget);
    },
    onPointerCancelCapture(event: PointerEvent<HTMLElement>) {
      pressed.delete(event.currentTarget);
    },
    onPointerUpCapture(event: PointerEvent<HTMLElement>) {
      if (event.target !== event.currentTarget)
        pressed.delete(event.currentTarget);
    },
    onClick(event: MouseEvent<HTMLElement>) {
      if (
        pressed.delete(event.currentTarget) &&
        event.target === event.currentTarget
      )
        close();
    },
  };
}
